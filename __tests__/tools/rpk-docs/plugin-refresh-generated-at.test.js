'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')

// The handler destructures spawnSync at load time, so mock it first
jest.mock('child_process')
const { spawnSync } = require('child_process')

const { handleRpkDocsGeneration } = require('../../../tools/rpk-docs/rpk-docs-handler.js')

// A plugin refresh changes one plugin's subtree and plugin_versions entry.
// Parallel refreshes of different plugins must touch disjoint lines of the
// snapshot, so the shared top-level generated_at keeps its baseline value.
describe('plugin refresh snapshot', () => {
  let tmp

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-refresh-'))
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    jest.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    jest.restoreAllMocks()
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  test('keeps the baseline generated_at', async () => {
    const connect = (description) => ({
      name: 'connect',
      description: 'A stream processor for mundane tasks - https://docs.redpanda.com/redpanda-connect',
      commands: [
        { name: 'install', description: 'Install Redpanda Connect', flags: [] },
        { name: 'lint', description, usage: 'rpk connect lint [flags]', flags: [{ name: 'deprecated', type: 'bool', description: 'Print linting errors for the presence of deprecated fields.', from_plugin: true }] }
      ]
    })
    const baseline = {
      rpk_version: 'v26.3.1',
      plugin_versions: { connect: '4.120.0' },
      generated_at: '2026-12-04T16:04:26.882Z',
      raw_tree: { name: 'rpk', description: 'rpk is the Redpanda CLI & toolbox', global_flags: [], commands: [connect('Parse Redpanda Connect configs and report any linting errors')] }
    }
    baseline.tree = baseline.raw_tree
    const dataDir = path.join(tmp, 'docs-data')
    fs.mkdirSync(dataDir)
    const snapshotPath = path.join(dataDir, 'rpk-v26.3.1.json')
    fs.writeFileSync(snapshotPath, JSON.stringify(baseline))
    const rpkBin = path.join(tmp, 'rpk')
    fs.writeFileSync(rpkBin, '')

    const fresh = { name: 'rpk', commands: [connect('Parse Redpanda Connect configs and report any linting errors. Exits with status code 1 on any linting error.')] }
    spawnSync.mockImplementation((cmd, args) => {
      if (args && args[0] === '--print-tree') return { status: 0, stdout: JSON.stringify(fresh), stderr: '' }
      if (args && args.includes('--version')) return { status: 0, stdout: 'Version: 4.121.0\n', stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    })

    await handleRpkDocsGeneration({
      fromJson: snapshotPath,
      plugin: 'connect',
      pluginVersion: '4.121.0',
      rpkBin,
      dataDir,
      outputDir: path.join(tmp, 'out')
    })

    const saved = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'))
    expect(saved.raw_tree.commands[0].commands[1].description).toContain('Exits with status code 1')
    expect(saved.generated_at).toBe('2026-12-04T16:04:26.882Z')
  })
})
