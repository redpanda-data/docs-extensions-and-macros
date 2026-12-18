'use strict'

// Runs the rpk-docs output check over a real command tree with the real
// overrides, the same way `doc-tools generate rpk-docs --check-output` does:
// every text through the generator's own calls, then every generated page
// rendered. A fixture passes while the live corpus breaks: DOC-2686's four
// bugs only showed on real rpk ai help text. See the _comment in
// rpk-snapshot.json for where both files come from.
//
// The check finds violations on today's data that are still being fixed.
// They are listed in rpk-output-check-known.json, and this test holds that
// list exact in both directions: a new violation fails, and so does a listed
// one that no longer happens, so the list shrinks as fixes land and never
// grows without a pull request that adds to it on purpose.

const fs = require('fs')
const path = require('path')
const { checkTree, checkPages, generatePagesForCheck, violationKey, reportLines } = require('../../../tools/rpk-docs/check-output')

const dataDir = path.join(__dirname, '../../docs-data')
const snapshot = require(path.join(dataDir, 'rpk-snapshot.json'))
const overrides = require(path.join(dataDir, 'rpk-overrides.json'))
const known = require(path.join(dataDir, 'rpk-output-check-known.json')).violations

describe('rpk-docs output check on the real corpus', () => {
  let result
  let pages

  beforeAll(async () => {
    const warn = console.warn
    console.warn = () => {}
    let generated
    try {
      result = checkTree(snapshot.raw_tree, overrides)
      generated = await generatePagesForCheck(snapshot, overrides)
      pages = checkPages(generated.pageDirs)
    } finally {
      console.warn = warn
      if (generated) fs.rmSync(generated.dir, { recursive: true, force: true })
    }
  }, 120000)

  test('covers every description, section, examples block, summary, and flag', () => {
    expect(result.checked).toBeGreaterThan(3000)
    // Counted from the texts checked, not from the violations, so a fix
    // that clears every violation of one kind does not fail this.
    expect(result.scopes.description).toBeGreaterThan(500)
    expect(result.scopes.summary).toBe(result.scopes.description)
    expect(result.scopes.section).toBeGreaterThan(40)
    expect(result.scopes.examples).toBeGreaterThan(80)
    expect(result.scopes.flag).toBeGreaterThan(2000)
  })

  test('renders every generated page', () => {
    expect(pages.checked).toBeGreaterThan(500)
  })

  test('the fixture keeps the examples and usage fields', () => {
    let examples = 0
    let usage = 0
    const walk = (node) => {
      if (node.examples) examples++
      if (node.usage) usage++
      for (const child of node.commands || []) walk(child)
    }
    walk(snapshot.raw_tree)
    expect(examples).toBeGreaterThan(100)
    expect(usage).toBeGreaterThan(500)
  })

  test('the violations are exactly the known ones', () => {
    const keys = [...new Set([...result.violations, ...pages.violations].map(violationKey))].sort()
    const listed = new Set(known)
    const current = new Set(keys)
    const added = [...result.violations, ...pages.violations].filter(v => !listed.has(violationKey(v)))
    // On failure, "new" holds one report line per violation the change
    // introduced (fix it), and "gone" the entries a fix made obsolete
    // (delete them from rpk-output-check-known.json).
    expect({
      new: reportLines({ violations: added, unusedExceptions: [] }),
      gone: known.filter(k => !current.has(k))
    }).toEqual({ new: [], gone: [] })
  })

  test('every outputCheckExceptions entry still matches a violation', () => {
    expect(result.unusedExceptions).toEqual([])
  })

  test('reports the textTransformations rules that have no effect', () => {
    // Advisory, not a failure: a rule can guard against help text that is
    // not in this snapshot. The count moves when the overrides do.
    expect(result.unusedRules.length).toBeGreaterThan(0)
    for (const r of result.unusedRules) {
      expect(overrides.textTransformations.replacements[r.index].pattern).toBe(r.rule.pattern)
    }
  })
})
