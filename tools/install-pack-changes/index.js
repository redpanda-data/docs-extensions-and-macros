'use strict'

/**
 * Finds the install-pack changes in a cloudv2 PR that change what Redpanda
 * Cloud users can do, and shapes them as doc-impact findings.
 *
 * An install pack (cloudv2 install-pack/<major>.<minor>.yml) pins everything a
 * Cloud release line deploys. The file is about 15,000 lines and is touched
 * several times a day by changes nobody documents (console image tag
 * auto-commits, upgrade-path recalculation, SHA pins), so the raw diff is
 * never read. Both sides are parsed and compared section by section.
 *
 * Reported as findings, filed without a model:
 *   - a property added to or removed from customer_managed_configs (users
 *     can set it) or readonly_cluster_config (users can see it), or a
 *     customer-managed property whose cluster_types scope changed. The
 *     cluster properties reference regenerates from these sections on its
 *     own (cloudv2 docs-property-sync-dispatch.yml), but a property that
 *     newly reaches Cloud users can need prose beyond the reference row;
 *   - a new install-pack file: a new Cloud release line;
 *   - a Redpanda or Redpanda SQL version that moves up a major or minor,
 *     or reaches the first release of a line from its pre-release, inside
 *     a pack.
 *
 * Summarized for the model, not filed: feature_flags and config_profiles
 * changes. Most feature flags gate infrastructure (EKS add-ons, quota
 * preflight), and most profile edits retune values no page states, so only
 * the model, with the docs to hand, can tell which matter.
 *
 * Ignored: everything else (image tags, SHAs, upgrades_from, artifacts,
 * Connect and console versions, patch bumps, downgrades, the test-*
 * profiles, and 0.x packs, which cloudv2 adds for nightly builds).
 *
 * The two property sections are the ones cloudv2
 * .github/scripts/check_property_sections.py hashes and
 * tools/property-extractor/cloud_config.py reads. Keep the three in step.
 */

const YAML = require('yaml')

// Major 1 and up: cloudv2 has added install-pack/0.0.yml for a nightly
// build, which is no Cloud release line.
const PACK_PATH = /^install-pack\/([1-9]\d*)\.(\d+)\.ya?ml$/

const PROPERTIES_PAGE = 'https://docs.redpanda.com/cloud-data-platform/reference/properties/cluster-properties/'
const CONFIG_PAGE = 'https://docs.redpanda.com/cloud-data-platform/manage/cluster-maintenance/config-cluster/'
const WHATS_NEW_PAGE = 'https://docs.redpanda.com/cloud-data-platform/get-started/whats-new-cloud/'

// Product names for the version variables a docs page states.
const VERSION_KEYS = {
  redpanda_version: 'Redpanda',
  redpanda_oxla_version: 'Redpanda SQL'
}

/** The pack's release line ("26.3") from its path, or null. */
function packLine (path) {
  const m = PACK_PATH.exec(path || '')
  return m ? `${m[1]}.${m[2]}` : null
}

/** Parse pack YAML text; null for missing or unparsable text. */
function parsePack (text) {
  if (text == null || text === '') return null
  try {
    const doc = YAML.parse(text, { maxAliasCount: -1 })
    return doc && typeof doc === 'object' ? doc : null
  } catch {
    return null
  }
}

/**
 * customer_managed_configs as a map of name -> sorted cluster_types (empty
 * array = every cluster type). Entries are `{name, cluster_types?}` or a bare
 * name.
 */
function customerManaged (pack) {
  const out = new Map()
  for (const entry of (pack && Array.isArray(pack.customer_managed_configs)) ? pack.customer_managed_configs : []) {
    const name = typeof entry === 'string' ? entry : entry && entry.name
    if (typeof name !== 'string' || !name) continue
    const types = entry && Array.isArray(entry.cluster_types) ? entry.cluster_types.map(String).sort() : []
    out.set(name, types)
  }
  return out
}

function readonlyConfig (pack) {
  const list = pack && Array.isArray(pack.readonly_cluster_config) ? pack.readonly_cluster_config : []
  return new Set(list.filter((n) => typeof n === 'string' && n))
}

