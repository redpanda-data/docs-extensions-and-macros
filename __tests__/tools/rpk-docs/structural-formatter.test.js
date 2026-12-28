'use strict'

// Regressions for the structural formatter: sentence punctuation, lists,
// command blocks, and sample output. Every input is help text from
// docs-data/rpk-v26.3.1.json (raw_tree) in the docs repo.

const {
  formatDescription,
  ensurePeriod,
  capToTwoSentences,
  parseDescriptionSections,
  derivePluginBinaryName,
  rewritePluginBinaryNames
} = require('../../../tools/rpk-docs/generate-rpk-docs.js')
const helpers = require('../../../tools/rpk-docs/helpers')

const render = text => ensurePeriod(formatDescription(text, null))

describe('ensurePeriod', () => {
  // rpk topic storage mode-migration migrate-tiered
  const migrateTiered = [
    "The '--update-default' flag makes new tiered topics use 'tiered_v2', and",
    "updates the default to 'tiered_v2' if it was previously 'tiered_v1':",
    "  * It sets 'default_redpanda_storage_mode_tiered_impl' to 'tiered_v2'.",
    "  * If 'default_redpanda_storage_mode' is 'unset' and",
    "    'cloud_storage_enable_remote_write' is enabled, it also sets",
    "    'default_redpanda_storage_mode' to 'tiered'.",
    'The command waits for every broker to apply the new defaults before it',
    'migrates any topic, and fails if one does not within 30 seconds. Use',
    "'--update-default=false' to keep the cluster defaults."
  ].join('\n')

  test('adds no period inside a wrapped sentence of a paragraph that holds a list', () => {
    const out = ensurePeriod(migrateTiered)
    expect(out).not.toMatch(/(and|sets|before it|Use)\.\n/)
    expect(out).toBe(migrateTiered)
  })

  test('still closes a paragraph that ends in prose after its list', () => {
    expect(ensurePeriod('Migration requires:\n  * one.\n  * two.\nThe command checks all three')).toBe('Migration requires:\n  * one.\n  * two.\nThe command checks all three.')
  })

  // rpk cluster logdirs describe
  test('adds no period before a block when the sentence resumes after it', () => {
    const raw = 'The directory returned is the root directory for partitions. Within Redpanda,\nthe partition data lives underneath the the returned root directory in\n\n    kafka/{topic}/{partition}_{revision}/\n\nwhere revision is a Redpanda internal concept.'
    const out = render(raw)
    expect(out).toContain('the returned root directory in\n\n[,text]')
    expect(out).toContain('where revision is a Redpanda internal concept.')
  })

  test('keeps blank lines and indentation inside a ---- block', () => {
    const out = ensurePeriod('Use this policy:\n\n[,text]\n----\npermit(\n  principal,\n\n  action\n\n);\n----\n\nDone')
    expect(out).toBe('Use this policy:\n\n[,text]\n----\npermit(\n  principal,\n\n  action\n\n);\n----\n\nDone.')
  })

  // rpk generate grafana-dashboard (override content)
  test('keeps a directive that directly follows a block next to it, with no period', () => {
    expect(ensurePeriod('with:\n\n[,bash]\n----\nrpk x\n----\nendif::[]')).toBe('with:\n\n[,bash]\n----\nrpk x\n----\nendif::[]')
  })
})

describe('example captions (helpers.ensurePeriod)', () => {
  // rpk-overrides.json: rpk group seek, rpk cluster partitions transfer-leadership
  test('ends a lead-in caption with a colon', () => {
    expect(helpers.ensurePeriod('or')).toBe('or:')
    expect(helpers.ensurePeriod('To transfer partition leadership for a partition `0` to a broker ID `2`, run')).toMatch(/run:$/)
  })

  test('ends a complete caption with a period', () => {
    expect(helpers.ensurePeriod('Seek group G to June 1st, 2021')).toBe('Seek group G to June 1st, 2021.')
    expect(helpers.ensurePeriod('Lint a file:')).toBe('Lint a file:')
  })
})

