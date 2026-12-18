'use strict'

const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const { runRules, mergeResults, issueTier } = require('./engine')
const { getDiffLines, classifyDiff, spanIntersects, SURFACE_ROUTES } = require('./diff')
const { COMMON_RULES } = require('./rules/common')
const { VERBATIM_ASCIIDOC_RULES } = require('./rules/verbatim-asciidoc')

/**
 * doc-tools lint-strings: deterministic linting of user-facing doc strings
 * embedded in engineering source code (the strings doc-tools publishes
 * verbatim to docs.redpanda.com).
 *
 * Registered surfaces. SEAM: new surface modules plug in here - implement
 * ./surfaces/<name>.js with the same contract as the existing modules
 * ({ name, convention, extract({repo, files}), rules, [skipRules] }) and
 * add it to this registry plus ./diff.js SURFACE_ROUTES for diff-mode path
 * routing.
 */
const SURFACES = {
  properties: require('./surfaces/properties'),
  metrics: require('./surfaces/metrics'),
  rpk: require('./surfaces/rpk'),
  helm: require('./surfaces/helm'),
  crd: require('./surfaces/crd'),
  connect: require('./surfaces/connect'),
  api: require('./surfaces/api'),
  operator: require('./surfaces/operator')
}

/**
 * Build the rule set for a surface: common rules + verbatim-AsciiDoc rules
 * (for surfaces whose strings ship unescaped) + surface-specific rules.
 * A surface may opt out of specific auto-applied rules via an optional
 * skipRules array (for example, rpk skips too-short: one-line Shorts and
 * flag usages are the convention, not a defect).
 */
function rulesFor (surface) {
  const rules = [...COMMON_RULES]
  if (surface.convention.verbatim_asciidoc) rules.push(...VERBATIM_ASCIIDOC_RULES)
  rules.push(...surface.rules)
  const skip = new Set(surface.skipRules || [])
  return skip.size > 0 ? rules.filter((rule) => !skip.has(rule.name)) : rules
}

/**
 * Run the linter.
 *
 * @param {Object} options
 * @param {string} options.repo - Path to the engineering checkout (required)
 * @param {string[]} [options.surfaces] - Surface names (default: all registered)
 * @param {string} [options.diffBase] - Declaration-anchored diff mode: lint
 *   only declarations whose span intersects lines changed since this ref
 * @param {string[]} [options.skipRules]
 * @param {string[]} [options.onlyRules]
 * @param {Set<string>} [options.reviewedFingerprints] - Diff mode: skip
 *   declarations (and removals) whose fingerprint is in this set, so a PR
 *   review sees each string once across pushes
 * @param {string[]} [options.reviewerPassages] - Diff mode: passages from
 *   human review comments. A changed line found in one counts as written by
 *   a reviewer, and a declaration whose changed lines all are is skipped
 * @param {Set<string>} [options.closedKeys] - Diff mode: declaration keys
 *   (see declKey) a review on this PR already closed. A touched declaration
 *   with one of these keys whose text changed since is never reviewed again;
 *   it is reported in summary.closedChangedDeclarations for the
 *   published-content check alone
 * @param {Function} [options.log] - Progress logger (stderr by default)
 * @returns {Object} { findings, summary, unsupported_surfaces }
 */
