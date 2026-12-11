'use strict'

// Override checks against the rpk tree. Every help string and override below
// is copied from docs-data/rpk-v26.3.1.json (raw_tree) and
// docs-data/rpk-overrides.json in redpanda-data/docs.

const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  validateFlagNames,
  validateOverrideContent,
  validateOverrides,
  extractEnumeratedValues
} = require('../../../tools/rpk-docs/validate-overrides')
const { generateRpkDocs } = require('../../../tools/rpk-docs/generate-rpk-docs')

const ADP_RULE = {
  description: 'Spell out the ADP abbreviation in rpk ai help text',
  pattern: '\\bADP\\b',
  replacement: 'Agentic Data Plane',
  flags: 'g'
}

const PRODUCE_MISC = 'Producing requires a topic to produce to. The topic can be specified either\n' +
  'directly on as an argument, or in the input text through %t. A parsed topic\n' +
  'takes precedence over the default passed in topic. If no topic is specified\n' +
  'directly and no topic is parsed, this command will quit with an error.\n\n' +
  'The input format can parse partitions to produce directly to with %p. Doing so\n' +
  'requires specifying a non-negative --partition flag. Any parsed partition\n' +
  'takes precedence over the --partition flag; specifying the flag is the main\n' +
  'requirement for being able to directly control which partition to produce to.\n\n' +
  'You can also specify an output format to write when a record is produced\n' +
  'successfully. The output format follows the same formatting rules as the topic\n' +
  "consume command. See that command's help text for a detailed description.\n"

const DEBUG_BUNDLE_DESCRIPTION = "'rpk debug bundle' collects environment data that can help debug and diagnose\n" +
  'issues with a redpanda cluster, a broker, or the machine it\'s running on. It\n' +
  'then bundles the collected data into a ZIP file, called a diagnostics bundle.\n\n' +
  'If you have an upload URL from the Redpanda support team, provide it in the\n' +
  '--upload-url flag to upload your diagnostics bundle to Redpanda.\n\n' +
  'DRY RUN\n\n' +
  'Pass --dry-run to probe every access the bundle would actually need — file\n' +
  'reads, commands, Kubernetes RBAC, admin-API and Kafka auth, NTP, and DNS —\n' +
  'without collecting or creating a bundle. Safe to run on production brokers;\n' +
  'useful for catching permission/network issues before a real debug bundle is\n' +
  'requested by support.\n\n' +
  'The global --format flag (text|json|yaml|wide) controls the dry-run output.\n'

function tree () {
  return {
    name: 'rpk',
    description: 'rpk is the Redpanda CLI & toolbox',
    global_flags: [
      { name: 'verbose', shorthand: 'v', type: 'bool', description: 'Enable verbose logging' }
    ],
    commands: [
      {
        name: 'topic',
        description: 'Create, delete, produce to and consume from Redpanda topics',
        commands: [
          {
            name: 'create',
            description: 'Create topics',
            flags: [
              { name: 'dry', shorthand: 'd', type: 'bool', description: 'Dry run: validate the topic creation request; do not create topics' },
              { name: 'if-not-exists', type: 'bool', description: 'Only create the topics if they do not already exist' },
              { name: 'partitions', shorthand: 'p', type: 'int32', description: 'Number of partitions to create per topic; -1 defaults to the cluster\'s default_topic_partitions' },
              { name: 'replicas', shorthand: 'r', type: 'int16', description: "Replication factor (must be odd); -1 defaults to the cluster's default_topic_replications" },
              { name: 'topic-config', shorthand: 'c', type: 'stringArray', description: 'key=value; Config parameters (repeatable; e.g. -c cleanup.policy=compact)' }
            ]
          },
          {
            name: 'consume',
            description: 'Consume records from topics',
            flags: [
              { name: 'fetch-max-bytes', type: 'int32', description: 'Maximum number of bytes per fetch request per broker', default: 1048576 },
              { name: 'balancer', shorthand: 'b', type: 'string', description: 'Group balancer to use if group consuming (range, roundrobin, sticky, cooperative-sticky)', default: 'cooperative-sticky' }
            ]
          },
          {
            name: 'produce',
            description: 'Produce records to a topic\n\nMISC\n\n' + PRODUCE_MISC,
            flags: []
          }
        ]
      },
      {
        name: 'cluster',
        description: 'Interact with a Redpanda cluster',
        commands: [{
          name: 'self-test',
          description: 'Start, stop and query runs of Redpanda self-test through the Admin API listener',
          commands: [{
            name: 'status',
            description: 'Returns the status of the current running tests or the cached results of the last completed run',
            flags: [{ name: 'format', type: 'string', description: 'Output format (json,yaml,text,wide,help)', default: 'text' }]
          }]
        }]
      },
      {
        name: 'debug',
        description: 'Debug the local Redpanda process',
        commands: [{ name: 'bundle', description: DEBUG_BUNDLE_DESCRIPTION, flags: [] }]
      },
      {
        name: 'ai',
        description: 'Manage the Agentic Data Plane',
        commands: [{
          name: 'env',
          description: 'Manage environments',
          commands: [{ name: 'use', description: 'Switch to a manual environment, or select an ADP environment by name or id', flags: [] }]
        }]
      }
    ]
  }
}