describe('lists', () => {
  // rpk security acl list
  test('separates an indented * list from its lead-in line', () => {
    const raw = 'The --resource-pattern-type, defaulting to "any", configures how to filter\nresource names:\n  * "any" returns exact name matches of either prefixed or literal pattern type\n  * "literal" returns exact name matches\n\nThe list command lists ACLs.'
    const out = render(raw)
    expect(out).toContain('resource names:\n\n* ')
    expect(out).toMatch(/\n\* .*literal.* returns exact name matches\n\nThe list command/)
  })

  // rpk topic storage mode-migration migrate-tiered
  test('ends a list before unindented text that follows its last item', () => {
    const raw = "Migration requires:\n  * 'cloud_storage_enabled' set to true.\n  * The 'topic_storage_mode_migration' cluster feature active.\nThe command checks all three before it changes anything."
    expect(render(raw)).toMatch(/feature active\.\n\nThe command checks/)
  })

  test('keeps a wrapped continuation line with its item', () => {
    const raw = "A topic is selected when all of these are true:\n  * 'redpanda.storage.mode.impl' is 'tiered_v1', or it is 'unset' and\n    'redpanda.remote.write' is enabled.\n  * It is not a read replica."
    expect(render(raw)).toMatch(/\n\* .* and\n    .*redpanda\.remote\.write.* is enabled\.\n\* It is not a read replica\./)
  })

  // rpk cluster self-test status
  test('nests an item indented under a column-0 item', () => {
    const raw = 'Possible results are:\n\n* One or more jobs still running\n  * Returns the IDs of Redpanda brokers (nodes) still running self-tests.\n\n* No jobs running:\n  * Returns the cached results for all brokers of the last completed test.'
    const out = render(raw)
    expect(out).toContain('* One or more jobs still running\n** Returns the IDs')
    expect(out).toContain('* No jobs running:\n** Returns the cached results')
  })

  // rpk container start (docs-data/rpk-overrides.json description)
  test('keeps a flat list flat when only its first item lost its indent', () => {
    const out = render('Ports:\n\n* `--kafka-ports`\n  * `--admin-ports`\n  * `--rpc-ports`')
    expect(out).toBe('Ports:\n\n* `--kafka-ports`\n* `--admin-ports`\n* `--rpc-ports`')
  })

  // rpk cluster self-test start
  test('keeps ** and *** nested items a list, not a [,text] block', () => {
    const raw = 'Available tests to run:\n\n* Disk tests:\n  ** Throughput test: 512 KB messages, sequential read/write\n     *** Uses a larger request message sizes and deeper I/O queue depth.\n  ** 16 KB test\n* Network tests:\n  ** Throughput test: 8192-bit messages'
    const out = render(raw)
    expect(out).not.toContain('[,text]')
    expect(out).toContain('* Disk tests:\n** Throughput test: 512 KB messages, sequential read/write\n*** Uses a larger')
    expect(out).toContain('** 16 KB test\n* Network tests:\n** Throughput test')
  })

  // rpk cluster storage unmount
  test('converts an unindented numbered list after a lead-in line', () => {
    const raw = 'This command performs an operation that:\n1. Rejects all writes to the topic\n2. Flushes data to Tiered Storage\n3. Removes the topic from the cluster\n\nKey Points:'
    expect(render(raw)).toContain('operation that:\n\n. Rejects all writes to the topic\n. Flushes data to Tiered Storage\n. Removes the topic from the cluster.')
  })

  test('leaves a wrapped line that starts with a number alone', () => {
    expect(render('The default is\n2. Set it higher\n3. if needed')).not.toContain('\n. ')
  })
})