function lintStrings (options) {
  const {
    repo,
    surfaces = null,
    diffBase = null,
    skipRules = [],
    onlyRules = null,
    reviewedFingerprints = null,
    reviewerPassages = null,
    closedKeys = null,
    log = (msg) => process.stderr.write(`${msg}\n`)
  } = options

  if (!repo) throw new Error('lint-strings requires --repo <path>')
  const repoPath = path.resolve(repo)
  if (!fs.existsSync(repoPath)) throw new Error(`Repo path does not exist: ${repoPath}`)

  const requested = surfaces && surfaces.length > 0 ? surfaces : Object.keys(SURFACES)
  for (const name of requested) {
    if (!SURFACES[name]) {
      const known = SURFACE_ROUTES.some((route) => route.surface === name)
      throw new Error(known
        ? `Surface "${name}" is routed but has no extractor registered yet. Registered: ${Object.keys(SURFACES).join(', ')}`
        : `Unknown surface "${name}". Registered: ${Object.keys(SURFACES).join(', ')}`)
    }
  }

  const results = []
  const unsupportedSurfaces = []
  const reviewed = reviewedFingerprints || new Set()
  const pending = []
  let alreadyReviewed = 0
  const reviewerWritten = []
  const closed = closedKeys || new Set()
  const closedChanged = []
  const headLines = new Map()
  let removal = { rawFiles: [], declarations: [] }
  const skipped = []
  let unverifiable = 0

  if (diffBase) {
    const { changed, removed } = getDiffLines(repoPath, diffBase)
    const classified = classifyDiff(changed)
    const removedBySurface = classifyDiff(removed)
    const headBySurface = {}

    for (const [surfaceName, files] of Object.entries(classified)) {
      if (!SURFACES[surfaceName]) {
        // Routed by path but no extractor registered yet (rpk/helm/crd/connect
        // until their surface modules land). Report instead of dropping.
        unsupportedSurfaces.push({ surface: surfaceName, files: [...files.keys()] })
        continue
      }
      if (!requested.includes(surfaceName)) continue

      const surface = SURFACES[surfaceName]
      log(`[${surfaceName}] ${files.size} changed file(s) in diff; extracting declarations at HEAD...`)
      // Files that only lost lines are extracted too: a declaration that
      // still exists at HEAD, in any touched file, was edited or moved, not
      // removed.
      const removedFiles = removedBySurface[surfaceName] ? [...removedBySurface[surfaceName].keys()] : []
      const touchedFiles = new Set([...files.keys(), ...removedFiles])
      // A surface whose extraction covers the whole surface anyway (the
      // properties extractor parses every config file on each run) supplies
      // context from all of it, so a property in an untouched file that
      // names, or is named by, a changed one is still on its page. Review
      // scope stays the touched files either way.
      const everything = surface.contextScope === 'surface' ? surface.extract({ repo: repoPath, log }) : null
      const head = everything
        ? everything.filter((d) => touchedFiles.has(d.file))
        : surface.extract({ repo: repoPath, files: touchedFiles, log })
      headBySurface[surfaceName] = head
      assignKeys(surface, everything || head)
      const declarations = []
      for (const decl of head) {
        if (!touches(decl, files.get(decl.file))) continue
        decl.in_pr_diff = true
        decl.fingerprint = fingerprint(decl)
        if (reviewed.has(decl.fingerprint)) {
          alreadyReviewed++
          continue
        }
        // Reviewed on an earlier push of this PR and edited since (the
        // author's fix, a committed suggestion, text from the base branch).
        // A declaration gets one review per PR, so it is not reviewed again;
        // the published-content check still sees it.
        if (closed.has(decl.key)) {
          closedChanged.push(pendingEntry(decl))
          continue
        }
        if (reviewerPassages && reviewerPassages.length) {
          const changed = changedLinesOf(repoPath, decl, files.get(decl.file), headLines)
          const own = passagesInDeclaration(decl, reviewerPassages)
          if (changed.length > 0 && changed.every((l) => writtenByReviewer(l.text, own))) {
            // No wording review, but the published-content check still
            // sees it: a reviewer's wording can describe a behavior change
            // that makes another page wrong.
            reviewerWritten.push(pendingEntry(decl))
            continue
          }
        }
        declarations.push(decl)
        if (decl.meta && decl.meta.unverifiable) unverifiable++
        const detail = surface.reviewContext ? surface.reviewContext(decl) : null
        pending.push({ ...pendingEntry(decl), ...(detail ? { detail } : {}), context: pageContext(decl, everything || head, surface) })
      }
      // Findings a rule can place on a source line are kept only when that
      // line changed, so a PR is not asked to fix what it did not touch.
      results.push(runRules(declarations, rulesFor(surface), { skipRules, onlyRules, changedLines: files }))
      // Doc-method calls the extractor saw but could not trace, in the
      // lines this diff changed. Reported so a gap is never silent.
      const skippedHere = (everything ? everything.skipped : head.skipped) || []
      for (const entry of skippedHere) {
        const lines = files.get(entry.file)
        if (lines && lines.has(entry.line)) skipped.push(entry)
      }
    }

    removal = collectRemovals({ repoPath, diffBase, removed: removedBySurface, surfaces, requested, headBySurface, log })
    const kept = removal.declarations.filter((decl) => !reviewed.has(decl.fingerprint))
    alreadyReviewed += removal.declarations.length - kept.length
    removal.declarations = kept
  } else {
    for (const surfaceName of requested) {
      const surface = SURFACES[surfaceName]
      log(`[${surfaceName}] extracting declarations from ${repoPath}...`)
      const declarations = surface.extract({ repo: repoPath, log })
      for (const decl of declarations) {
        decl.in_pr_diff = false
        if (decl.meta && decl.meta.unverifiable) unverifiable++
      }
      skipped.push(...(declarations.skipped || []))
      results.push(runRules(declarations, rulesFor(surface), { skipRules, onlyRules }))
    }
  }

  const merged = mergeResults(results)
  for (const finding of merged.findings) {
    if (finding.in_pr_diff) finding.fingerprint = fingerprint(finding)
  }
  merged.findings.sort((a, b) =>
    a.surface.localeCompare(b.surface) || a.file.localeCompare(b.file) || (a.line_start || 0) - (b.line_start || 0))
  merged.unsupported_surfaces = unsupportedSurfaces
  if (diffBase) {
    merged.declarations = pending
    merged.summary.alreadyReviewed = alreadyReviewed
    merged.summary.reviewerWritten = reviewerWritten.length
    merged.summary.reviewerWrittenDeclarations = reviewerWritten
    merged.summary.closedChanged = closedChanged.length
    merged.summary.closedChangedDeclarations = closedChanged
  }
  merged.summary.removedDeclarations = removal.declarations.map(pendingEntry)
  // Declarations whose text has gaps the extractor could not evaluate
  // (rules that judge exact text skip them), and doc-method calls it could
  // not attribute at all. Both are counted so a gap is never silent.
  merged.summary.unverifiableDeclarations = unverifiable
  merged.summary.skippedDeclarations = skipped
  const removedSurfaceFiles = [...removal.rawFiles, ...removedFilesFor(removal.declarations)]
    .sort((a, b) => a.surface.localeCompare(b.surface) || a.file.localeCompare(b.file))
  merged.summary.removedSurfaceFiles = removedSurfaceFiles
  merged.summary.removedSurfaceLines = removedSurfaceFiles.reduce((sum, entry) => sum + entry.lines, 0)
  return merged
}