function featureFlags (pack) {
  const list = pack && Array.isArray(pack.feature_flags) ? pack.feature_flags : []
  return new Set(list.filter((n) => typeof n === 'string' && n))
}

/** A pack's value for a version variable: top level first, then vars. */
function versionOf (pack, key) {
  if (!pack) return null
  const v = pack[key] != null ? pack[key] : pack.vars && pack.vars[key]
  return v == null ? null : String(v)
}

/**
 * Both copies of a version variable: redpanda_version sits at the top level
 * and again under vars, and a PR can change either.
 */
function versionsOf (pack, key) {
  if (!pack) return [null, null]
  const top = pack[key] == null ? null : String(pack[key])
  const vars = pack.vars && pack.vars[key] != null ? String(pack.vars[key]) : null
  return [top, vars]
}

/** {major, minor, patch, pre} for "26.3.1", "v26.3.1-rc2" or "1.6.0"; null otherwise. */
function parseVersion (v) {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?(-.+)?$/.exec(String(v || '').trim())
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3] || 0), pre: Boolean(m[4]) } : null
}

/**
 * Whether a version change is one a page states: a move up to a new major or
 * minor, or the first release of a line reached from its pre-release
 * (26.3.1-rc5 -> 26.3.1, the GA; Redpanda's first GA is .1, Redpanda SQL's
 * .0). A patch bump or patch GA (1.3.3-rc1 -> 1.3.4, 1.0.2-rc2 -> 1.0.2), a
 * downgrade or revert, or one side that does not parse, is not.
 */
function isNotableVersionChange (before, after) {
  const a = parseVersion(before)
  const b = parseVersion(after)
  if (!a || !b) return false
  if (a.major !== b.major || a.minor !== b.minor) {
    return b.major > a.major || (b.major === a.major && b.minor > a.minor)
  }
  return a.pre && !b.pre && a.patch === b.patch && b.patch <= 1
}

const scope = (types) => (types.length ? types.join(', ') : 'all cluster types')

/**
 * Compare one pack's two sides.
 * @param {string} path - install-pack/<line>.yml
 * @param {string|null} baseText - the file at the base, null when the PR adds it
 * @param {string|null} headText - the file at HEAD, null when the PR deletes it
 * @returns {{findings: object[], notes: string[]}} findings in the doc-impact
 *   shape, plus plain-text lines for the model about flag and profile changes
 */
