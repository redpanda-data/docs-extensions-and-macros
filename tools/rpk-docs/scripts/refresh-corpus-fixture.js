#!/usr/bin/env node
'use strict'

/**
 * Refresh the rpk corpus fixture from a redpanda-data/docs checkout.
 *
 * Writes __tests__/docs-data/rpk-snapshot.json (the newest docs-data/rpk-v*.json
 * snapshot's raw_tree, every field kept, so examples and usage are covered)
 * and __tests__/docs-data/rpk-overrides.json (docs-data/rpk-overrides.json
 * as is). Then run the corpus test: it lists every violation that changed.
 *
 * Usage: node tools/rpk-docs/scripts/refresh-corpus-fixture.js <docs-checkout> [--commit <sha>]
 */

const fs = require('fs')
const path = require('path')
const { latestSnapshotName } = require('../fixture-age')

function main(argv) {
  const docs = argv[0]
  if (!docs || docs === '--help' || docs === '-h') {
    console.log('Usage: refresh-corpus-fixture.js <docs-checkout> [--commit <sha>]')
    return docs ? 0 : 2
  }
  const commitIndex = argv.indexOf('--commit')
  const commit = commitIndex === -1 ? null : argv[commitIndex + 1]
  const dataDir = path.join(docs, 'docs-data')
  const name = latestSnapshotName(fs.readdirSync(dataDir))
  if (!name) throw new Error(`No rpk-v*.json snapshot in ${dataDir}`)
  const snapshot = JSON.parse(fs.readFileSync(path.join(dataDir, name), 'utf8'))
  const overrides = fs.readFileSync(path.join(dataDir, 'rpk-overrides.json'), 'utf8')

  const at = commit ? `@${commit}` : ''
  const fixture = {
    _comment: 'Mirror of the newest rpk snapshot in redpanda-data/docs (raw_tree only, every field kept). Read by __tests__/tools/rpk-docs/output-check-corpus.test.js together with rpk-overrides.json beside it, which mirrors docs-data/rpk-overrides.json. Refresh both with tools/rpk-docs/scripts/refresh-corpus-fixture.js. The scheduled rpk-output-check-live workflow fails when this falls more than one release behind docs main.',
    source: {
      repo: 'redpanda-data/docs',
      snapshot: `docs-data/${name}${at}`,
      overrides: `docs-data/rpk-overrides.json${at}`
    },
    rpk_version: snapshot.rpk_version,
    plugin_versions: snapshot.plugin_versions || {},
    raw_tree: snapshot.raw_tree || snapshot.tree
  }
  const outDir = path.join(__dirname, '../../../__tests__/docs-data')
  fs.writeFileSync(path.join(outDir, 'rpk-snapshot.json'), JSON.stringify(fixture, null, 1) + '\n')
  fs.writeFileSync(path.join(outDir, 'rpk-overrides.json'), overrides)
  console.log(`Wrote the rpk corpus fixture from ${name} (${snapshot.rpk_version}, plugins ${JSON.stringify(fixture.plugin_versions)})`)
  return 0
}

if (require.main === module) {
  try {
    process.exitCode = main(process.argv.slice(2))
  } catch (err) {
    console.error(`Error: ${err.message}`)
    process.exitCode = 2
  }
}

module.exports = { main }