/**
 * A declaration's anchor lines: its span, plus any lines a surface records
 * separately because the declared name lives outside it (metrics names sit
 * in the enclosing make_*() call).
 */
function spansOf (decl) {
  const spans = [[decl.line_start, decl.line_end]]
  const extra = decl.meta && decl.meta.name_lines
  if (extra) spans.push(extra)
  return spans
}

function inSpans (decl, line) {
  return spansOf(decl).some(([start, end]) => start != null && line >= start && line <= end)
}

function touches (decl, lineSet) {
  return spansOf(decl).some(([start, end]) => spanIntersects(start, end, lineSet))
}

const CONTEXT_LIMIT = 15
const CONTEXT_STRING_LIMIT = 600

/**
 * The other strings a reader sees alongside this one, so a review can judge
 * a string against its page rather than on its own: a flag's usage next to
 * its command's Long text and examples, a property that names another
 * property, the fields around an API field.
 *
 * - rpk: every other string declared in the same file, which is the
 *   command's Short, Long and flags (rpk keeps one command per file).
 * - api: the declarations nearest by line, which are the enclosing message
 *   or rpc and its neighbors.
 * - properties and metrics: declarations whose string names this one, or
 *   that this string names, plus (metrics) its neighbors in the same group.
 *
 * Drawn from declarations already extracted for the diff, so it costs no
 * extra extraction. Deterministic, capped, and order-stable. With the
 * surface module, each entry carries its declaration key (see declKey).
 */
function pageContext (decl, all, surface = null) {
  const others = all.filter((d) => d !== decl && d.string != null)
  const byDistance = (d) => Math.abs((d.line_start || 0) - (decl.line_start || 0))
  const sameFile = others.filter((d) => d.file === decl.file)
  let picked
  if (decl.surface === 'rpk') {
    // The command's Short and Long always, then the flags nearest this
    // declaration, so a changed flag late in a long command keeps its
    // neighbors when the cap applies. Shown in source order.
    const isText = (d) => d.meta && (d.meta.kind === 'short' || d.meta.kind === 'long')
    const text = sameFile.filter(isText)
    const flags = sameFile.filter((d) => !isText(d)).sort((a, b) => byDistance(a) - byDistance(b))
    picked = [...text, ...flags].slice(0, CONTEXT_LIMIT)
      .sort((a, b) => (a.line_start || 0) - (b.line_start || 0))
  } else if (decl.surface === 'api') {
    picked = sameFile.sort((a, b) => byDistance(a) - byDistance(b)).slice(0, 6)
  } else {
    const mentions = (text, name) => Boolean(text && name) &&
      new RegExp(`(^|[^A-Za-z0-9_])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^A-Za-z0-9_])`).test(text)
    const related = others.filter((d) => mentions(d.string, decl.name) || mentions(decl.string, d.name))
    const neighbors = decl.surface === 'metrics'
      ? sameFile.filter((d) => !related.includes(d)).sort((a, b) => byDistance(a) - byDistance(b)).slice(0, 2)
      : []
    picked = [...related, ...neighbors]
  }
  return picked.slice(0, CONTEXT_LIMIT).map((d) => ({
    name: d.name,
    kind: (d.meta && d.meta.kind) || d.surface,
    file: d.file,
    line_start: d.line_start,
    line_end: d.line_end,
    // So a review can raise one issue on a string this change made wrong,
    // keyed to that string rather than to the changed one.
    ...(surface ? { key: d.key || declKey(surface, d) } : {}),
    string: d.string.length > CONTEXT_STRING_LIMIT ? `${d.string.slice(0, CONTEXT_STRING_LIMIT)}...` : d.string
  }))
}

/**
 * Stable identity for one version of one doc string. A PR review records the
 * fingerprints it has seen, and a later push skips any declaration whose
 * surface, name and text are unchanged, so rebases, moves and unrelated edits
 * never re-review a string. Editing the string changes the fingerprint.
 */
