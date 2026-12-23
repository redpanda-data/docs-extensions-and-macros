'use strict'

// The output check on docs main's newest snapshot and overrides, which the
// scheduled rpk-output-check-live workflow fetches (redpanda-data/docs is
// private) and points RPK_LIVE_DOCS_DATA at. The corpus fixture is a copy,
// so this is what catches a help-text shape that reached the docs after the
// copy was taken. Skipped when RPK_LIVE_DOCS_DATA is not set.
//
// RPK_LIVE_DOCS_DATA is a directory holding the snapshot and
// rpk-overrides.json, plus names.txt: the docs-data file names, one per line.

const fs = require('fs')
const path = require('path')
const { checkTree, checkPages, generatePagesForCheck, violationKey, reportLines } = require('../../../tools/rpk-docs/check-output')
const { fixtureLag, latestSnapshotName } = require('../../../tools/rpk-docs/fixture-age')

const liveDir = process.env.RPK_LIVE_DOCS_DATA
const describeLive = liveDir ? describe : describe.skip

describeLive('rpk-docs output check on docs main', () => {
  let names
  let snapshot
  let overrides

  beforeAll(() => {
    names = fs.readFileSync(path.join(liveDir, 'names.txt'), 'utf8').split('\n').map(s => s.trim()).filter(Boolean)
    snapshot = JSON.parse(fs.readFileSync(path.join(liveDir, latestSnapshotName(names)), 'utf8'))
    overrides = JSON.parse(fs.readFileSync(path.join(liveDir, 'rpk-overrides.json'), 'utf8'))
  })

  test('the corpus fixture is at most one release behind', () => {
    const fixture = require('../../docs-data/rpk-snapshot.json')
    // On failure: refresh with tools/rpk-docs/scripts/refresh-corpus-fixture.js
    // and update rpk-output-check-known.json from the corpus test's report.
    expect(fixtureLag(fixture, snapshot, names)).toEqual([])
  })

  test('no violation beyond the known ones', async () => {
    const known = new Set(require('../../docs-data/rpk-output-check-known.json').violations)
    const warn = console.warn
    console.warn = () => {}
    let generated
    try {
      const result = checkTree(snapshot.raw_tree || snapshot.tree, overrides)
      generated = await generatePagesForCheck(snapshot, overrides)
      const pages = checkPages(generated.pageDirs)
      const added = [...result.violations, ...pages.violations].filter(v => !known.has(violationKey(v)))
      expect(reportLines({ violations: added, unusedExceptions: result.unusedExceptions })).toEqual([])
    } finally {
      console.warn = warn
      if (generated) fs.rmSync(generated.dir, { recursive: true, force: true })
    }
  }, 180000)
})
