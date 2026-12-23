'use strict'

/**
 * Finds enterprise gating changes in a Redpanda core diff that no doc string
 * announces, and shapes them as doc-impact findings.
 *
 * The doc-strings review derives its published-content impact from the doc
 * strings a PR changes. Some changes carry no doc string at all and
 * still change what the licensing docs say:
 *
 *   - a value added to (or removed from) `enum class license_required_feature`
 *     in src/v/features/enterprise_features.h: the feature starts (or stops)
 *     being reported by `rpk cluster license info` and
 *     GET /v1/features/enterprise, and the enterprise features registry in
 *     redpanda-data/docs needs an entry under an approved external name;
 *   - a property wrapped in `config::enterprise<>` in
 *     a cluster config header (CONFIG_HEADERS): the property becomes (or stops being)
 *     license-gated, so the licensing tables and the disable page change;
 *   - a changed restricted value of an enterprise<> property in
 *     a cluster config source (CONFIG_SOURCES): which values need a license changes,
 *     with no change to the header or to any doc string;
 *   - a changed `community_core_limit` in src/v/features/enterprise_features.h:
 *     the number of cores a Community Edition cluster may run changes, and the
 *     registry entry for `cluster_cores_over_limit` states that number.
 *   - an inline license check added to (or removed from) a file under
 *     src/v: a call to `check_license(...)` or `should_sanction()`. The code
 *     path starts (or stops) failing without a valid license, with no enum
 *     value and no enterprise property behind it, so the registry check has
 *     nothing to compare.
 *
 * The inline check is how `rpk cluster connections list` came to need a
 * license with nothing in the docs to say so (redpanda-data/community issue
 * 399): ListKafkaConnections calls `utils::check_license` first, and that is
 * the whole gate.
 *
 * streaming-enterprise PR 579 (2026-10-07) was the first miss: it added
 * `manual_finalization` to the enum and changed license enforcement, touched
 * no doc string, and so filed nothing. This module reads the diff text only,
 * so a test can hand it a saved patch; the CLI wrapper runs git.
 *
 * Detection is by added and removed lines, paired by name, so a value that
 * merely moves within the enum is not reported. Only the member line inside
 * the enum counts; `case license_required_feature::<name>:` labels are
 * ignored, because they move whenever the formatter is rewritten.
 *
 * Not covered: node properties (src/v/config/node_config.h, where
 * `fips_mode` is gated) are not scanned, and a restricted value that names a
 * constant defined elsewhere is not seen (see restrictedValueChanges).
 *
 * Each finding names ONE affected page, the licensing overview. The docs-site
 * receiver falls back to matching a finding with no name match against open
 * tickets that share at least two page topics, so two gating findings that
 * both listed the overview and the disable page would be treated as one
 * ticket however different the features. The disable page is named in the
 * summary text instead.
 */

const ENUM_HEADER = 'src/v/features/enterprise_features.h'
// Cluster properties are declared in configuration.{h,cc} or, grouped by
// subsystem, in files such as storage_config.{h,cc}.
const CONFIG_DIR = 'src/v/config/'
const CONFIG_HEADERS = /^src\/v\/config\/(?:configuration|(?!node_)\w+_config)\.h$/
const CONFIG_SOURCES = /^src\/v\/config\/(?:configuration|(?!node_)\w+_config)\.cc$/
const SOURCE_ROOT = 'src/v/'

const LICENSING_OVERVIEW = 'https://docs.redpanda.com/streaming/current/get-started/licensing/overview/'
const DISABLE_PAGE = 'https://docs.redpanda.com/streaming/current/get-started/licensing/disable-enterprise-features/'
const REGISTRY_URL = 'https://github.com/redpanda-data/docs/blob/main/shared/modules/ROOT/partials/enterprise-features.yml'

/**
 * Split unified diff text into { path, lines[] } per file, where lines are
 * the raw hunk lines (prefixed with ' ', '+', '-') and hunk headers.
 */