function fingerprint (decl) {
  return crypto.createHash('sha256')
    .update(JSON.stringify([decl.surface, decl.name, decl.string == null ? null : decl.string]))
    .digest('hex')
    .slice(0, 16)
}

/**
 * Stable identity for one declaration across every version of its text: the
 * file it lives in, its surface and its contextual identity (identityOf), but
 * not the string. A PR review closes a declaration's key once it has
 * reviewed it, so the author's fix, a committed suggestion or a later edit
 * of the same declaration is never reviewed again. The bare name is not
 * enough: names repeat across files and components (two connect components
 * each with a `tls` field), so the file and the surface's identity are part
 * of the key. A declaration that moves to another file gets a new key.
 */
function declKey (surface, decl) {
  return crypto.createHash('sha256')
    .update(JSON.stringify([decl.file, decl.surface, identityOf(surface, decl)]))
    .digest('hex')
    .slice(0, 16)
}

/**
 * Give every declaration its key (decl.key). Declarations of one file that
 * share an identity (the same flag on two rpk commands in one file, two
 * metrics with one name, unnamed declarations) are told apart by their
 * order in the file: the first keeps the plain key, so a file with no
 * repeats keys as before, and the n-th mixes in n. A span is never folded
 * into another's key.
 */
function assignKeys (surface, decls) {
  const seen = new Map()
  const ordered = decls.map((d, i) => ({ d, i })).sort((a, b) =>
    String(a.d.file).localeCompare(String(b.d.file)) || (a.d.line_start || 0) - (b.d.line_start || 0) || a.i - b.i)
  for (const { d } of ordered) {
    const plain = declKey(surface, d)
    const n = seen.get(plain) || 0
    seen.set(plain, n + 1)
    d.key = n === 0 ? plain : crypto.createHash('sha256').update(JSON.stringify([plain, n])).digest('hex').slice(0, 16)
  }
}

function removalFingerprint (surfaceName, identity) {
  return crypto.createHash('sha256')
    .update(JSON.stringify(['removed', surfaceName, identity]))
    .digest('hex')
    .slice(0, 16)
}

/**
 * Where a declaration lives, for matching the merge-base side against HEAD.
 * Bare names repeat on most surfaces (a `name` field in many proto messages,
 * `enabled` in many CRD structs, the same flag on many rpk commands), so each
 * surface supplies a contextual identity; without one, the name is used.
 */
function identityOf (surface, decl) {
  return surface.identity ? surface.identity(decl) : decl.name
}

function pendingEntry (decl) {
  return {
    surface: decl.surface,
    name: decl.name,
    file: decl.file,
    line_start: decl.line_start,
    line_end: decl.line_end,
    fingerprint: decl.fingerprint,
    ...(decl.key ? { key: decl.key } : {})
  }
}

function removedFilesFor (declarations) {
  const byFile = new Map()
  for (const decl of declarations) {
    const key = `${decl.surface}\0${decl.file}`
    const lines = (decl.removed_lines || 0)
    byFile.set(key, { surface: decl.surface, file: decl.file, lines: (byFile.has(key) ? byFile.get(key).lines : 0) + lines })
  }
  return [...byFile.values()].sort((a, b) => a.surface.localeCompare(b.surface) || a.file.localeCompare(b.file))
}

/**
 * Materialize the merge-base version of `files` into a scratch tree, so a
 * surface extractor can read the pre-image. A surface that declares
 * baseScope 'directory' gets the whole directories instead: the properties
 * extractor pairs each .cc with its .h.
 */
function materializeBase (repoPath, diffBase, files, scope = 'file') {
  const mb = spawnSync('git', ['merge-base', diffBase, 'HEAD'], { cwd: repoPath, encoding: 'utf8' })
  if (mb.status !== 0) throw new Error(`git merge-base ${diffBase} HEAD failed: ${mb.stderr}`)
  const base = mb.stdout.trim()
  const paths = scope === 'directory' ? [...new Set(files.map((f) => path.dirname(f)))] : files
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'lint-strings-base-'))
  const archive = spawnSync('git', ['archive', '--format=tar', base, '--', ...paths], { cwd: repoPath, maxBuffer: 1024 * 1024 * 1024 })
  if (archive.status !== 0) {
    fs.rmSync(scratch, { recursive: true, force: true })
    throw new Error(`git archive ${base} failed: ${archive.stderr}`)
  }
  const untar = spawnSync('tar', ['-x', '-C', scratch], { input: archive.stdout })
  if (untar.status !== 0) {
    fs.rmSync(scratch, { recursive: true, force: true })
    throw new Error(`tar failed: ${untar.stderr}`)
  }
  return scratch
}

