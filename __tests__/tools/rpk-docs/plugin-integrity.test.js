'use strict'

// Plugin handling in full regenerations: failed installs, rejected pins,
// version stamps for rpk-owned plugin commands, help parsing, and flags that
// rpk takes for itself. Tree excerpts come from the raw_tree of
// docs-data/rpk-v26.3.1.json in redpanda-data/docs; help text comes from
// real rpai 0.2.90 and Redpanda Connect 4.106.0 binaries.

const fs = require('fs')
const os = require('os')
const path = require('path')

// The handler destructures spawnSync at load time, so mock it first
jest.mock('child_process')
const { spawnSync } = require('child_process')

const {
  fetchRpkTreeFromLinuxSource,
  carryForwardFailedPlugins,
  generatePRSummary,
  updateOverridesWithIntroducedVersions,
  parseCobraFlags,
  parseUrfaveFlags,
  enrichPluginTreeWithFlags
} = require('../../../tools/rpk-docs/rpk-docs-handler.js')
const { rpkInterceptNote } = require('../../../tools/rpk-docs/generate-rpk-docs.js')
const { isRpkOwnedPluginPath } = require('../../../tools/rpk-docs/known-plugins.js')
const { generateRpkDiff } = require('../../../tools/rpk-docs/report-delta.js')

// rpk k8s from the v26.3.1 raw_tree, reduced to names, flags and types
const K8S_NODE = { name: 'k8s', commands: [{ name: 'install', flags: [{ name: 'force', type: 'bool' }, { name: 'plugin-version', type: 'string' }] }, { name: 'multicluster', commands: [{ name: 'bootstrap', flags: [{ name: 'context', type: 'strings' }, { name: 'kubeconfig', type: 'string' }, { name: 'namespace', type: 'string' }] }, { name: 'bundle', flags: [{ name: 'output', shorthand: 'o', type: 'string' }, { name: 'verbose', shorthand: 'v', type: 'bool' }] }, { name: 'status', flags: [{ name: 'context', type: 'strings' }] }] }, { name: 'uninstall', flags: [{ name: 'force', type: 'bool' }, { name: 'include-shadowed', type: 'bool' }] }, { name: 'upgrade', flags: [{ name: 'no-confirm', type: 'bool' }] }, { name: 'version' }] }

// rpk's global flags from the v26.3.1 raw_tree
const GLOBAL_FLAGS = [
  { name: 'config', type: 'string' },
  { name: 'config-opt', shorthand: 'X', type: 'stringArray' },
  { name: 'ignore-profile', type: 'bool' },
  { name: 'profile', type: 'string' },
  { name: 'verbose', shorthand: 'v', type: 'bool' }
]

const shimOnly = (node) => ({ ...node, commands: node.commands.filter(c => ['install', 'uninstall', 'upgrade'].includes(c.name)) })

beforeEach(() => {
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  jest.restoreAllMocks()
  spawnSync.mockReset()
})