describe('colon-introduced indented blocks', () => {
  // rpk redpanda start
  test('dedents indented paragraphs of prose instead of making a [,text] block', () => {
    const raw = 'The seed and address variables below also override a --set value for the same\nfield:\n\n  REDPANDA_SEEDS: comma-separated seed servers (--seeds).\n\n  Listener addresses (--kafka-addr, --pandaproxy-addr,\n  --schema-registry-addr, --rpc-addr): REDPANDA_KAFKA_ADDRESS,\n  REDPANDA_PANDAPROXY_ADDRESS, REDPANDA_SCHEMA_REGISTRY_ADDRESS and\n  REDPANDA_RPC_ADDRESS.\n\nRedpanda itself reads REDPANDA_PROTECTED_MODE.'
    const out = render(raw)
    expect(out).not.toContain('[,text]')
    expect(out).toContain('\n\nREDPANDA_SEEDS: comma-separated seed servers (`--seeds`).\n\nListener addresses (`--kafka-addr`')
  })

  // rpk generate shell-completion
  test('tags an indented shell command as bash', () => {
    const raw = 'you likely need to add the following line to your ~/.bashrc:\n\n  source /usr/share/bash-completion/bash_completion\n\nTo ensure autocompletion of rpk exists in all shell sessions, add the following\nto your ~/.bashrc:\n\n  command -v rpk >/dev/null && . <(rpk generate shell-completion bash)\n'
    const out = render(raw)
    expect(out).not.toContain('[,text]')
    expect(out).toContain('[,bash]\n----\nsource /usr/share/bash-completion/bash_completion\n----')
    expect(out).toContain('[,bash]\n----\ncommand -v rpk >/dev/null && . <(rpk generate shell-completion bash)\n----')
  })

  // rpk cluster license info: aligned fields stay a table
  test('leaves aligned field rows to the table converter', () => {
    const raw = 'Retrieve license information:\n\n    Organization:    Organization the license was generated for.\n    Type:            Type of license: free, enterprise, etc.\n    Expires:         Expiration date of the license.\n'
    expect(render(raw)).toContain('|Organization |Organization the license was generated for.')
  })
})

describe('plugin binary names', () => {
  // rpk connect create, and three commands' examples, from raw_tree
  const connect = {
    name: 'connect',
    description: 'A stream processor for mundane tasks',
    commands: [
      {
        name: 'create',
        description: 'Prints a new Redpanda Connect config to stdout containing specified components\naccording to an expression. The expression must take the form of three\ncomma-separated lists of inputs, processors and outputs, divided by\nforward slashes:\n\n  redpanda-connect create stdin/bloblang,awk/nats\n  redpanda-connect create file,http_server/protobuf/http_client\n\nIf the expression is omitted a default config is created.'
      },
      { name: 'run', description: 'Run a config.', examples: '  redpanda-connect run ./config.yaml' },
      { name: 'lint', description: 'Lint a config. Reads redpanda-connect.yaml by default.', examples: '  redpanda-connect lint ./config.yaml' }
    ]
  }

  test('derives the binary name from the plugin help text', () => {
    expect(derivePluginBinaryName(connect)).toBe('redpanda-connect')
    expect(derivePluginBinaryName({ name: 'check', commands: [{ name: 'run', description: 'Run checks.' }] })).toBeNull()
  })

  test('rewrites it to the rpk command, so its block is tagged bash', () => {
    const tree = rewritePluginBinaryNames({ name: 'rpk', commands: [connect] })
    const create = tree.commands[0].commands[0]
    const out = formatDescription(create.description, null)
    expect(out).toContain('[,bash]\n----\nrpk connect create stdin/bloblang,awk/nats\nrpk connect create file,http_server/protobuf/http_client\n----')
    expect(out).not.toContain('redpanda-connect')
    // A file name stays
    expect(tree.commands[0].commands[2].description).toContain('redpanda-connect.yaml')
    // The input is not modified
    expect(connect.commands[0].description).toContain('redpanda-connect create')
  })

  test('leaves non-plugin commands alone', () => {
    const tree = { name: 'rpk', commands: [{ name: 'topic', description: 'x', commands: [{ name: 'a', description: '  redpanda-connect a\n  redpanda-connect a\n  redpanda-connect a' }] }] }
    expect(rewritePluginBinaryNames(tree).commands[0]).toBe(tree.commands[0])
  })
})

describe('short descriptions', () => {
  const summary = text => ensurePeriod(capToTwoSentences(formatDescription(text, null, { skipTableConversion: true, skipListConversion: true })))

  // rpk redpanda tune
  test('drops a column-0 list after a lead-in', () => {
    expect(summary('Sets the OS parameters to tune system performance.\n\nAvailable tuners:\n\n  - all\n  - aio_events')).toBe('Sets the OS parameters to tune system performance.')
  })

  // rpk cluster storage unmount
  test('drops an unindented numbered list and its lead-in', () => {
    expect(summary('Unmount a topic from the Redpanda cluster and secure it in Tiered\nStorage.\n\nThis command performs an operation that:\n1. Rejects all writes to the topic\n2. Flushes data to Tiered Storage')).toBe('Unmount a topic from the Redpanda cluster and secure it in Tiered Storage.')
  })

  // rpk cluster license info
  test('ends a lone lead-in as a sentence', () => {
    expect(summary('Retrieve license information:\n\n    Organization:    Organization the license was generated for.\n    Type:            Type of license: free, enterprise, etc.')).toBe('Retrieve license information.')
  })
})