function splitFiles (diffText) {
  const files = []
  let current = null
  let inHunk = false
  for (const raw of String(diffText || '').split('\n')) {
    const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw)
    if (m) {
      current = { path: m[2], lines: [] }
      files.push(current)
      inHunk = false
      continue
    }
    if (!current) continue
    // File header lines come before the first hunk. Inside a hunk, a removed
    // `--x;` or an added `++x;` reads as `---x;` or `+++x;` and is content.
    if (raw.startsWith('@@')) inHunk = true
    if (!inHunk && /^(\+\+\+|---|index |new file|deleted file|similarity|rename|old mode|new mode)/.test(raw)) continue
    current.lines.push(raw)
  }
  return files
}

/**
 * Enum values added and removed in enterprise_features.h.
 * @returns {{added: string[], removed: string[]}}
 */
function enumChanges (lines) {
  const added = new Set()
  const removed = new Set()
  // The member line only counts inside the enum. Track that from the hunk
  // header and from context lines, both of which git carries in the diff.
  // Only enum members count: `case license_required_feature::x:` labels move
  // whenever the formatter is rewritten (26.2 replaced operator<< with a
  // format_to switch), so a case label is never read as a feature change.
  let inEnum = false
  for (const line of lines) {
    if (line.startsWith('@@')) {
      inEnum = /enum class license_required_feature/.test(line)
      continue
    }
    const body = line.slice(1)
    if (/^\s*enum class license_required_feature\b/.test(body)) { inEnum = true; continue }
    if (inEnum && /^\s*};/.test(body)) { inEnum = false; continue }
    const sign = line[0]
    if (sign !== '+' && sign !== '-') continue
    const target = sign === '+' ? added : removed
    const member = inEnum && /^\s*([a-z][a-z0-9_]*)\s*(?:=\s*[^,/]+?)?\s*,?\s*(\/\/.*)?$/.exec(body)
    if (member) target.add(member[1])
  }
  return {
    added: [...added].filter((n) => !removed.has(n)).sort(),
    removed: [...removed].filter((n) => !added.has(n)).sort()
  }
}

// The Community Edition core limit: `inline constexpr uint32_t
// community_core_limit = 50;`. Uses of the name (`limit <=
// community_core_limit`) are not declarations and never match.
const CORE_LIMIT_DECL = /\bconstexpr\b[^=;]*\bcommunity_core_limit\s*=\s*([^;]+?)\s*;/

/**
 * The Community Edition core limit before and after, from the added and
 * removed declaration lines of enterprise_features.h, or null when it did not
 * change. A side with no declaration line is null.
 * @returns {{before: string|null, after: string|null}|null}
 */
function coreLimitChange (lines) {
  let before = null
  let after = null
  for (const line of lines) {
    const sign = line[0]
    if (sign !== '+' && sign !== '-') continue
    const m = CORE_LIMIT_DECL.exec(stripComments(line.slice(1), { inBlock: false }))
    if (!m) continue
    if (sign === '+') after = m[1]
    else before = m[1]
  }
  if (before === after) return null
  return { before, after }
}

// One declaration can span lines (clang-format wraps a long template
// argument list, so `enterprise<...>` and the member name land on separate
// lines). Lines are joined into statements before matching: a statement ends
// at a `;`, and also at a brace, an access specifier or a preprocessor line,
// so a declaration never absorbs the line before it.
const ENTERPRISE_DECL = /^\s*(?:config::)?enterprise<[\s\S]*>\s*([a-z][a-z0-9_]*)\s*;\s*$/
// Any templated member declaration, wrapped or not (`property<bool> x;`).
const ANY_DECL = /^\s*[\w:]+<[\s\S]*>\s*([a-z][a-z0-9_]*)\s*;\s*$/