/**
 * Doc-string declarations the diff removed or renamed.
 *
 * A deleted line only matters when it belonged to a declaration: removing an
 * include, a struct field or a checksum from a surface file is not a removed
 * surface. So the old side of each affected file is extracted at the merge
 * base, and a declaration counts as removed when its span there lost lines
 * and HEAD, across every file the diff touched, holds fewer declarations with
 * its identity (see identityOf) than the merge base did. Still present means
 * it was edited or moved, and HEAD-side review covers it. Counting, rather
 * than asking whether the identity appears at all, keeps a deletion visible
 * when another declaration shares the identity and survives.
 *
 * Declarations are absent from HEAD by construction, so they cannot be linted;
 * they are reported for the published-content check instead.
 *
 * Surfaces routed without a registered extractor, and any base extraction
 * that fails, fall back to counting raw deleted lines: without an extractor
 * there is no way to tell, and the gate should err toward reviewing.
 *
 * @returns {{ rawFiles: Array, declarations: Array }}
 */
function collectRemovals ({ repoPath, diffBase, removed, surfaces, requested, headBySurface, log }) {
  const only = surfaces && surfaces.length > 0 ? new Set(surfaces) : null
  const rawFiles = []
  const declarations = []

  for (const [surfaceName, files] of Object.entries(removed)) {
    if (only && !only.has(surfaceName)) continue
    const surface = SURFACES[surfaceName]
    const raw = () => {
      for (const [file, lines] of files) rawFiles.push({ surface: surfaceName, file, lines: lines.size })
    }
    if (!surface || !requested.includes(surfaceName)) {
      raw()
      continue
    }

    let scratch = null
    try {
      scratch = materializeBase(repoPath, diffBase, [...files.keys()], surface.baseScope)
      log(`[${surfaceName}] ${files.size} file(s) lost lines; extracting declarations at the merge base...`)
      const baseDecls = surface.extract({ repo: scratch, files: new Set(files.keys()), log })
      const head = headBySurface[surfaceName] ||
        surface.extract({ repo: repoPath, files: new Set(files.keys()), log })
      const keyOf = (decl) => JSON.stringify(identityOf(surface, decl))
      const headCount = new Map()
      for (const decl of head) headCount.set(keyOf(decl), (headCount.get(keyOf(decl)) || 0) + 1)
      const baseCount = new Map()
      const touched = new Map()
      for (const decl of baseDecls) {
        const key = keyOf(decl)
        baseCount.set(key, (baseCount.get(key) || 0) + 1)
        const lost = files.get(decl.file)
        if (!touches(decl, lost)) continue
        let count = 0
        for (const line of lost) if (inSpans(decl, line)) count++
        if (!touched.has(key)) touched.set(key, [])
        touched.get(key).push({ decl, count })
      }
      // HEAD lost `deficit` declarations with this identity. When more
      // touched ones share it than went missing, report the ones that lost
      // the most lines: a deleted declaration loses its whole span.
      const gone = new Map()
      for (const [key, list] of touched) {
        const deficit = baseCount.get(key) - (headCount.get(key) || 0)
        if (deficit <= 0) continue
        const picked = [...list].sort((a, b) => b.count - a.count || a.decl.line_start - b.decl.line_start).slice(0, deficit)
        for (const entry of picked) gone.set(entry.decl, entry.count)
      }
      for (const decl of baseDecls) {
        if (!gone.has(decl)) continue
        const count = gone.get(decl)
        declarations.push({
          surface: surfaceName,
          name: decl.name,
          file: decl.file,
          line_start: decl.line_start,
          line_end: decl.line_end,
          string: decl.string,
          removed_lines: count,
          fingerprint: removalFingerprint(surfaceName, identityOf(surface, decl)),
          key: declKey(surface, { ...decl, surface: surfaceName })
        })
      }
    } catch (err) {
      log(`[${surfaceName}] could not extract the merge-base side (${err.message}); counting raw deleted lines instead`)
      raw()
    } finally {
      if (scratch) fs.rmSync(scratch, { recursive: true, force: true })
    }
  }

  return { rawFiles, declarations }
}

/**
 * Human-readable report (the default --format).
 */