describe('indented command runs', () => {
  // rpk transform logs, FILTERING section
  test('renders flag-and-explanation rows as a table, with no invented backslash', () => {
    const out = formatDescription('For example,\n\n    --since=-1h   reads logs within the last hour\n    --until=-30m  reads logs prior to 30 minutes ago\n\nThe following command reads logs between noon and 1pm on March 12th:', null)
    expect(out).not.toContain('\\')
    expect(out).not.toContain('[,bash]')
    expect(out).toContain('|--since=-1h |reads logs within the last hour')
  })

  // rpk ai secret update
  test('keeps a flag list with a slash in its first column a table', () => {
    const out = formatDescription('Update a secret. Only what you pass changes:\n\n  --value / --value-file   replace the value (omit to keep the stored one)\n  --tag KEY=VALUE          add or overwrite a tag\n  --remove-tag KEY         drop a tag\n', null)
    expect(out).not.toContain('[,bash]')
    expect(out).toContain('|--tag KEY=VALUE |add or overwrite a tag')
  })

  // rpk security acl
  test('keeps separate flag sets on separate lines', () => {
    const out = formatDescription('invoke it three times with the following:\n\n    --operation write,read,describe --topic [topics]\n    --operation describe,read --group [group.id]\n', null)
    expect(out).toContain('[,bash]\n----\n--operation write,read,describe --topic [topics]\n--operation describe,read --group [group.id]\n----')
  })

  // rpk topic consume, unpack modifiers
  test('reads a $ row as a table key, not a prompt', () => {
    const out = formatDescription('Modifiers:\n\n    c    any character\n    s    consume the rest of the input as a string\n    $    match the end of the line (append error string if anything remains)\n', null)
    expect(out).not.toContain('[,bash]')
    expect(out).toContain('|$ |match the end of the line (append error string if anything remains)')
  })

  test('still joins a command and its indented flag line', () => {
    expect(formatDescription('Run:\n\n    rpk topic produce foo\n        --brokers a,b\n', null)).toContain('rpk topic produce foo \\\n--brokers a,b')
  })
})

describe('sample output', () => {
  // rpk cluster brokers decommission-status
  const decommission = [
    'If a partition cannot be moved for some reason, the command reports the',
    "problematic partition in the 'REALLOCATION FAILURE DETAILS' or 'ALLOCATION FAILURES'",
    'section and decommission fails.',
    '',
    'REALLOCATION FAILURE DETAILS',
    '============================',
    'PARTITION    REASON',
    'kafka/foo/1  Missing partition size information, all replicas may be offline',
    'kafka/foo/7  Missing partition size information, all replicas may be offline'
  ].join('\n')

  test('does not split an underlined output title into a section', () => {
    const { mainDescription, sections } = parseDescriptionSections(decommission)
    expect(sections).toEqual({})
    expect(mainDescription).toContain('REALLOCATION FAILURE DETAILS\n====')
  })

  test('keeps the titled output as one no-copy block', () => {
    const out = render(parseDescriptionSections(decommission).mainDescription)
    expect(out).toContain('[.no-copy]\n----\nREALLOCATION FAILURE DETAILS\n============================\nPARTITION    REASON\nkafka/foo/1  Missing')
  })

  test('puts a title underlined with exactly four dashes in a literal block', () => {
    const out = render('Shows logs.\n\nJOBS\n----\nNAME    VALUE   STATE\nfoo     1       ok\n\nMore text here.')
    expect(out).toBe('Shows logs.\n\n[.no-copy]\n....\nJOBS\n----\nNAME    VALUE   STATE\nfoo     1       ok\n....\n\nMore text here.')
  })

  test('still splits an underlined section title', () => {
    const { sections } = parseDescriptionSections('Intro.\n\nFIELDS\n======\nSome prose here.')
    expect(Object.keys(sections)).toEqual(['FIELDS'])
  })

  // rpk cluster maintenance status: the second row is one space off
  test('keeps misaligned columns with an all-caps header row as a literal block', () => {
    const out = render('The output can be used to monitor the progress of node draining.\n\n   NODE-ID  ENABLED  FINISHED  ERRORS  PARTITIONS  ELIGIBLE  TRANSFERRING  FAILED\n   1        false     false     false   0           0         0             0\n\nField descriptions:')
    expect(out).not.toContain('|Value |Description')
    expect(out).toContain('....\nNODE-ID  ENABLED  FINISHED  ERRORS  PARTITIONS  ELIGIBLE  TRANSFERRING  FAILED\n1        false     false')
  })

  // rpk group offset-delete
  test('keeps an unindented sample file after Example: as a block', () => {
    const out = render('The file must contain lines of topic/partitions\nseparated by a tab or space. Example:\n\ntopic_a 0\ntopic_a 1\ntopic_b 0')
    expect(out).toContain('Example:\n\n[,text]\n----\ntopic_a 0\ntopic_a 1\ntopic_b 0\n----')
  })
})