function comparePack (path, baseText, headText) {
  const line = packLine(path)
  const findings = []
  const notes = []
  if (!line) return { findings, notes }
  const base = parsePack(baseText)
  const head = parsePack(headText)
  // A pack that does not parse at HEAD is the PR's own breakage and fails
  // cloudv2's tests; reporting every property as removed would be wrong.
  if (headText != null && !head) return { findings, notes }
  if (baseText == null && head) {
    findings.push({
      surface: 'cloud-version',
      name: `install-pack ${line}`,
      change_kind: 'cloud-release-line-added',
      affected_pages: [WHATS_NEW_PAGE],
      summary: `\`${path}\` is a new install pack: the ${line} Redpanda Cloud release line, deploying Redpanda ${versionOf(head, 'redpanda_version') || '(version not set)'}. Cloud clusters move to it once the pack is promoted. The Cloud what's new page and any page that states the Redpanda version Cloud runs may need the new release.`
    })
    return { findings, notes }
  }
  if (!base || !head) return { findings, notes }

  const cmBefore = customerManaged(base)
  const cmAfter = customerManaged(head)
  for (const [name, types] of cmAfter) {
    if (!cmBefore.has(name)) {
      findings.push({
        surface: 'cloud-property',
        name,
        change_kind: 'cloud-property-customer-managed-added',
        affected_pages: [PROPERTIES_PAGE],
        summary: `\`${name}\` was added to \`customer_managed_configs\` in \`${path}\`, so Redpanda Cloud users on the ${line} release line can set it (${scope(types)}). The cluster properties reference regenerates its row from the install pack; check whether a how-to (for example ${CONFIG_PAGE}) or a feature page should say the property is now configurable in Cloud.`
      })
    } else if (cmBefore.get(name).join(',') !== types.join(',')) {
      findings.push({
        surface: 'cloud-property',
        name,
        change_kind: 'cloud-property-scope-changed',
        affected_pages: [PROPERTIES_PAGE],
        summary: `The cluster types that can set \`${name}\` changed in \`${path}\` (${line} release line): from ${scope(cmBefore.get(name))} to ${scope(types)}. Any page that says which Cloud cluster types can set it needs the new scope.`
      })
    }
  }
  for (const [name, types] of cmBefore) {
    if (cmAfter.has(name)) continue
    findings.push({
      surface: 'cloud-property',
      name,
      change_kind: 'cloud-property-customer-managed-removed',
      affected_pages: [PROPERTIES_PAGE],
      summary: `\`${name}\` was removed from \`customer_managed_configs\` in \`${path}\` (it was settable on ${scope(types)}), so Redpanda Cloud users on the ${line} release line can no longer set it${readonlyConfig(head).has(name) ? ', though they can still read it' : ''}. Any page that tells Cloud users to set it needs to change.`
    })
  }
  const roBefore = readonlyConfig(base)
  const roAfter = readonlyConfig(head)
  for (const name of roAfter) {
    if (roBefore.has(name) || (cmBefore.has(name) && !cmAfter.has(name))) continue
    findings.push({
      surface: 'cloud-property',
      name,
      change_kind: 'cloud-property-readonly-added',
      affected_pages: [PROPERTIES_PAGE],
      summary: `\`${name}\` was added to \`readonly_cluster_config\` in \`${path}\`, so Redpanda Cloud users on the ${line} release line can read its value but not change it. The cluster properties reference regenerates from the install pack; check whether a page should mention it.`
    })
  }
  for (const name of roBefore) {
    if (roAfter.has(name) || cmAfter.has(name)) continue
    findings.push({
      surface: 'cloud-property',
      name,
      change_kind: 'cloud-property-readonly-removed',
      affected_pages: [PROPERTIES_PAGE],
      summary: `\`${name}\` was removed from \`readonly_cluster_config\` in \`${path}\`, so Redpanda Cloud users on the ${line} release line no longer see it. Any page that points Cloud users to its value needs to change.`
    })
  }

  for (const [key, product] of Object.entries(VERSION_KEYS)) {
    const b = versionsOf(base, key)
    const a = versionsOf(head, key)
    const i = [0, 1].find((n) => b[n] !== a[n] && isNotableVersionChange(b[n], a[n]))
    if (i === undefined) continue
    const before = b[i]
    const after = a[i]
    // Keyed on the release line, not the new version: a later push that
    // moves rc1 to rc2 is the same change, and the dispatch-once record
    // matches on name and change kind.
    findings.push({
      surface: 'cloud-version',
      name: `${key} ${line}`,
      change_kind: 'cloud-version-changed',
      affected_pages: [WHATS_NEW_PAGE],
      summary: `The ${line} install pack (\`${path}\`) moves ${product} from ${before} to ${after}. Cloud clusters on this release line get it once the pack is promoted. The Cloud what's new page, and any page that states the ${product} version Cloud runs, may need it.`
    })
  }

  const ffBefore = featureFlags(base)
  const ffAfter = featureFlags(head)
  const ffAdded = [...ffAfter].filter((f) => !ffBefore.has(f)).sort()
  const ffRemoved = [...ffBefore].filter((f) => !ffAfter.has(f)).sort()
  if (ffAdded.length) notes.push(`${path}: feature flags enabled for the ${line} release line: ${ffAdded.join(', ')}`)
  if (ffRemoved.length) notes.push(`${path}: feature flags no longer enabled for the ${line} release line: ${ffRemoved.join(', ')}`)

  for (const n of profileNotes(base.config_profiles, head.config_profiles)) notes.push(`${path}: ${n}`)
  return { findings, notes }
}

/** Flatten a profile to dotted keys -> scalar strings. */
function flatten (obj, prefix = '', out = {}) {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) flatten(v, prefix ? `${prefix}.${k}` : k, out)
  } else {
    out[prefix] = Array.isArray(obj) ? JSON.stringify(obj) : String(obj)
  }
  return out
}

/**
 * One line per changed, added or removed non-test profile. Test profiles
 * (test-*) never reach customers.
 */