function formatHuman (result) {
  const lines = []
  const { findings, summary } = result

  for (const finding of findings) {
    const span = finding.line_start != null ? `:${finding.line_start}-${finding.line_end}` : ''
    const diffMark = finding.in_pr_diff ? ' [in PR diff]' : ''
    lines.push(`${finding.file}${span}  ${finding.name || '(unresolved name)'}  (${finding.surface})${diffMark}`)
    if (finding.string != null) {
      const preview = finding.string.length > 100 ? `${finding.string.slice(0, 100)}...` : finding.string
      lines.push(`  string: ${JSON.stringify(preview)}`)
    }
    for (const issue of finding.rules) {
      lines.push(`  ${issue.severity.toUpperCase().padEnd(7)} [${issue.id}] ${issue.message}`)
      if (issue.why) lines.push(`          Why: ${issue.why}`)
    }
    lines.push('')
  }

  lines.push('='.repeat(60))
  lines.push('LINT-STRINGS SUMMARY')
  lines.push('='.repeat(60))
  lines.push(`Declarations checked: ${summary.totalDeclarations}`)
  lines.push(`Declarations flagged: ${summary.flaggedDeclarations}`)
  if (summary.alreadyReviewed) {
    lines.push(`Already reviewed on an earlier push (skipped): ${summary.alreadyReviewed}`)
  }
  if (summary.closedChanged) {
    lines.push(`Reviewed on an earlier push and edited since (not reviewed again): ${summary.closedChanged}`)
  }
  if (summary.reviewerWritten) {
    lines.push(`Text a human reviewer suggested on the PR (skipped): ${summary.reviewerWritten}`)
  }
  for (const decl of summary.removedDeclarations || []) {
    lines.push(`Removed or renamed: ${decl.name} (${decl.surface}, ${decl.file})`)
  }
  if (summary.removedSurfaceLines && !(summary.removedDeclarations || []).length) {
    lines.push(`Lines deleted from doc-string surfaces: ${summary.removedSurfaceLines} ` +
      `(${summary.removedSurfaceFiles.length} file(s) with no extractor, so every deleted line counts)`)
  }
  if (summary.unverifiableDeclarations) {
    lines.push(`Declarations with text the extractor could not fully evaluate: ${summary.unverifiableDeclarations} (exact-text rules skipped)`)
  }
  for (const entry of summary.skippedDeclarations || []) {
    lines.push(`Not extracted: ${entry.file}:${entry.line} .${entry.method}() (${entry.surface}): ${entry.reason}`)
  }
  lines.push(`Errors: ${summary.errors}  Warnings: ${summary.warnings}  Info: ${summary.info}`)
  if (Object.keys(summary.byRule).length > 0) {
    lines.push('\nBy rule:')
    for (const [rule, counts] of Object.entries(summary.byRule).sort()) {
      const parts = []
      if (counts.errors) parts.push(`${counts.errors} errors`)
      if (counts.warnings) parts.push(`${counts.warnings} warnings`)
      if (counts.info) parts.push(`${counts.info} info`)
      lines.push(`  ${rule}: ${parts.join(', ')}`)
    }
  }
  if (Object.keys(summary.bySurface).length > 0) {
    lines.push('\nBy surface:')
    for (const [surface, counts] of Object.entries(summary.bySurface).sort()) {
      lines.push(`  ${surface}: ${counts.flagged}/${counts.declarations} declarations flagged (${counts.errors} errors, ${counts.warnings} warnings, ${counts.info} info)`)
    }
  }
  for (const entry of result.unsupported_surfaces || []) {
    lines.push(`\nNote: diff touches ${entry.surface} files but that surface has no extractor registered yet: ${entry.files.join(', ')}`)
  }
  return lines.join('\n')
}

/**
 * Every rule, once, with the surfaces it runs on: what --list-rules prints and
 * what the Rules section of CLI_REFERENCE.adoc is generated from. Read off the
 * rule objects through rulesFor(), so a surface's skipRules and a new rule are
 * reflected without a list to keep in step.
 *
 * @param {Object} [options]
 * @param {string[]} [options.surfaces] - Only rules that run on these surfaces
 * @returns {Array<{id, surfaces, severity, tier, description, why, standard}>}
 */
function listRules ({ surfaces = null } = {}) {
  const names = surfaces && surfaces.length > 0 ? surfaces : Object.keys(SURFACES)
  for (const name of names) {
    if (!SURFACES[name]) throw new Error(`Unknown surface "${name}". Registered: ${Object.keys(SURFACES).join(', ')}`)
  }
  const byId = new Map()
  for (const [surfaceName, surface] of Object.entries(SURFACES)) {
    for (const rule of rulesFor(surface)) {
      if (!byId.has(rule.name)) {
        byId.set(rule.name, {
          id: rule.name,
          surfaces: [],
          severity: rule.severity,
          // The tier a finding of this rule lands in (see issueTier).
          tier: issueTier(rule, rule.severity),
          description: rule.description,
          why: rule.why,
          standard: rule.standard
        })
      }
      byId.get(rule.name).surfaces.push(surfaceName)
    }
  }
  return [...byId.values()].filter((rule) => rule.surfaces.some((name) => names.includes(name)))
}

/** Human-readable --list-rules output. */
function formatRulesHuman (rules) {
  const lines = []
  for (const rule of rules) {
    lines.push(`${rule.id} (${rule.severity}, ${rule.tier})`)
    lines.push(`  Surfaces: ${rule.surfaces.join(', ')}`)
    lines.push(`  Checks: ${rule.description}`)
    lines.push(`  Why: ${rule.why}`)
    lines.push(`  Standard: ${rule.standard}`)
    lines.push('')
  }
  lines.push(`${rules.length} rule(s)`)
  return lines.join('\n')
}