const messages = (result) => result.errors.map(e => e.message)

describe('validateFlagNames', () => {
  test('a flag override the command does not have is an error', () => {
    // rpk uses --replicas, not --replication-factor
    const result = validateFlagNames({
      commands: { 'rpk topic create': { flags: { 'replication-factor': { description: 'Replication factor for the topic.' }, replicas: { description: 'Replication factor.' } } } }
    }, tree())
    expect(messages(result)).toEqual([expect.stringContaining('"rpk topic create" has no --replication-factor flag')])
    expect(result.errors[0].context).toBe('commands["rpk topic create"].flags["replication-factor"]')
  })

  test('an unknown excludeFlags entry is an error', () => {
    const result = validateFlagNames({ commands: { 'rpk topic create': { excludeFlags: ['dry', 'summary'] } } }, tree())
    expect(messages(result)).toEqual([expect.stringContaining('no --summary flag')])
  })

  test('a flag override on the root names a global flag, which overrides never reach', () => {
    const result = validateFlagNames({ commands: { rpk: { flags: { verbose: { description: 'Enable verbose logging to see detailed information about rpk operations.' } } } } }, tree())
    expect(messages(result)).toEqual([expect.stringContaining('--verbose is a global flag')])
  })

  test('unknown command paths are left to validateCommandPaths', () => {
    expect(validateFlagNames({ commands: { 'rpk gone': { flags: { x: {} } } } }, tree()).errors).toHaveLength(0)
  })
})

