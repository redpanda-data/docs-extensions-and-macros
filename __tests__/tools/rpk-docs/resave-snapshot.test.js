'use strict'

const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const { handleRpkDocsGeneration } = require('../../../tools/rpk-docs/rpk-docs-handler.js')

describe('--resave-snapshot on an overrides-only re-render', () => {
  let repo
  let cwd

  const rawTree = {
    name: 'rpk',
    description: 'rpk',
    usage: 'rpk [command]',
    commands: [
      { name: 'topic', description: 'Manage topics', usage: 'rpk topic [command]', flags: [], commands: [] }
    ]
  }

  const snapshotPath = () => path.join(repo, 'docs-data', 'rpk-v9.9.9.json')
  const overridesPath = () => path.join(repo, 'docs-data', 'rpk-overrides.json')
  const read = () => JSON.parse(fs.readFileSync(snapshotPath(), 'utf8'))
  const topic = (tree) => tree.commands.find(c => c.name === 'topic')

  const writeOverrides = (description) => fs.writeFileSync(
    overridesPath(),
    JSON.stringify({ commands: { 'rpk topic': { description } } })
  )

  const setup = () => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-resave-'))
    spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: repo })
    fs.mkdirSync(path.join(repo, 'docs-data'))
    fs.writeFileSync(snapshotPath(), JSON.stringify({
      rpk_version: 'v9.9.9',
      generated_at: '2026-01-01T00:00:00.000Z',
      plugin_versions: { ai: '1.0.0' },
      tree: rawTree,
      raw_tree: rawTree
    }, null, 2))
    process.chdir(repo)
  }

  const run = (extra = {}) => handleRpkDocsGeneration({
    fromJson: snapshotPath(),
    outputDir: path.join(repo, 'modules', 'reference', 'pages', 'rpk'),
    ...extra
  })

  beforeEach(() => {
    cwd = process.cwd()
    jest.spyOn(console, 'log').mockImplementation(() => {})
    jest.spyOn(console, 'warn').mockImplementation(() => {})
    delete process.env.GITHUB_BASE_REF
    setup()
  })

  afterEach(() => {
    process.chdir(cwd)
    fs.rmSync(repo, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  test('a changed override reaches tree and leaves the rest of the snapshot alone', async () => {
    writeOverrides('Create and manage topics.')
    await run({ resaveSnapshot: true })
    const after = read()
    expect(topic(after.tree).description).toBe('Create and manage topics.')
    expect(after.raw_tree).toEqual(rawTree)
    expect(after.rpk_version).toBe('v9.9.9')
    expect(after.plugin_versions).toEqual({ ai: '1.0.0' })
    expect(after.generated_at).not.toBe('2026-01-01T00:00:00.000Z')
  })

  test('a second run with the same overrides does not rewrite the file', async () => {
    writeOverrides('Create and manage topics.')
    await run({ resaveSnapshot: true })
    const first = fs.readFileSync(snapshotPath(), 'utf8')
    await run({ resaveSnapshot: true })
    expect(fs.readFileSync(snapshotPath(), 'utf8')).toBe(first)
  })

  test('without the flag the snapshot is never written', async () => {
    writeOverrides('Create and manage topics.')
    const before = fs.readFileSync(snapshotPath(), 'utf8')
    await run()
    expect(fs.readFileSync(snapshotPath(), 'utf8')).toBe(before)
  })

  test('a snapshot with no raw_tree is left alone', async () => {
    const data = read()
    delete data.raw_tree
    fs.writeFileSync(snapshotPath(), JSON.stringify(data, null, 2))
    const before = fs.readFileSync(snapshotPath(), 'utf8')
    writeOverrides('Create and manage topics.')
    await run({ resaveSnapshot: true })
    expect(fs.readFileSync(snapshotPath(), 'utf8')).toBe(before)
  })
})