/**
 * The Rules section of CLI_REFERENCE.adoc: one table per surface, generated
 * by tools/generate-cli-docs.js from `lint-strings --list-rules --format
 * json`. A rule that runs on several surfaces appears in each table, so a
 * reader looking up one surface sees everything that checks it.
 */
function formatRulesAsciidoc (rules) {
  // Table cells: a bare | starts a new cell, {name} reads as an attribute,
  // and a spaced -- (the helm-docs marker) becomes an em dash.
  const cell = (text) => String(text)
    .replace(/\|/g, '\\|')
    .replace(/\{/g, '\\{')
    .replace(/(^|\s)--(?=\s|$)/g, '$1\\--')
  const surfaceNames = []
  for (const rule of rules) for (const name of rule.surfaces) if (!surfaceNames.includes(name)) surfaceNames.push(name)
  const order = Object.keys(SURFACES)
  surfaceNames.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  let doc = '*Rules:*\n\n'
  doc += 'Generated from `doc-tools lint-strings --list-rules`. Each rule links the section of the docs team standard it enforces.\n\n'
  doc += 'The tier decides where the doc-strings PR review puts a finding: `wrong` and `unclear` findings are posted on the pull request, and `style` findings go to the job summary only. An error-severity finding is never below `unclear`, and an info-severity finding is always `style`.\n\n'
  for (const name of surfaceNames) {
    doc += `.${name}\n[cols="2,1,1,3,4",options="header"]\n|===\n|Rule |Severity |Tier |Checks |Why\n\n`
    for (const rule of rules.filter((r) => r.surfaces.includes(name))) {
      doc += `|\`${rule.id}\`\n|${rule.severity}\n|${rule.tier}\n|${cell(rule.description)}\n|${cell(rule.why)} ${rule.standard}[Standard]\n\n`
    }
    doc += '|===\n\n'
  }
  return doc
}

/**
 * Read a --reviewed or --closed file: fingerprints or declaration keys
 * separated by whitespace or commas (both are 16 hex digits).
 * Anything that is not a 16-hex-digit token is ignored, and a missing
 * file is an empty set, so a first run and a corrupted cache both mean
 * "review everything" rather than an error.
 */
function readFingerprints (file) {
  let text = ''
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return new Set()
  }
  return new Set(text.split(/[\s,]+/).filter((token) => /^[0-9a-f]{16}$/.test(token)))
}

// Shorter passages are labels, lead-ins ("Suggest replacing this with:") or
// fragments that occur in many strings, so matching on them would skip
// declarations nobody reviewed.
const MIN_REVIEWER_PASSAGE = 40

function normalizeText (text) {
  return String(text == null ? '' : text).replace(/\s+/g, ' ').trim()
}

/**
 * Passages from human review comments that a declaration can be matched
 * against: the body of every ```suggestion block, and every prose paragraph
 * outside a code block. Whitespace is collapsed so a paragraph the author
 * re-wrapped to the file's line length still matches.
 */