describe('validateOverrideContent', () => {
  test('a flag override that renders exactly like the help is redundant', () => {
    const result = validateOverrideContent({
      commands: { 'rpk topic consume': { flags: { 'fetch-max-bytes': { description: 'Maximum number of bytes per fetch request per broker.' } } } }
    }, tree())
    expect(messages(result)).toEqual([expect.stringContaining('Redundant flag override: --fetch-max-bytes')])
  })

  test('the redundancy message names the upstream_ref to delete', () => {
    const result = validateOverrideContent({
      commands: { 'rpk topic consume': { flags: { 'fetch-max-bytes': { description: 'Maximum number of bytes per fetch request per broker.', upstream_ref: 'redpanda-data/redpanda#1' } } } }
    }, tree())
    expect(messages(result)[0]).toContain('and its upstream_ref')
  })

  test('a description override counts as redundant after textTransformations run', () => {
    const result = validateOverrideContent({
      textTransformations: { replacements: [ADP_RULE] },
      commands: { 'rpk ai env use': { description: 'Switch to a manual environment, or select an Agentic Data Plane environment by name or id.' } }
    }, tree())
    expect(messages(result)).toEqual([expect.stringContaining('Redundant description override')])
  })

  test('a flag override that drops enumerated values the help lists is an error', () => {
    const result = validateOverrideContent({
      commands: { 'rpk cluster self-test status': { flags: { format: { description: 'Output format (`text`, `json`).' } } } }
    }, tree())
    expect(messages(result)).toEqual([expect.stringContaining('leaves out values the rpk help lists: yaml, wide, help')])
  })

  test('hyphenated values count when the override lists them', () => {
    const result = validateOverrideContent({
      commands: { 'rpk topic consume': { flags: { balancer: { description: 'Group balancer to use when consuming with a consumer group (`range`, `roundrobin`, `sticky`, `cooperative-sticky`).' } } } }
    }, tree())
    expect(result.errors).toHaveLength(0)
  })

  test('a content section that repeats a source section still on the page is an error', () => {
    // The curated "miscellaneous" item does not name the MISC source section,
    // so both render.
    const item = {
      type: 'section',
      id: 'miscellaneous',
      title: 'Miscellaneous',
      position: 'after_usage',
      content: 'Producing requires a topic to produce to. The topic can be specified either directly as an argument, or in the input text through `%t`. A parsed topic takes precedence over the default passed in topic. If no topic is specified directly and no topic is parsed, this command will quit with an error.\n\nThe input format can parse partitions to produce directly to with `%p`. Doing so requires specifying a non-negative `--partition` flag. Any parsed partition takes precedence over the `--partition` flag; specifying the flag is the main requirement for being able to directly control which partition to produce to.'
    }
    const result = validateOverrideContent({ commands: { 'rpk topic produce': { content: [item] } } }, tree())
    expect(messages(result)).toEqual([expect.stringMatching(/Content item "miscellaneous" repeats help text that also renders on the page \(\d+%/)])

    // Naming the section it replaces clears it.
    const named = validateOverrideContent({ commands: { 'rpk topic produce': { content: [{ ...item, id: 'misc' }] } } }, tree())
    expect(named.errors).toHaveLength(0)
  })

  test('an exclude item that names no source section is an error', () => {
    const result = validateOverrideContent({
      commands: { 'rpk debug bundle': { content: [{ type: 'section', id: 'dry-run', exclude: true }, { type: 'section', id: 'sso', exclude: true }] } }
    }, tree())
    expect(messages(result)).toEqual([expect.stringContaining('excludes section "sso", but the rpk help has no such section')])
  })

  test('a _note that claims a description override the entry lacks is an error', () => {
    const result = validateOverrideContent({
      commands: {
        'rpk cluster self-test status': {
          _note: 'Description override replaces the raw help output, which otherwise renders as a broken table.'
        }
      }
    }, tree())
    expect(messages(result)).toEqual([expect.stringContaining('_note describes a description override')])
  })
})

describe('extractEnumeratedValues', () => {
  test.each([
    ['Output format (json,yaml,text,wide,help)', ['json', 'yaml', 'text', 'wide', 'help']],
    ['Group balancer to use if group consuming (range, roundrobin, sticky, cooperative-sticky)', ['range', 'roundrobin', 'sticky', 'cooperative-sticky']],
    ['output format: table|wide|json|yaml|markdown (env: RPAI_FORMAT)', ['table', 'wide', 'json', 'yaml', 'markdown']],
    ["Replication factor (must be odd); -1 defaults to the cluster's default_topic_replications", []]
  ])('%s', (text, values) => {
    expect(extractEnumeratedValues(text)).toEqual(values)
  })
})

describe('validateOverrides with a tree', () => {
  test('reports flag and content findings next to unknown command paths', () => {
    const result = validateOverrides({
      commands: {
        'rpk topic create': { flags: { 'replication-factor': { description: 'x' } } },
        'rpk topic consume': { flags: { 'fetch-max-bytes': { description: 'Maximum number of bytes per fetch request per broker.' } } }
      }
    }, tree())
    const found = messages(result)
    expect(found).toEqual(expect.arrayContaining([
      expect.stringContaining('no --replication-factor flag'),
      expect.stringContaining('Redundant flag override: --fetch-max-bytes')
    ]))
  })
})

describe('source sections under a description override', () => {
  let tmp
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-sections-')) })
  afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }) })

  async function render (overrides) {
    await generateRpkDocs({ tree: tree(), overrides, outputDir: tmp, rpkVersion: 'v26.3.1', pluginVersions: {} })
    return fs.readFileSync(path.join(tmp, 'rpk-debug', 'rpk-debug-bundle.adoc'), 'utf8')
  }

  const description = "The `rpk debug bundle` command collects environment data that can help debug and diagnose issues with a Redpanda cluster, a broker, or the machine it's running on. It then bundles the collected data into a ZIP file, called a diagnostics bundle."
  const note = { type: 'note', position: 'after_description', content: "In Kubernetes, you must run the `rpk debug bundle` command inside a container that's running a Redpanda broker." }

  test('a section rpk added after the override was written still renders', async () => {
    // v26.3.1 added DRY RUN. Before, any content item hid every source section.
    const page = await render({ commands: { 'rpk debug bundle': { description, content: [note] } } })
    expect(page).toMatch(/^=+ Dry run$/m)
    expect(page).toContain('without collecting or creating a bundle')
  })

  test('an exclude item drops the section', async () => {
    const page = await render({ commands: { 'rpk debug bundle': { description, content: [note, { type: 'section', id: 'DRY RUN', exclude: true }] } } })
    expect(page).not.toMatch(/Dry run/i)
  })

  test('a positioned item with the section id replaces it once', async () => {
    const replacement = { type: 'section', id: 'dry-run', title: 'Dry run', position: 'after_flags', content: 'Use `--dry-run` to check access before you collect a bundle.' }
    const page = await render({ commands: { 'rpk debug bundle': { description, content: [note, replacement] } } })
    expect(page.match(/^=+ Dry run$/gm)).toHaveLength(1)
    expect(page).toContain('Use `--dry-run` to check access')
    expect(page).not.toContain('without collecting or creating a bundle')
  })
})