function profileNotes (before, after) {
  const notes = []
  const b = before && typeof before === 'object' ? before : {}
  const a = after && typeof after === 'object' ? after : {}
  const names = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((n) => !n.startsWith('test-')).sort()
  for (const name of names) {
    if (!(name in b)) { notes.push(`config profile ${name} added`); continue }
    if (!(name in a)) { notes.push(`config profile ${name} removed`); continue }
    const fb = flatten(b[name])
    const fa = flatten(a[name])
    const changes = [...new Set([...Object.keys(fb), ...Object.keys(fa)])].sort()
      .filter((k) => fb[k] !== fa[k])
      .map((k) => `${k} ${fb[k] ?? '(unset)'} -> ${fa[k] ?? '(unset)'}`)
    if (changes.length) notes.push(`config profile ${name}: ${changes.slice(0, 12).join('; ')}${changes.length > 12 ? `; and ${changes.length - 12} more` : ''}`)
  }
  return notes
}

// When one PR changes a property in several ways across packs, the merged
// finding takes the kind that matters most to a reader.
const PROPERTY_KIND_ORDER = [
  'cloud-property-customer-managed-added',
  'cloud-property-customer-managed-removed',
  'cloud-property-scope-changed',
  'cloud-property-readonly-added',
  'cloud-property-readonly-removed'
]

/**
 * Merge the findings for one change across packs, naming every pack: the
 * same property added to 26.2 and 26.3 in one PR is one finding. Property
 * findings merge by name whatever their kind (added in 26.1, scope widened
 * in 26.2), because the receiver keys its ticket comments on the name, and
 * a second finding with the same name would be dropped there.
 */
function mergeAcrossPacks (findings) {
  const byKey = new Map()
  for (const f of findings) {
    const key = f.surface === 'cloud-property' ? `${f.surface} ${f.name}` : `${f.name} ${f.change_kind}`
    const prev = byKey.get(key)
    if (!prev) { byKey.set(key, { ...f }); continue }
    // The kind that matters most leads, and its summary comes first.
    const rank = (k) => { const i = PROPERTY_KIND_ORDER.indexOf(k); return i < 0 ? PROPERTY_KIND_ORDER.length : i }
    if (rank(f.change_kind) < rank(prev.change_kind)) {
      prev.summary = `${f.summary} Also in another pack: ${prev.summary}`
      prev.change_kind = f.change_kind
    } else {
      prev.summary += ` Also in another pack: ${f.summary}`
    }
  }
  return [...byKey.values()]
}

/**
 * @param {Array<{path: string, base: string|null, head: string|null}>} packs
 * @returns {{findings: object[], notes: string[]}}
 */
function detectInstallPackChanges (packs) {
  const findings = []
  const notes = []
  for (const p of packs || []) {
    const r = comparePack(p.path, p.base, p.head)
    findings.push(...r.findings)
    notes.push(...r.notes)
  }
  return { findings: mergeAcrossPacks(findings), notes }
}

/** Shape findings as a doc-impact report, or null when there are none. */
function buildDocImpact (findings) {
  if (!findings || findings.length === 0) return null
  const capped = findings.slice(0, 10)
  const overflow = findings.length - capped.length
  return {
    findings: capped,
    proposed_ticket: {
      title: `Update Cloud docs for install-pack changes: ${capped.map((f) => f.name).join(', ')}${overflow > 0 ? ` and ${overflow} more` : ''}`,
      body: [
        'This PR changes a Redpanda Cloud install pack in a way Cloud users see, without changing any doc string.',
        '',
        ...capped.map((f) => `- ${f.name} (${f.change_kind}): ${f.summary}`),
        ...(overflow > 0 ? [`- ${overflow} more install-pack change(s) are not listed here; see the PR diff.`] : []),
        '',
        'An install pack reaches Cloud clusters when it is promoted, not when the PR merges. Confirm the rollout with the PR author before publishing.'
      ].join('\n')
    }
  }
}

module.exports = {
  PACK_PATH,
  packLine,
  comparePack,
  detectInstallPackChanges,
  buildDocImpact,
  isNotableVersionChange,
  profileNotes
}