function reviewerPassagesFrom (bodies) {
  const passages = new Set()
  for (const body of Array.isArray(bodies) ? bodies : []) {
    if (typeof body !== 'string') continue
    const chunks = [...body.matchAll(/```suggestion[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1])
    chunks.push(...body.replace(/```[\s\S]*?(```|$)/g, '\n\n').split(/\n\s*\n/))
    for (const chunk of chunks) {
      const text = normalizeText(chunk)
      if (text.length >= MIN_REVIEWER_PASSAGE) passages.add(text)
    }
  }
  return [...passages]
}

// A changed line shorter than this ("per topic.", "For example,") occurs in
// too many paragraphs to say who wrote it, so it never counts as a
// reviewer's. That errs toward reviewing.
const MIN_REVIEWER_LINE = 12

/**
 * The lines this PR changed inside a declaration's span, as HEAD has them.
 * Lines with no letters or digits (a closing backtick, a blank line) say
 * nothing about who wrote the string and are left out.
 */
function changedLinesOf (repoPath, decl, lineSet, cache) {
  if (!lineSet) return []
  if (!cache.has(decl.file)) {
    let lines = null
    try {
      lines = fs.readFileSync(path.join(repoPath, decl.file), 'utf8').split('\n')
    } catch {}
    cache.set(decl.file, lines)
  }
  const lines = cache.get(decl.file)
  if (!lines) return []
  const out = []
  for (const [start, end] of spansOf(decl)) {
    if (start == null || end == null) continue
    for (let n = start; n <= end; n++) {
      if (!lineSet.has(n) || n > lines.length) continue
      const text = normalizeText(lines[n - 1])
      if (/[A-Za-z0-9]/.test(text)) out.push({ line: n, text })
    }
  }
  return out
}

/**
 * The passages a declaration contains whole. A reviewer's proposed wording
 * lands in the string as written, but a comment that quotes the string to
 * criticize it ("Please change this: ...") carries a lead-in the string
 * does not have, so it never counts as the reviewer writing the string.
 */
function passagesInDeclaration (decl, passages) {
  const forms = [normalizeText(decl.string), normalizeText(decl.declaration_text)].filter(Boolean)
  return passages.filter((passage) => forms.some((form) => form.includes(passage)))
}

/**
 * True when a human reviewer wrote this line on the PR: it appears whole in
 * one of their passages. Matching per line, not per string, means an author
 * who keeps a reviewer's paragraph and rewrites the next one still gets the
 * new paragraph reviewed (streaming-enterprise PR 461 is the case this
 * exists for: the review argued with help text applied from a reviewer).
 */
function writtenByReviewer (line, passages) {
  return line.length >= MIN_REVIEWER_LINE && passages.some((passage) => passage.includes(line))
}

/**
 * Read a --reviewer-comments file: a JSON array of comment bodies. A missing
 * or unparseable file yields no passages, so it means "review everything".
 */
function readReviewerComments (file) {
  try {
    return reviewerPassagesFrom(JSON.parse(fs.readFileSync(file, 'utf8')))
  } catch {
    return []
  }
}

/**
 * CLI entry point shared by bin/doc-tools.js and direct invocation
 * (node tools/lint-strings --repo <path> ...).
 *
 * Exit code contract: always 0 (suggest, never block), unless --strict is
 * passed AND there is at least one error-severity finding.
 */
function runCli (options) {
  if (options.listRules) {
    let rules
    try {
      rules = listRules({ surfaces: options.surface ? String(options.surface).split(',').map((s) => s.trim()).filter(Boolean) : null })
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(2)
    }
    console.log(options.format === 'json' ? JSON.stringify(rules, null, 2) : formatRulesHuman(rules))
    process.exitCode = 0
    return
  }

  let result
  try {
    result = lintStrings({
      repo: options.repo,
      surfaces: options.surface ? String(options.surface).split(',').map((s) => s.trim()).filter(Boolean) : null,
      diffBase: options.diff || null,
      skipRules: options.skipRules ? String(options.skipRules).split(',').map((s) => s.trim()).filter(Boolean) : [],
      onlyRules: options.onlyRules ? String(options.onlyRules).split(',').map((s) => s.trim()).filter(Boolean) : null,
      reviewedFingerprints: options.reviewed ? readFingerprints(options.reviewed) : null,
      reviewerPassages: options.reviewerComments ? readReviewerComments(options.reviewerComments) : null,
      closedKeys: options.closed ? readFingerprints(options.closed) : null
    })
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exit(2)
  }

  if (options.format === 'json') {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(formatHuman(result))
  }

  // exitCode, not process.exit(): exiting immediately drops whatever part of
  // a large report is still buffered when stdout is a pipe, so a caller
  // piping --format json into another process got truncated JSON.
  process.exitCode = options.strict && result.summary.errors > 0 ? 1 : 0
}

module.exports = { lintStrings, formatHuman, listRules, formatRulesHuman, formatRulesAsciidoc, runCli, SURFACES, rulesFor, fingerprint, declKey, readFingerprints, reviewerPassagesFrom, readReviewerComments, pageContext }

// Direct usage: node tools/lint-strings --repo <path> [--surface a,b]
//   [--diff <base>] [--format json|human] [--strict]
//   or: node tools/lint-strings --list-rules [--surface a,b] [--format json|human]
if (require.main === module) {
  const args = process.argv.slice(2)
  const options = {}
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--repo') options.repo = args[++i]
    else if (arg === '--surface') options.surface = args[++i]
    else if (arg === '--diff') options.diff = args[++i]
    else if (arg === '--format') options.format = args[++i]
    else if (arg === '--skip-rules') options.skipRules = args[++i]
    else if (arg === '--only-rules') options.onlyRules = args[++i]
    else if (arg === '--reviewed') options.reviewed = args[++i]
    else if (arg === '--closed') options.closed = args[++i]
    else if (arg === '--reviewer-comments') {
      // A present flag with no operand must not act like an absent one, or
      // `--reviewer-comments --strict` would read --strict as the file and
      // quietly turn strict mode off.
      const operand = args[i + 1]
      if (!operand || operand.startsWith('-')) {
        console.error('--reviewer-comments requires a file path')
        process.exit(2)
      }
      options.reviewerComments = args[++i]
    }
    else if (arg === '--strict') options.strict = true
    else if (arg === '--list-rules') options.listRules = true
    else {
      console.error(`Unknown argument: ${arg}`)
      console.error('Usage: node tools/lint-strings --repo <path> [--surface a,b] [--diff <base>] [--format json|human] [--skip-rules a,b] [--only-rules a,b] [--reviewed <file>] [--closed <file>] [--reviewer-comments <file>] [--strict]\n       node tools/lint-strings --list-rules [--surface a,b] [--format json|human]')
      process.exit(2)
    }
  }
  runCli(options)
}