// Comments and attributes are dropped before joining: a `/* ... */` or
// `[[attr]]` line above a declaration has no `;` or brace, so it would
// otherwise be glued to the front of the declaration and hide it.
function stripComments (text, state) {
  let out = ''
  let rest = text
  // A hunk can start inside a block comment whose opener is above it; a
  // line that starts with `*` or `*/` is read as part of that comment.
  if (!state.inBlock && /^\s*\*(\s|\/|$)/.test(rest)) state.inBlock = true
  while (rest) {
    if (state.inBlock) {
      const end = rest.indexOf('*/')
      if (end === -1) return out
      state.inBlock = false
      rest = rest.slice(end + 2)
      continue
    }
    const line = rest.indexOf('//')
    const block = rest.indexOf('/*')
    if (block !== -1 && (line === -1 || block < line)) {
      out += rest.slice(0, block) + ' '
      state.inBlock = true
      rest = rest.slice(block + 2)
      continue
    }
    out += line === -1 ? rest : rest.slice(0, line)
    break
  }
  return out.replace(/\[\[[^\]]*\]\]/g, ' ')
}

/**
 * Join C++ source lines into statements. Each statement carries whether any
 * of its lines is marked `changed`.
 * @param {Array<{text: string, changed?: boolean}>} lines
 * @returns {Array<{text: string, changed: boolean}>}
 */