describe('Value/Description tables', () => {
  // rpk topic analyze, TIME RANGE section
  test('does not nest code spans in the monospace value column', () => {
    const out = formatDescription('For example:\n\n    -t 2022-02-14:1h   consume 1h of time on Valentine\'s Day 2022\n    -t -48h:-24h       consume from 2 days ago to 1 day ago\n    -t -1m:end         consume from 1m ago until now\n', null)
    expect(out).toContain('|-t 2022-02-14:1h |consume 1h of time')
    expect(out).toContain('|-t -1m:end |consume from 1m ago until now')
    expect(out).not.toMatch(/^\|[^|]*`/m)
  })
})

describe('enumerations', () => {
  // rpk topic storage describe
  test('sets every item of a comma list as code when one is a snake_case name', () => {
    expect(formatDescription('storage mode (one of disabled, write_only, read_only, full, read_replica)', null))
      .toBe('storage mode (one of `disabled`, `write_only`, `read_only`, `full`, `read_replica`)')
  })

  test('ends the enumeration at the item after "or" or "and"', () => {
    // rpk ai auditlog list --order-by, rpk ai 0.2.152
    expect(formatDescription('Sort by one field, such as outcome, resource_count or denied_resource_count, with an optional asc or desc suffix', null))
      .toBe('Sort by one field, such as `outcome`, `resource_count` or `denied_resource_count`, with an optional asc or desc suffix')
  })

  // rpk redpanda tune
  test('sets every item of a one-word bullet list as code', () => {
    const out = formatDescription('Available tuners:\n\n  - all.\n  - aio_events\n  - clocksource\n  - disk_irq\n  - fstrim', null)
    expect(out).toContain('* `all`.\n* `aio_events`\n* `clocksource`\n* `disk_irq`\n* `fstrim`')
  })

  test('leaves a list with no snake_case name alone', () => {
    expect(formatDescription('Supported values: red, green, or blue', null)).toBe('Supported values: red, green, or blue')
  })

  // rpk ai sandbox exec: "and" ends the line
  test('does not take a separator at a line end for an item', () => {
    expect(formatDescription('Requires Sandbox.create_process, Sandbox.stream_process_output, and\nSandbox.kill.', null)).not.toContain('`and`')
  })

  // rpk ai session update: "Display name" is a noun phrase
  test('leaves an item that a capitalized word modifies', () => {
    expect(formatDescription('Display name, description, tags, idle_timeout and at_rest_retention change', null)).toContain('Display name, description, tags, `idle_timeout`')
  })

  test('leaves a plain word that follows an article', () => {
    expect(formatDescription('This updates the topic, cleanup_policy, and retention_ms values together.', null))
      .toBe('This updates the topic, `cleanup_policy`, and `retention_ms` values together.')
    expect(formatDescription('Requires the cluster, schema_registry, and pandaproxy_client sections.', null))
      .toBe('Requires the cluster, `schema_registry`, and `pandaproxy_client` sections.')
  })
})