describe('fetchRpkTreeFromLinuxSource pins', () => {
  let src
  beforeEach(() => {
    src = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-src-'))
    fs.mkdirSync(path.join(src, 'cmd', 'rpk'), { recursive: true })
    fs.writeFileSync(path.join(src, 'cmd', 'rpk', 'main.go'), 'package main\n')
  })
  afterEach(() => fs.rmSync(src, { recursive: true, force: true }))

  test('leaves out a pin that rpk rejected, so the installed latest is recorded', () => {
    const installs = []
    spawnSync.mockImplementation((cmd, args) => {
      if (args[0] === 'run') return { status: 0, stdout: 'abc123\n', stderr: '' }
      if (args.includes('install')) {
        installs.push(args.slice(3))
        // rpk's pin regex caps each segment at two digits (4.120.0 fails)
        if (args[3] === 'connect' && args.includes('--connect-version')) {
          return { status: 1, stdout: '', stderr: 'Error: version "4.120.0" is not valid' }
        }
        return { status: 0, stdout: '', stderr: '' }
      }
      if (args.includes('--print-tree')) return { status: 0, stdout: JSON.stringify({ name: 'rpk', commands: [K8S_NODE] }), stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    })
    const { appliedPins, installedPlugins } = fetchRpkTreeFromLinuxSource(src, { connect: '4.120.0', k8s: '26.2.7', oxla: '1.0.0' })
    expect(installedPlugins).toEqual(expect.arrayContaining(['connect', 'k8s']))
    // k8s used its pin; connect fell back to latest; oxla has no version flag
    expect(appliedPins).toEqual({ k8s: '26.2.7' })
    expect(installs).toContainEqual(['connect', 'install'])
  })
})

describe('carryForwardFailedPlugins', () => {
  const baseline = {
    raw_tree: { name: 'rpk', commands: [{ name: 'debug' }, K8S_NODE] },
    plugin_versions: { k8s: '26.2.7', ai: '0.2.139' },
    plugin_flag_sources: { k8s: 'help' }
  }

  test('restores the baseline subtree and version of a plugin whose install failed', () => {
    // A failed install leaves rpk's shim only
    const current = { name: 'rpk', commands: [{ name: 'debug' }, shimOnly(K8S_NODE)] }
    const { tree, carried, dropped } = carryForwardFailedPlugins(current, baseline, ['k8s'])
    const k8s = tree.commands.find(c => c.name === 'k8s')
    expect(k8s.commands.map(c => c.name)).toEqual(['install', 'multicluster', 'uninstall', 'upgrade', 'version'])
    expect(carried).toEqual([{ plugin: 'k8s', version: '26.2.7', flagSource: 'help' }])
    expect(dropped).toEqual([])
  })

  test("keeps this run's shim commands, which ship in rpk", () => {
    const shim = shimOnly(K8S_NODE)
    shim.commands = shim.commands.map(c => c.name === 'upgrade' ? { ...c, flags: [...c.flags, { name: 'new-rpk-flag', type: 'bool' }] } : c)
    const { tree } = carryForwardFailedPlugins({ name: 'rpk', commands: [shim] }, baseline, ['k8s'])
    const upgrade = tree.commands[0].commands.find(c => c.name === 'upgrade')
    expect(upgrade.flags.map(f => f.name)).toContain('new-rpk-flag')
  })

  test('looks past a shim-only snapshot to the next baseline', () => {
    const current = { name: 'rpk', commands: [shimOnly(K8S_NODE)] }
    // What an earlier failed run saved for this version
    const shimOnlySnapshot = { raw_tree: { name: 'rpk', commands: [shimOnly(K8S_NODE)] }, plugin_versions: {} }
    const { tree, carried, dropped } = carryForwardFailedPlugins(current, [shimOnlySnapshot, null, baseline], ['k8s'])
    expect(tree.commands[0].commands.map(c => c.name)).toContain('multicluster')
    expect(carried).toEqual([{ plugin: 'k8s', version: '26.2.7', flagSource: 'help' }])
    expect(dropped).toEqual([])
    expect(carryForwardFailedPlugins(current, [shimOnlySnapshot], ['k8s']).dropped).toEqual(['k8s'])
  })

  test('reports a failed plugin that no baseline has', () => {
    const current = { name: 'rpk', commands: [shimOnly(K8S_NODE)] }
    const { tree, carried, dropped } = carryForwardFailedPlugins(current, null, ['k8s'])
    expect(tree).toBe(current)
    expect(carried).toEqual([])
    expect(dropped).toEqual(['k8s'])
  })

  test('lists failed plugins in the PR summary', () => {
    const summary = generatePRSummary({
      rpkVersion: 'v26.3.2',
      commandCount: 1,
      filesGenerated: 1,
      validationResult: { summary: { totalErrors: 0, totalWarnings: 0 }, results: [] },
      carriedPlugins: [{ plugin: 'k8s', version: '26.2.7' }],
      droppedPlugins: ['connect']
    })
    expect(summary).toContain('### Plugin install failures')
    expect(summary).toContain('`rpk k8s`: kept the commands and version (26.2.7) from the baseline snapshot')
    expect(summary).toContain('`rpk connect`: no baseline snapshot has its commands')
  })
})

describe('introducedInVersion for rpk-owned plugin commands', () => {
  let dir
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-ov-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  test('stamps the plugin root and shim with the rpk version, plugin commands with the plugin version', () => {
    const ovPath = path.join(dir, 'rpk-overrides.json')
    fs.writeFileSync(ovPath, JSON.stringify({ commands: {} }))
    updateOverridesWithIntroducedVersions({
      details: {
        newCommands: [{ path: 'rpk k8s' }, { path: 'rpk k8s install' }, { path: 'rpk connect upgrade' }, { path: 'rpk k8s multicluster bundle' }],
        newFlags: [{ commandPath: 'rpk ai install', flagName: 'force' }, { commandPath: 'rpk k8s multicluster bundle', flagName: 'verbose' }]
      }
    }, ovPath, 'v26.3.2', { k8s: '26.2.7', connect: '4.121.0', ai: '0.2.140' })
    const { commands } = JSON.parse(fs.readFileSync(ovPath, 'utf8'))
    expect(commands['rpk k8s'].introducedInVersion).toBe('v26.3.2')
    expect(commands['rpk k8s install'].introducedInVersion).toBe('v26.3.2')
    expect(commands['rpk connect upgrade'].introducedInVersion).toBe('v26.3.2')
    expect(commands['rpk ai install'].flags.force.introducedInVersion).toBe('v26.3.2')
    expect(commands['rpk k8s multicluster bundle'].introducedInVersion).toBe('26.2.7')
    expect(commands['rpk k8s multicluster bundle'].flags.verbose.introducedInVersion).toBe('26.2.7')
  })

  test('the shim is stamped even when the plugin is not attributable', () => {
    const ovPath = path.join(dir, 'rpk-overrides.json')
    fs.writeFileSync(ovPath, JSON.stringify({ commands: {} }))
    updateOverridesWithIntroducedVersions({
      details: { newCommands: [{ path: 'rpk k8s install' }, { path: 'rpk k8s version' }], newFlags: [] }
    }, ovPath, 'v26.3.2', { k8s: '26.2.7' }, { attributablePlugins: [] })
    const { commands } = JSON.parse(fs.readFileSync(ovPath, 'utf8'))
    expect(commands['rpk k8s install'].introducedInVersion).toBe('v26.3.2')
    expect(commands['rpk k8s version']).toBeUndefined()
  })

  test('a new flag on a plugin root is the plugin\'s when the plugin defines it', () => {
    const ovPath = path.join(dir, 'rpk-overrides.json')
    const tree = (checkFlags, aiFlags) => ({
      name: 'rpk',
      commands: [
        { name: 'check', flags: checkFlags },
        { name: 'ai', flags: aiFlags, commands: [{ name: 'agent' }] }
      ]
    })
    const diff = generateRpkDiff(
      tree([{ name: 'old', type: 'bool' }], [{ name: 'format', type: 'string', plugin_global: true }]),
      tree(
        [{ name: 'old', type: 'bool' }, { name: 'version', type: 'bool' }, { name: 'newflag', type: 'bool', from_plugin: true }],
        [{ name: 'format', type: 'string', plugin_global: true }, { name: 'token', type: 'string', plugin_global: true }]
      ),
      { oldVersion: 'v26.3.1', newVersion: 'v26.3.2' }
    )
    const versions = { check: '0.9.0', ai: '0.4.0' }

    fs.writeFileSync(ovPath, JSON.stringify({ commands: {} }))
    updateOverridesWithIntroducedVersions(diff, ovPath, 'v26.3.2', versions, { attributablePlugins: ['check', 'ai'] })
    let { commands } = JSON.parse(fs.readFileSync(ovPath, 'utf8'))
    expect(commands['rpk check'].flags.newflag.introducedInVersion).toBe('0.9.0')
    expect(commands['rpk check'].flags.version.introducedInVersion).toBe('v26.3.2')
    expect(commands['rpk ai'].flags.token.introducedInVersion).toBe('0.4.0')

    // Not attributable: the plugin's flags are skipped, rpk's own is stamped
    fs.writeFileSync(ovPath, JSON.stringify({ commands: {} }))
    updateOverridesWithIntroducedVersions(diff, ovPath, 'v26.3.2', versions, { attributablePlugins: [] })
    commands = JSON.parse(fs.readFileSync(ovPath, 'utf8')).commands
    expect(commands['rpk check'].flags).toEqual({ version: { introducedInVersion: 'v26.3.2' } })
    expect(commands['rpk ai']).toBeUndefined()
  })

  test('isRpkOwnedPluginPath', () => {
    expect(isRpkOwnedPluginPath('rpk k8s')).toBe(true)
    expect(isRpkOwnedPluginPath('rpk k8s install')).toBe(true)
    expect(isRpkOwnedPluginPath('rpk k8s multicluster')).toBe(false)
    expect(isRpkOwnedPluginPath('rpk ai agent install')).toBe(false)
    expect(isRpkOwnedPluginPath('rpk topic create')).toBe(false)
  })
})

describe('Redpanda Connect int flags', () => {
  // `rpk connect blobl --help`, Redpanda Connect 4.106.0
  const BLOBL_HELP = [
    'OPTIONS:',
    '   --threads value, -t value                                  the number of processing threads to use, when >1 ordering is no longer guaranteed. (default: 1)',
    '   --raw, -r                                                  consume raw strings. (default: false)',
    '   --pretty, -p                                               pretty-print output. (default: false)',
    '   --file value, -f value                                     execute a mapping from a file.',
    '   --input value, -i value                                    read input from a file instead of stdin.',
    '   --max-token-length value                                   Set the buffer size for document lines. (default: 65536)',
    '   --env-file value, -e value [ --env-file value, -e value ]  import environment variables from a dotenv file',
    '   --help, -h                                                 show help',
    ''
  ].join('\n')

  test('types IntFlags as int from their default', () => {
    const byName = Object.fromEntries(parseUrfaveFlags(BLOBL_HELP).map(f => [f.name, f]))
    expect(byName.threads).toMatchObject({ type: 'int', shorthand: 't', default: '1' })
    expect(byName['max-token-length']).toMatchObject({ type: 'int', default: '65536' })
    expect(byName.file.type).toBe('string')
    expect(byName.raw.type).toBe('bool')
    expect(byName['env-file'].type).toBe('strings')
  })

  test('a string flag keeps its type: urfave quotes string defaults', () => {
    // `rpk connect list --help`
    const flags = parseUrfaveFlags([
      'OPTIONS:',
      '   --format value  Print the component list in a specific format. Options are text, json, jsonschema, or cue. (default: "text")',
      ''
    ].join('\n'))
    expect(flags[0]).toMatchObject({ name: 'format', type: 'string', default: '"text"' })
  })
})

describe('plugin Global Flags', () => {
  // `rpk ai agent list --help`, rpai 0.2.90 (HOME replaced with ~)
  const AGENT_LIST_HELP = [
    'List agents',
    '',
    'Usage:',
    '  rpai agent list [flags]',
    '',
    'Flags:',
    '      --filter string   AIP-160 filter expression, e.g. name:"web" or display_name="prod"',
    '  -h, --help            help for list',
    '',
    'Global Flags:',
    '  -o, --format string              output format: table|wide|json|yaml|markdown (env: RPAI_FORMAT) (default "table")',
    '      --no-color                   disable colored output (env: NO_COLOR)',
    '  -c, --rpai-config string         path to rpai config (env: RPAI_CONFIG) (default "~/.rpai/config")',
    "  -s, --rpai-endpoint string       override the selected environment's AI Gateway URL for this invocation",
    '      --rpai-environment env use   select a manual environment for this invocation (switch cloud environments with env use)',
    '  -v, --rpai-verbose               verbose debug logging to stderr (env: RPAI_VERBOSE)',
    '      --token string               static bearer token override (ambient RPAI_TOKEN is ignored under rpk ai)',
    ''
  ].join('\n')

  test('parseCobraFlags reads the Global Flags section on request', () => {
    expect(parseCobraFlags(AGENT_LIST_HELP).map(f => f.name)).toEqual(['filter'])
    const globals = parseCobraFlags(AGENT_LIST_HELP, { section: 'Global Flags' })
    expect(globals.map(f => f.name)).toEqual(['format', 'no-color', 'rpai-config', 'rpai-endpoint', 'rpai-environment', 'rpai-verbose', 'token'])
    expect(globals[0]).toMatchObject({ shorthand: 'o', type: 'string', default: '"table"' })
  })

  test('a multi-word value name does not merge the line into the flag before it', () => {
    const globals = parseCobraFlags(AGENT_LIST_HELP, { section: 'Global Flags' })
    const endpoint = globals.find(f => f.name === 'rpai-endpoint')
    expect(endpoint.description).toBe("override the selected environment's AI Gateway URL for this invocation")
    expect(globals.find(f => f.name === 'rpai-environment')).toMatchObject({ type: 'env use' })
  })

  test('enrichPluginTreeWithFlags puts the plugin persistent flags on the plugin root', () => {
    const node = {
      name: 'ai',
      commands: [
        { name: 'agent', commands: [{ name: 'list' }] },
        { name: 'install', flags: [{ name: 'force', type: 'bool' }] },
        { name: 'uninstall' }
      ]
    }
    // rpk's own help for the shim lists rpk's globals, which must not count
    const SHIM_HELP = 'Usage:\n  rpk ai uninstall [flags]\n\nFlags:\n  -h, --help   help for uninstall\n\nGlobal Flags:\n      --config string   Redpanda or rpk config file\n  -v, --verbose         Enable verbose logging\n'
    const help = {
      ai: 'Usage:\n  rpk ai [flags]\n\nFlags:\n  -h, --help   help for ai\n',
      'ai agent': AGENT_LIST_HELP.replace('--filter string   AIP-160 filter expression, e.g. name:"web" or display_name="prod"\n', ''),
      'ai agent list': AGENT_LIST_HELP,
      'ai uninstall': SHIM_HELP
    }
    enrichPluginTreeWithFlags(node, (argPath) => help[argPath.join(' ')] || null)
    expect(node.flags.map(f => f.name)).toEqual(['format', 'no-color', 'rpai-config', 'rpai-endpoint', 'rpai-environment', 'rpai-verbose', 'token'])
    expect(node.flags.every(f => f.plugin_global === true)).toBe(true)
    expect(node.commands[0].commands[0].flags.map(f => f.name)).toEqual(['filter'])
  })
})

describe('plugin flags that rpk takes for itself', () => {
  test('long name and shorthand collisions on plugin commands', () => {
    // rpk connect lint and rpk connect test flags from the v26.3.1 raw_tree
    expect(rpkInterceptNote('rpk connect lint', { name: 'verbose', type: 'bool' }, GLOBAL_FLAGS))
      .toBe('rpk reads `--verbose` as its own global flag and does not pass it to the plugin.')
    expect(rpkInterceptNote('rpk connect test', { name: 'verbose', shorthand: 'v', type: 'bool' }, GLOBAL_FLAGS))
      .toBe('rpk reads `-v` and `--verbose` as its own global flags and does not pass them to the plugin.')
    expect(rpkInterceptNote('rpk ai', { name: 'rpai-verbose', shorthand: 'v', type: 'bool' }, GLOBAL_FLAGS))
      .toBe('rpk reads `-v` as its own global flag and does not pass it to the plugin. Use `--rpai-verbose` instead.')
  })

  test('no note for flags that reach the plugin, rpk shim commands, or rpk commands', () => {
    expect(rpkInterceptNote('rpk k8s multicluster bundle', { name: 'output', shorthand: 'o' }, GLOBAL_FLAGS)).toBeNull()
    expect(rpkInterceptNote('rpk k8s install', { name: 'verbose', shorthand: 'v' }, GLOBAL_FLAGS)).toBeNull()
    expect(rpkInterceptNote('rpk topic consume', { name: 'verbose', shorthand: 'v' }, GLOBAL_FLAGS)).toBeNull()
  })
})