function joinStatements (lines) {
  const out = []
  let buf = []
  let changed = false
  const flush = () => {
    if (buf.length) out.push({ text: buf.join(' '), changed })
    buf = []
    changed = false
  }
  const state = { inBlock: false }
  for (const { text, changed: c } of lines) {
    const body = stripComments(text, state).trim()
    if (!body) continue
    if (/^#/.test(body) || /^(public|private|protected)\s*:$/.test(body)) { flush(); continue }
    buf.push(body)
    changed = changed || Boolean(c)
    if (/[;{}]$/.test(body)) flush()
  }
  flush()
  return out
}

/**
 * Names of every property wrapped in enterprise<> in the text of the cluster
 * config headers.
 * @param {string} headerText
 * @returns {string[]}
 */
function enterprisePropertyNames (headerText) {
  const names = new Set()
  for (const st of joinStatements(String(headerText || '').split('\n').map((text) => ({ text })))) {
    const m = ENTERPRISE_DECL.exec(st.text)
    if (m) names.add(m[1])
  }
  return [...names].sort()
}

/**
 * Properties whose declaration gained or lost the enterprise<> wrapper in
 * the cluster config headers. A declaration changed in place, or moved to
 * another of the headers, shows as a -/+ pair with
 * the same name; the wrapper is on exactly one side. Each side of each hunk
 * (context plus its own changed lines) is joined into statements, so a
 * declaration that wraps across lines is read whole. A wrapped declaration
 * that is removed and declared nowhere on the new side, wrapped or not, is
 * `deleted`: the property is gone, not ungated.
 * @returns {{added: string[], removed: string[], deleted: string[]}}
 */
function enterprisePropertyChanges (lines) {
  const added = new Set()
  const removed = new Set()
  const declaredNew = new Set()
  const collect = (side, target, declared) => {
    for (const st of joinStatements(side)) {
      if (!st.changed) continue
      const m = ENTERPRISE_DECL.exec(st.text)
      if (m) target.add(m[1])
      const any = declared && ANY_DECL.exec(st.text)
      if (any) declared.add(any[1])
    }
  }
  let oldSide = []
  let newSide = []
  const flushHunk = () => {
    collect(oldSide, removed)
    collect(newSide, added, declaredNew)
    oldSide = []
    newSide = []
  }
  for (const line of lines) {
    if (line.startsWith('@@')) { flushHunk(); continue }
    const sign = line[0]
    const text = line.slice(1)
    if (sign === '-') oldSide.push({ text, changed: true })
    else if (sign === '+') newSide.push({ text, changed: true })
    else if (sign === ' ') { oldSide.push({ text }); newSide.push({ text }) }
  }
  flushHunk()
  const gone = [...removed].filter((n) => !added.has(n))
  return {
    added: [...added].filter((n) => !removed.has(n)).sort(),
    removed: gone.filter((n) => declaredNew.has(n)).sort(),
    deleted: gone.filter((n) => !declaredNew.has(n)).sort()
  }
}

/**
 * Enterprise properties whose restricted value changed in the cluster config
 * sources.
 * An enterprise<> property's initializer takes its restricted value (or a
 * predicate) between `*this` (or `store`) and the property's name literal:
 *
 *     , audit_enabled(
 *       *this,
 *       true, // restricted value
 *       "audit_enabled",
 *
 * so a changed line between a `*this,` line and the `"<name>",` line of a
 * property in `enterpriseNames` changes which values need a license. Only
 * the initializer is read: a restricted value that names a constant or a
 * function defined elsewhere (sasl_mechanisms reads
 * enterprise_sasl_mechanisms) changes where that is defined, and is not
 * seen here.
 * @param {string[]} lines - hunk lines of the cluster config sources
 * @param {Set<string>} enterpriseNames
 * @returns {string[]}
 */
function restrictedValueChanges (lines, enterpriseNames) {
  const found = new Set()
  let init = null
  let changed = false
  for (const line of lines) {
    if (line.startsWith('@@')) { init = null; changed = false; continue }
    const sign = line[0]
    if (sign !== ' ' && sign !== '+' && sign !== '-') continue
    const body = line.slice(1)
    const opens = /^\s*[,:]\s*([a-z][a-z0-9_]*)\s*\(/.exec(body)
    if (opens) { init = opens[1]; changed = false; continue }
    // `*this, <value>, "name",` on one line carries the whole restricted
    // argument list.
    const oneLine = /^\s*(?:\*this|store)\s*,.*"([a-z][a-z0-9_]*)"\s*,/.exec(body)
    if (oneLine && enterpriseNames.has(oneLine[1])) {
      if (sign !== ' ') found.add(oneLine[1])
      changed = false
      continue
    }
    if (/^\s*(?:\*this|store)\s*,/.test(body)) { changed = sign !== ' '; continue }
    // The name literal closes the restricted arguments. A string literal
    // that is neither this initializer's name nor an enterprise property
    // (http_authentication's restricted "OIDC") is a value, not the name.
    const lit = /^\s*"([a-z][a-z0-9_]*)"\s*,/.exec(body)
    if (lit && (lit[1] === init || enterpriseNames.has(lit[1]))) {
      if (changed && enterpriseNames.has(lit[1])) found.add(lit[1])
      changed = false
      continue
    }
    // A hunk that starts after `*this` still counts the changed lines up to
    // the name literal its context carries.
    if (sign !== ' ') changed = true
  }
  // An initializer that only moved has the same restricted value on both sides.
  const before = restrictedArguments(lines, '-', enterpriseNames)
  const after = restrictedArguments(lines, '+', enterpriseNames)
  return [...found].filter((n) => !before.has(n) || before.get(n) !== after.get(n)).sort()
}

/**
 * The restricted arguments of each initializer that one side of the diff
 * shows whole.
 * @returns {Map<string, string>} property name to argument text
 */
function restrictedArguments (lines, side, enterpriseNames) {
  const out = new Map()
  const text = lines
    .filter((l) => l.startsWith('@@') || l[0] === ' ' || l[0] === side)
    .map((l) => l.startsWith('@@') ? '\0' : l.slice(1))
    .join('\n')
  for (const name of enterpriseNames) {
    const m = new RegExp(`^\\s*[,:]\\s*${name}\\s*\\(\\s*(?:\\*this|store)\\s*,([^\\0]*?)"${name}"\\s*,`, 'm').exec(text)
    if (m) out.set(name, m[1].replace(/\s+/g, ''))
  }
  return out
}

// A call to one of the functions every inline license check goes through.
// `check_licence` is the same helper under its British spelling.
const LICENSE_CHECK_CALL = /\b(?:check_licen[sc]e\s*\(|should_sanction\s*\(\s*\))/
// Their declarations and definitions (`void check_license(...)`,
// `[[nodiscard]] bool feature_table::should_sanction() const {`) are not
// checks.
const LICENSE_CHECK_DECL = /^\s*(?:(?:\[\[[^\]]*\]\]|static|inline|virtual|constexpr|friend)\s+)*(?:void|bool)\s+[\w:]*(?:check_licen[sc]e|should_sanction)\s*\(/

/**
 * Whether a file under src/v can hold an inline license check that ships:
 * C++ source, and not a test.
 */
function isLicenseCheckSource (path) {
  return path.startsWith(SOURCE_ROOT) &&
    /\.(?:cc|h)$/.test(path) &&
    !/(?:^|\/)tests?\//.test(path) &&
    !/_test\.(?:cc|h)$/.test(path)
}

/**
 * Net inline license checks added to or removed from one file: the number of
 * calls to `check_license(...)` or `should_sanction()` on added lines, less
 * the number on removed ones. Counting the net means a call that moves within the
 * file, or is reformatted, is not reported. Comment lines and trailing
 * comments are skipped.
 * @returns {number} above zero when checks were added, below when removed
 */
function inlineLicenseCheckChange (lines) {
  let net = 0
  for (const line of lines) {
    const sign = line[0]
    if (sign !== '+' && sign !== '-') continue
    if (/^\s*(?:\/\/|\*|\/\*)/.test(line.slice(1))) continue
    // A trailing comment that names the function is not a call.
    const body = line.slice(1).replace(/\s*\/\/.*$/, '')
    if (LICENSE_CHECK_DECL.test(body)) continue
    // Every call counts, so two calls on one line are not one.
    const calls = (body.match(new RegExp(LICENSE_CHECK_CALL, 'g')) || []).length
    net += sign === '+' ? calls : -calls
  }
  return net
}

/**
 * Detect enterprise gating changes in a diff.
 * @param {string} diffText - unified diff (`git diff base...HEAD`)
 * @param {object} [options]
 * @param {string[]} [options.enterpriseNames] - properties wrapped in
 *   enterprise<> at HEAD (see enterprisePropertyNames). Without it, a
 *   config source change cannot be tied to an enterprise property and is
 *   not reported.
 * @returns {Array<{surface: string, name: string, change_kind: string, affected_pages: string[], summary: string}>}
 */
function detectGatingChanges (diffText, { enterpriseNames = [] } = {}) {
  const findings = []
  const files = splitFiles(diffText)
  // Read together, so that a property that moves between files is not reported.
  const headers = files.filter((f) => CONFIG_HEADERS.test(f.path))
  const sources = files.filter((f) => CONFIG_SOURCES.test(f.path))
  const changedIn = (group, sign, name) => {
    const word = new RegExp(`\\b${name}\\b`)
    return (group.find((f) => f.lines.some((l) => l[0] === sign && word.test(l))) || group[0]).path
  }
  for (const file of files) {
    if (file.path === ENUM_HEADER) {
      const { added, removed } = enumChanges(file.lines)
      for (const name of added) {
        findings.push({
          surface: 'enterprise-feature',
          name,
          change_kind: 'enterprise-feature-added',
          affected_pages: [LICENSING_OVERVIEW],
          summary: `\`${name}\` was added to \`license_required_feature\` in \`${ENUM_HEADER}\`. From the first release that contains this change, \`rpk cluster license info\` and \`GET /v1/features/enterprise\` report it and the license nag names it. The enterprise features registry (${REGISTRY_URL}) needs an entry under the approved external name, with a gating property and, where a property turns it off, a row on ${DISABLE_PAGE}; the weekly registry check fails until it has one. Any page that describes this feature's license behavior needs the new reporting and enforcement.`
        })
      }
      for (const name of removed) {
        findings.push({
          surface: 'enterprise-feature',
          name,
          change_kind: 'enterprise-feature-removed',
          affected_pages: [LICENSING_OVERVIEW],
          summary: `\`${name}\` was removed from \`license_required_feature\` in \`${ENUM_HEADER}\`. The release that contains this change no longer reports it as an enterprise feature. The enterprise features registry entry that points at it (${REGISTRY_URL}) needs a new source pointer or a note, never deletion: a published external name stays in the registry.`
        })
      }
      const limit = coreLimitChange(file.lines)
      if (limit) {
        const what = limit.before === null
          ? `was set to ${limit.after}`
          : limit.after === null
            ? `(${limit.before}) was removed`
            : `changed from ${limit.before} to ${limit.after}`
        findings.push({
          surface: 'enterprise-feature',
          name: 'community_core_limit',
          change_kind: 'community-core-limit-changed',
          affected_pages: [LICENSING_OVERVIEW],
          summary: `The Community Edition core limit, \`community_core_limit\` in \`${ENUM_HEADER}\`, ${what}. It is the number of cores (Redpanda shards, summed over every broker) a cluster may run without an enterprise license before \`cluster_cores_over_limit\` is reported. The enterprise features registry entry for \`cluster_cores_over_limit\` (${REGISTRY_URL}) states the limit in its name, description and expiration text, and any page that states the Community Edition core limit needs the new number.${limit.after === null ? ' If the limit moved rather than went away, find where it is defined now.' : ''}`
        })
      }
    }
  }
  const { added, removed, deleted } = enterprisePropertyChanges(headers.flatMap((f) => f.lines))
  for (const name of added) {
    findings.push({
      surface: 'enterprise-property',
      name,
      change_kind: 'enterprise-gate-added',
      affected_pages: [LICENSING_OVERVIEW],
      summary: `\`${name}\` is now wrapped in \`config::enterprise<>\` in \`${changedIn(headers, '+', name)}\`, so a restricted value needs a license from the first release that contains this change. The enterprise features registry (${REGISTRY_URL}) needs an entry that names this property as its source or gating property, and ${DISABLE_PAGE} needs a row for the unrestricted value.`
    })
  }
  for (const name of removed) {
    findings.push({
      surface: 'enterprise-property',
      name,
      change_kind: 'enterprise-gate-removed',
      affected_pages: [LICENSING_OVERVIEW],
      summary: `\`${name}\` is no longer wrapped in \`config::enterprise<>\` in \`${changedIn(headers, '-', name)}\`, so it no longer needs a license. The registry entry that names it (${REGISTRY_URL}) and its row on ${DISABLE_PAGE} need to change.`
    })
  }
  for (const name of deleted) {
    findings.push({
      surface: 'enterprise-property',
      name,
      change_kind: 'enterprise-property-removed',
      affected_pages: [LICENSING_OVERVIEW],
      summary: `\`${name}\`, a \`config::enterprise<>\` property, was removed from \`${changedIn(headers, '-', name)}\`. From the first release that contains this change the property no longer exists, so its row on ${DISABLE_PAGE} goes and the registry entry that names it (${REGISTRY_URL}) needs a new source pointer or a note, never deletion: a published external name stays in the registry.`
    })
  }
  const headerChanged = new Set([...added, ...removed, ...deleted])
  // A property whose wrapper changed in the header is already reported
  // above; its initializer changes with it.
  for (const name of restrictedValueChanges(sources.flatMap((f) => f.lines), new Set(enterpriseNames))) {
    if (headerChanged.has(name)) continue
    findings.push({
      surface: 'enterprise-property',
      name,
      change_kind: 'enterprise-restricted-value-changed',
      affected_pages: [LICENSING_OVERVIEW],
      summary: `The restricted value of \`${name}\`, a \`config::enterprise<>\` property, changed in \`${changedIn(sources, '+', name)}\`, so which values need a license changes from the first release that contains this change. The enterprise features registry entry that names it (${REGISTRY_URL}) and its row on ${DISABLE_PAGE} need the new restricted and unrestricted values.`
    })
  }
  for (const file of files) {
    if (!isLicenseCheckSource(file.path)) continue
    const net = inlineLicenseCheckChange(file.lines)
    if (net > 0) {
      findings.push({
        surface: 'enterprise-feature',
        name: file.path,
        change_kind: 'inline-license-check-added',
        affected_pages: [LICENSING_OVERVIEW],
        summary: `\`${file.path}\` gained ${net === 1 ? 'an inline license check' : `${net} inline license checks`} (a call to \`check_license\` or \`should_sanction\`). From the first release that contains this change, that code path fails or changes behavior without a valid enterprise license. There is no \`license_required_feature\` value and no \`config::enterprise<>\` property behind it, so the weekly registry check cannot see it. Find the command, endpoint or behavior it guards, say on its page that it needs a license, and add an entry to the enterprise features registry (${REGISTRY_URL}) with a \`manual\` source that names this file.`
      })
    } else if (net < 0) {
      findings.push({
        surface: 'enterprise-feature',
        name: file.path,
        change_kind: 'inline-license-check-removed',
        affected_pages: [LICENSING_OVERVIEW],
        summary: `\`${file.path}\` lost ${net === -1 ? 'an inline license check' : `${-net} inline license checks`} (a call to \`check_license\` or \`should_sanction\`). From the first release that contains this change, that code path may no longer need an enterprise license. Find the command, endpoint or behavior it guarded. If the license requirement is gone, update its page and the registry entry whose \`manual\` source names this file (${REGISTRY_URL}); if the check only moved to another file, nothing changes.`
      })
    }
  }
  return findings
}

/**
 * Drop findings already dispatched for this PR. `sent` is the text of the
 * review state's dispatched-gating.txt: one `name change_kind` key per line.
 * Filtering here, before buildDocImpact, keeps the ticket title and body to
 * the findings that remain, and lets an eleventh finding in once the first
 * ten are sent.
 */
function withoutSent (findings, sent) {
  const done = new Set(String(sent || '').split('\n').map((l) => l.trim()).filter(Boolean))
  return findings.filter((f) => !done.has(`${f.name} ${f.change_kind}`))
}

/**
 * Shape findings as the doc-impact report the review workflow dispatches
 * (the same JSON the model writes to doc-impact.json), or null when there is
 * nothing to report.
 */
function buildDocImpact (findings) {
  if (!findings || findings.length === 0) return null
  // The dispatch schema allows ten findings. Title, body and findings all
  // come from the same capped list, so the ticket never names a change the
  // findings (which the receiver dedupes on) leave out; the overflow is
  // counted instead.
  const capped = findings.slice(0, 10)
  const overflow = findings.length - capped.length
  const names = capped.map((f) => `\`${f.name}\``).join(', ')
  const bullets = capped.map((f) => `- ${f.name} (${f.change_kind}): ${f.summary}`).join('\n')
  return {
    findings: capped,
    proposed_ticket: {
      title: `Update enterprise feature docs for ${capped.map((f) => f.name).join(', ')}${overflow > 0 ? ` and ${overflow} more` : ''}`,
      body: [
        `This PR changes which features Redpanda gates on an enterprise license, without changing any doc string, so the licensing docs do not pick it up on regeneration: ${names}.`,
        '',
        bullets,
        ...(overflow > 0 ? [`- ${overflow} more gating change(s) are not listed here; see the PR diff.`] : []),
        '',
        `Registry: ${REGISTRY_URL}`,
        `Licensing overview: ${LICENSING_OVERVIEW}`,
        `Disable page: ${DISABLE_PAGE}`,
        '',
        'The change is on the default branch until a release contains it; the docs change belongs to the version branch for that release. Confirm the affected release with the PR author.'
      ].join('\n')
    }
  }
}

module.exports = {
  ENUM_HEADER,
  CONFIG_DIR,
  CONFIG_HEADERS,
  CONFIG_SOURCES,
  SOURCE_ROOT,
  detectGatingChanges,
  buildDocImpact,
  withoutSent,
  enumChanges,
  enterprisePropertyChanges,
  enterprisePropertyNames,
  restrictedValueChanges,
  coreLimitChange,
  inlineLicenseCheckChange,
  isLicenseCheckSource,
  splitFiles
}
