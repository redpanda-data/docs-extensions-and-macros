'use strict'

const path = require('path')
const {
  checkDescription,
  checkBlockLanguages,
  checkCellShape,
  checkFlagRows,
  checkTree,
  checkPage,
  findHelpTextTypos,
  reportLines
} = require('../../../tools/rpk-docs/check-output')
const g = require('../../../tools/rpk-docs/generate-rpk-docs')
const { formatDescription, ensurePeriod } = g

// Real help text from the corpus fixture (the newest rpk snapshot on docs
// main), so each regression case below is a shape rpk really prints.
const snapshot = require(path.join(__dirname, '../../docs-data/rpk-snapshot.json'))
const corpusCommands = g.flattenCommands(snapshot.raw_tree)
const help = (commandPath) => corpusCommands.find(c => c.path === commandPath).command
const section = (commandPath, name) => g.parseDescriptionSections(help(commandPath).description).sections[name]
const quiet = (fn) => {
  const warn = console.warn
  console.warn = () => {}
  try { return fn() } finally { console.warn = warn }
}

const invariants = (violations) => violations.map(v => v.invariant)

describe('checkDescription: the four DOC-2686 bugs', () => {
  // Each case is the real output for a real help string from the rpk ai
  // 0.2.100 tree in redpanda-data/docs#2319: broken is what main's generator
  // published, fixed is what it publishes after redpanda-data/docs-extensions-and-macros#447.

  test('--help text leaked into the previous flag', () => {
    const source = 'print the request that would be sent (with the computed update mask) and exit without calling the server'
    const broken = 'print the request that would be sent (with the computed update mask) and exit without calling the server help for create.'
    const fixed = 'print the request that would be sent (with the computed update mask) and exit without calling the server.'
    const found = checkDescription(source, broken)
    expect(invariants(found)).toEqual(['text-preserved'])
    expect(found[0].reason).toContain('help for create')
    expect(checkDescription(source, fixed)).toEqual([])
  })

  test('backticks around only part of a dotted flag', () => {
    const source = 'Turns this check on or off independently. (true when set; pass --local-config.grounding-policy.relevance.enabled=false to disable)'
    const broken = 'Turns this check on or off independently. (true when set; pass `--local-config`.grounding-policy.relevance.enabled=false to disable).'
    const fixed = 'Turns this check on or off independently. (true when set; pass `--local-config.grounding-policy.relevance.enabled=false` to disable).'
    const found = checkDescription(source, broken)
    expect(invariants(found)).toEqual(['whole-token-spans'])
    expect(found[0].reason).toContain('`--local-config` ends mid-token before ".g"')
    expect(checkDescription(source, fixed)).toEqual([])
  })

  test('JSON quotes turned into code spans', () => {
    const source = 'JSON object of string arguments, for example \'{"topic":"oncall"}\''
    const broken = "JSON object of string arguments, for example '{`topic`:`oncall`}'."
    const fixed = 'JSON object of string arguments, for example `+\'{"topic":"oncall"}\'+`.'
    const found = checkDescription(source, broken)
    // `oncall` is not even rendered: Asciidoctor prints its backticks.
    expect(found.map(v => v.reason)).toEqual([
      'unrendered code span: "\'{topic:`oncall`}\'."',
      'code span `topic` ends mid-token before ":`"'
    ])
    expect(checkDescription(source, fixed)).toEqual([])
  })

  test('placeholders leaked and text was lost', () => {
    const source = "trace link, which also supplies the start time. --start-time (the trace's\n" +
      "start, from 'trace list -o json') makes the read faster.\n" +
      '-o json and -o yaml print the GetTraceResponse.'
    const broken = "trace link, which also supplies the start time. `--start-time` (the trace's\n" +
      'start, from `trace list `-o` json`__INLINE_CODE_3__-o json__INLINE_CODE_4__-o yaml` print the GetTraceResponse.'
    const fixed = "trace link, which also supplies the start time. `--start-time` (the trace's\n" +
      'start, from `trace list -o json`) makes the read faster.\n' +
      '`-o json` and `-o yaml` print the GetTraceResponse.'
    const found = checkDescription(source, broken)
    expect(found[0]).toEqual({ invariant: 'text-preserved', reason: 'internal placeholder __INLINE_CODE_3__ in the output' })
    expect(checkDescription(source, fixed)).toEqual([])
  })
})

describe('checkDescription: ordinary output passes', () => {
  test.each([
    ['sentence period after a span', 'Lists topics. See rpk topic describe.', 'Lists topics. See `rpk topic describe`.'],
    ['span at sentence start', '--brokers sets the seed brokers', '`--brokers` sets the seed brokers.'],
    ['span in parentheses', 'Output format (defaults to --format text)', 'Output format (defaults to `--format text`).'],
    ['span before a comma', 'Use -X, then retry', 'Use `-X`, then retry.'],
    ['comma-separated spans', 'One of (json,yaml,text)', 'One of (`json`,`yaml`,`text`).'],
    ['flag alternatives', 'Use --wait/-w', 'Use `--wait`/`-w`.'],
    ['e.g. rewrite', 'A filter, e.g. foo', 'A filter, for example, foo.'],
    ['product capitalization', 'when redpanda starts', 'when Redpanda starts.'],
    ['typographic apostrophe', "the trace's start", "the trace's start."],
    ['possessive after a span', "next to rpk topic's output", "next to ``rpk topic``'s output."]
  ])('%s', (_, source, output) => {
    expect(checkDescription(source, output)).toEqual([])
  })

  test('override text is AsciiDoc, so its markup is rendered before comparing', () => {
    const source = 'See xref:reference:rpk/rpk-topic.adoc[rpk topic] for *all* options.'
    expect(checkDescription(source, source, { sourceIsAsciiDoc: true })).toEqual([])
  })

  test('raw help text is compared as written, so accidental markup is caught', () => {
    const source = 'list of *data* directories'
    const found = checkDescription(source, 'list of *data* directories.')
    expect(invariants(found)).toEqual(['text-preserved'])
  })

  test('override replacement rules count as intended rewrites', () => {
    const textTransformations = { replacements: [{ pattern: '\\brpai\\b', replacement: 'rpk ai', applyToCode: true }] }
    expect(checkDescription('Run rpai auth login', 'Run `rpk ai auth login`.', { textTransformations })).toEqual([])
  })
})

describe('generator output for valid help text (docs#2322 findings)', () => {
  const generate = (source, textTransformations) => ensurePeriod(formatDescription(source, textTransformations))

  test('a quoted flag with a value loses its quotes and becomes one span', () => {
    const source = 'Use\n\'--update-default=false\' to keep the cluster defaults.'
    const output = generate(source)
    expect(output).toContain('`--update-default=false` to keep')
    expect(checkDescription(source, output)).toEqual([])
  })

  test('a relative path under a dot folder is code, so a table cell keeps it', () => {
    const source = 'Its skills go in these folders:\n\n  Claude Code   .claude/skills\n  Codex         .agents/skills\n\nThe manifest is .redpanda/skills.yaml.'
    const output = generate(source)
    expect(output).toContain('`.claude/skills`')
    expect(output).toContain('`.redpanda/skills.yaml`.')
    expect(checkDescription(source, output)).toEqual([])
  })

  test('a path already in a span or under ~/ is not wrapped again', () => {
    const output = generate('Edit ~/.claude/skills or `.agents/skills`.')
    expect(output).toContain('`~/.claude/skills`')
    expect(output).not.toContain('``')
  })

  test('a dot-folder path after a quote, < or = is left alone', () => {
    const source = 'Write to ".claude/skills" or \'.agents/skills\' or <.foo/bar>, or set path=.rpk/z'
    const output = generate(source)
    expect(output).toContain(source)
    expect(checkDescription(source, output)).toEqual([])
  })

  test('replacement rules count as applied in an indented list item', () => {
    const textTransformations = { replacements: [{ pattern: '\\bADP\\b', replacement: 'Agentic Data Plane', flags: 'g' }] }
    const source = 'Both modes:\n\n  - managed: the helper prints\n    the stored ADP API key.\n  - passthrough: ADP is not used.'
    const output = generate(source, textTransformations)
    expect(output).toContain('Agentic Data Plane API key')
    expect(checkDescription(source, output, { textTransformations })).toEqual([])
  })

  test('replacement rules still skip a YAML list inside a code chunk', () => {
    const textTransformations = { replacements: [{ pattern: '\\bADP\\b', replacement: 'Agentic Data Plane', flags: 'g' }] }
    const source = 'The file looks like this:\n\n  skills:\n    - name: ADP'
    const output = generate(source, textTransformations)
    expect(output).toContain('- name: ADP')
    expect(checkDescription(source, output, { textTransformations })).toEqual([])
  })

  test.each([
    ['a blank line inside a literal block', 'Example:\n\n  skills:\n\n    - name: ADP'],
    ['a YAML block that starts with a bullet', 'Example:\n\n  - name: ADP\n  - name: ADP']
  ])('replacement rules still skip %s', (_, source) => {
    const textTransformations = { replacements: [{ pattern: '\\bADP\\b', replacement: 'Agentic Data Plane', flags: 'g' }] }
    const output = generate(source, textTransformations)
    expect(output).toContain('- name: ADP')
    expect(checkDescription(source, output, { textTransformations })).toEqual([])
  })
})

describe('checkDescription: list items are prose, sample output is code', () => {
  const source = 'Both modes:\n\n  - managed: the helper prints\n    the stored ADP API key.\n  - passthrough: ADP is not used.'

  test('an indented list item and its wrapped line fail in a code block', () => {
    const output = 'Both modes:\n\n[,bash]\n----\n- managed: the helper prints\n  the stored ADP API key.\n- passthrough: ADP is not used.\n----'
    expect(checkDescription(source, output).filter(v => v.invariant === 'code-preserved').map(v => v.reason)).toEqual([
      'list item moved into a code block: "- managed: the helper prints"',
      'list item moved into a code block: "the stored ADP API key."',
      'list item moved into a code block: "- passthrough: ADP is not used."'
    ])
  })

  test('a list item that skipped a replacement rule fails', () => {
    const textTransformations = { replacements: [{ pattern: '\\bADP\\b', replacement: 'Agentic Data Plane', flags: 'g' }] }
    const output = 'Both modes:\n\n* managed: the helper prints\n  the stored ADP API key.\n* passthrough: ADP is not used.'
    expect(invariants(checkDescription(source, output, { textTransformations }))).toEqual(['text-preserved'])
  })

  test('a YAML block that starts with a bullet is still code', () => {
    const yaml = 'Example:\n\n  - name: ADP\n  - name: ADP'
    expect(checkDescription(yaml, 'Example:\n\n[,yaml]\n----\n- name: ADP\n- name: ADP\n----')).toEqual([])
  })

  test('an underlined sample output title and its rows stay a block (rpk cluster brokers decommission-status)', () => {
    const description = g.parseDescriptionSections(help('rpk cluster brokers decommission-status').description).mainDescription
    expect(description).toContain('\n\nREALLOCATION FAILURE DETAILS\n====')
    const output = quiet(() => g.ensurePeriod(g.formatDescription(description)))
    expect(output).toContain('[.no-copy]\n----\nREALLOCATION FAILURE DETAILS')
    expect(checkDescription(description, output)).toEqual([])
  })

  test('an unindented sample after "Example:" stays a block (rpk group offset-delete)', () => {
    const description = g.parseDescriptionSections(help('rpk group offset-delete').description).mainDescription
    const output = quiet(() => g.ensurePeriod(g.formatDescription(description)))
    expect(output).toContain('[,text]\n----\ntopic_a 0\ntopic_a 1\ntopic_b 0\n----')
    expect(checkDescription(description, output)).toEqual([])
  })

  test('other unindented lines still fail in a code block', () => {
    const plain = 'The file holds two lines:\n\ntopic_a 0\ntopic_a 1'
    const output = 'The file holds two lines:\n\n[,text]\n----\ntopic_a 0\ntopic_a 1\n----'
    expect(checkDescription(plain, output).map(v => v.reason)).toEqual([
      'prose line moved into a code block: "topic_a 0"',
      'prose line moved into a code block: "topic_a 1"'
    ])
  })
})

describe('checkTree: help sections under a description override', () => {
  const tree = {
    name: 'rpk',
    commands: [{ name: 'demo', description: 'Demo.\n\nFORMAT\n\nUse one of these:\n\n    rpk demo --format json' }]
  }
  const formatScope = (overrides) => checkTree(tree, overrides).violations.filter(v => v.scope === 'section FORMAT')
  const description = { commands: { 'rpk demo': { description: 'Run the demo.' } } }
  // A rule that adds bold: raw help has no markup, so it is a violation
  // there. In override AsciiDoc the source would render bold too and pass.
  const textTransformations = { replacements: [{ pattern: 'Use one', replacement: 'Use *one*', flags: 'g' }] }

  test('a section the override leaves alone is checked as raw help', () => {
    expect(formatScope(description)).toEqual([])
    expect(invariants(formatScope({ ...description, textTransformations }))).toEqual(['text-preserved'])
  })

  test.each([
    ['an exclude item', { type: 'section', id: 'format', exclude: true }],
    ['a positioned item', { type: 'section', id: 'Format', position: 'after_description', title: 'Format' }],
    ['an item with content', { type: 'section', id: 'FORMAT', content: 'Text.' }]
  ])('a section replaced by %s is not checked', (_, item) => {
    const overrides = { commands: { 'rpk demo': { description: 'Run the demo.', content: [item] } }, textTransformations }
    expect(quiet(() => formatScope(overrides))).toEqual([])
  })
})

describe('checkDescription: other span breakage', () => {
  test('a span joined to the word before it', () => {
    expect(invariants(checkDescription('display_name="prod"', 'display_name=`prod`.'))).toEqual(['whole-token-spans'])
  })

  test('a span Asciidoctor cannot render prints its backticks', () => {
    const found = checkDescription('name:"web"', 'name:`web`.')
    expect(found).toEqual([{ invariant: 'whole-token-spans', reason: 'unrendered code span: "name:`web`."' }])
  })

  test("a constrained span before 's still fails, because it does not render", () => {
    const found = checkDescription("next to rpk topic's output", "next to `rpk topic`'s output.")
    expect(invariants(found)).toEqual(['whole-token-spans'])
  })

  test("a span followed by 's and more of the word still fails", () => {
    expect(invariants(checkDescription("rpk topic'sx output", "``rpk topic``'sx output."))).toEqual(['whole-token-spans'])
  })

  test('text added to the output', () => {
    expect(invariants(checkDescription('Run rpk topic list', 'Run `rpk topic list` now.'))).toEqual(['text-preserved'])
  })
})

describe('checkTree', () => {
  const tree = {
    name: 'rpk',
    commands: [{
      name: 'demo',
      description: 'Demo command for rpk topic.',
      flags: [
        { name: 'dirs', description: 'list of *data* directories' },
        { name: 'brokers', description: 'seed brokers' }
      ]
    }],
    global_flags: [{ name: 'verbose', description: 'Enable verbose logging' }]
  }

  test('checks every command and flag description, including global flags', () => {
    const result = checkTree(tree, null)
    // description, summary, two flags, one global flag
    expect(result.checked).toBe(5)
    expect(result.violations.map(v => `${v.command} ${v.flag}`)).toEqual(['rpk demo --dirs'])
  })

  test('uses the override description as the source when the overrides replace it', () => {
    const overrides = { commands: { 'rpk demo': { flags: { dirs: { description: 'Data directories, for example /var/lib/redpanda/data' } } } } }
    const result = checkTree(tree, overrides)
    expect(result.violations).toEqual([])
  })

  test('an exception suppresses its violation and is listed with its reason', () => {
    const overrides = {
      outputCheckExceptions: [{ command: 'rpk demo', flag: '--dirs', invariant: 'text-preserved', reason: 'help text emphasis renders as bold' }]
    }
    const result = checkTree(tree, overrides)
    expect(result.violations).toEqual([])
    expect(result.excepted.map(e => e.exceptionReason)).toEqual(['help text emphasis renders as bold'])
    expect(reportLines(result)).toEqual([])
  })

  test('an exception that matches nothing is reported, so the list cannot go stale', () => {
    const overrides = { outputCheckExceptions: [{ command: 'rpk demo', flag: '--brokers', reason: 'old' }] }
    const lines = reportLines(checkTree(tree, overrides))
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/^rpk demo --dirs \| text-preserved \| /)
    expect(lines[1]).toMatch(/^rpk demo --brokers \| unused-exception \| /)
  })
})

describe('checkDescription: normalizations do not hide the bugs they cover', () => {
  // Each case is real help text with the generator's real output or a
  // broken variant of it. Before these checks, every one returned []. Where
  // the generator has since been fixed, the case keeps the broken output it
  // used to write, and also checks that today's output passes.

  test('a " \\" continuation added to a flag table row (rpk transform logs FILTERING)', () => {
    const source = section('rpk transform logs', 'FILTERING')
    const output = 'For example,\n\n[,bash]\n----\n--since=-1h   reads logs within the last hour \\\n--until=-30m  reads logs prior to 30 minutes ago\n----'
    const found = checkDescription(source.slice(source.indexOf('For example,'), source.indexOf('The following')).trim(), output)
    expect(found.map(v => v.reason)).toContain('continuation added after a line that does not continue: "--since=-1h   reads logs within the last hour \\"')
    expect(invariants(found)).toContain('block-language')
  })

  test('a flag list joined into one command (rpk ai secret update)', () => {
    const source = g.parseDescriptionSections(help('rpk ai secret update').description).mainDescription
    const joined = g.ensurePeriod(g.formatDescription(source)).replace(/\[cols=[\s\S]*?\n\|===\n\n/, [
      '[,bash]',
      '----',
      '--value / --value-file   replace the value (omit to keep the stored one) \\',
      '--tag KEY=VALUE          add or overwrite a tag \\',
      '--remove-tag KEY         drop a tag',
      '----',
      '',
      ''
    ].join('\n'))
    expect(joined).toContain('[,bash]')
    const found = quiet(() => checkDescription(source, joined))
    expect(found.filter(v => v.invariant === 'code-preserved').map(v => v.reason)).toEqual([
      expect.stringMatching(/^continuation added after a line that does not continue: "--value \/ --value-file {3}replace the value/),
      expect.stringMatching(/^continuation added after a line that does not continue: "--tag KEY=VALUE/)
    ])
    expect(quiet(() => checkDescription(source, g.ensurePeriod(g.formatDescription(source))))).toEqual([])
  })

  test('a table row whose value is "$" loses it to the prompt strip (rpk topic consume TEXT)', () => {
    const source = section('rpk topic consume', 'TEXT')
    const row = '|$ |match the end of the line (append error string if anything remains)\n|===\n'
    const output = quiet(() => g.formatDescription(source))
    expect(output).toContain(row)
    const stripped = output.replace(row, '|===\n\n[,bash]\n----\nmatch the end of the line (append error string if anything remains)\n----\n')
    const found = checkDescription(source, stripped)
    expect(found.map(v => v.reason)).toContain('code block line not in the source: "match the end of the line (append error string if anything remains)"')
    expect(checkDescription(source, output)).toEqual([])
  })

  test('a real "$ " prompt is still dropped without a violation', () => {
    expect(checkDescription('Run:\n\n  $ rpk cluster info', 'Run:\n\n[,bash]\n----\nrpk cluster info\n----')).toEqual([])
  })

  test('"10)" at a line start is not a list marker when the output has no list item (rpk registry compatibility-level set)', () => {
    const source = g.parseDescriptionSections(help('rpk registry compatibility-level set').description).mainDescription
    // The override rule that turned "1)" into ". " also matched the wrapped
    // "10)" of "version\n    10)" and deleted it.
    const textTransformations = { replacements: [{ pattern: '^(\\s*)([0-9]+)\\)\\s+', replacement: '$1. ', flags: 'gm' }] }
    const found = quiet(() => checkDescription(source, g.formatDescription(source, textTransformations), { textTransformations }))
    expect(found.map(v => v.reason)).toContainEqual(expect.stringMatching(/^text differs at word \d+: expected "schema \(for example, version/))
  })

  test('a period inserted inside a paragraph', () => {
    expect(checkDescription('Use the flag, and\nthen go', 'Use the flag, and.\nthen go.')).toEqual([
      { invariant: 'punctuation', reason: 'period added inside a paragraph after "and": "use the flag, and. then go."' }
    ])
  })

  test('the period ensurePeriod adds at the end of a paragraph is fine', () => {
    expect(checkDescription('First line\n\nSecond line', 'First line.\n\nSecond line.')).toEqual([])
  })

  describe('a command in a paragraph, broken five ways', () => {
    const source = 'Start the broker. Then check it:\n\n    rpk cluster health\n\nIf it is unhealthy, run rpk cluster info.'
    const block = (lang, body) => `[,${lang}]\n----\n${body}\n----`
    const good = `Start the broker. Then check it:\n\n${block('bash', 'rpk cluster health')}\n\nIf it is unhealthy, run \`rpk cluster info\`.`

    test('the right output passes', () => {
      expect(checkDescription(source, good)).toEqual([])
    })

    test.each([
      ['prose pulled into the code block', `Start the broker. Then check it:\n\n${block('bash', 'rpk cluster health\nIf it is unhealthy, run rpk cluster info.')}`, 'code-preserved'],
      ['the command flattened into the paragraph', 'Start the broker. Then check it: `rpk cluster health`\n\nIf it is unhealthy, run `rpk cluster info`.', 'text-preserved'],
      ['the command tagged yaml', good.replace('[,bash]', '[,yaml]'), 'block-language'],
      ['the period between two sentences deleted', good.replace('broker. Then', 'broker Then'), 'punctuation'],
      ['bold added', good.replace('the broker', 'the *broker*'), 'text-preserved']
    ])('%s', (_, output, invariant) => {
      expect(invariants(checkDescription(source, output))).toContain(invariant)
    })
  })
})

describe('checkDescription: sections and examples', () => {
  test('an ALL-CAPS section whose comment column was dropped (rpk topic analyze TOPICS)', () => {
    const source = section('rpk topic analyze', 'TOPICS')
    const dropped = [
      'Topics can either be listed individually or by regex via the `--regex` flag (`-r`).',
      '',
      'For example,',
      '',
      '[cols="1m,1a"]',
      '|===',
      '|Value |Description',
      '',
      '|analyze foo bar |# analyze topics foo and bar',
      "|analyze `-r` '^f.*' '.*r$' |# analyze all topics starting with f and all topics ending in r",
      "|analyze `-r` '*' |# analyze all topics",
      '|analyze `-r` . |# analyze any one-character topics',
      '|===',
      ''
    ].join('\n')
    const found = checkDescription(source, dropped)
    expect(found.map(v => v.reason)).toContainEqual(expect.stringMatching(/^text differs at word 20: expected "example, analyze foo bar # analyze topics foo"/))
    expect(quiet(() => checkDescription(source, g.formatDescription(source)))).toEqual([])
  })

  test('a YAML file in the examples is tagged bash (rpk ai sandbox apply)', () => {
    const source = help('rpk ai sandbox apply').examples
    const output = g.formatExamples(source)
    expect(output).toContain('[,yaml]\n----\nname: sandboxes/dev')
    expect(checkDescription(source, output.replace('[,yaml]', '[,bash]'), { examples: true })).toEqual([
      { invariant: 'block-language', reason: '[,bash] block does not start with a command: "name: sandboxes/dev"' }
    ])
    expect(checkDescription(source, output, { examples: true })).toEqual([])
  })

  test('caption comments become prose and commands stay code', () => {
    const source = '  # List topics\n  rpk topic list\n\n  # Describe one\n  rpk topic describe foo'
    expect(checkDescription(source, g.formatExamples(source), { examples: true })).toEqual([])
  })
})

describe('checkBlockLanguages', () => {
  test.each([
    ['yaml that parses', '[,yaml]\n----\nname: x\ntags:\n  a: b\n----', []],
    ['yaml that does not parse', '[,yaml]\n----\nname: x\n  bad: [\n----', ['block-language']],
    ['a sentence tagged yaml', '[,yaml]\n----\nrun the command first\n----', ['block-language']],
    ['json that parses', '[,json]\n----\n{"a": 1}\n----', []],
    ['json that does not parse', "[,json]\n----\n{'a': 1}\n----", ['block-language']],
    ['a command', '[,bash]\n----\n# comment first\nrpk topic list\n----', []],
    ['a pipeline', "[,bash]\n----\nprintf %s \"$KEY\" | rpk ai secret create KEY --value-file=-\n----", []],
    ['a flag-only line', '[,bash]\n----\n--partition foo/1,2,3\n----', []],
    ['sample output tagged bash (rpk cluster config status)', '[,bash,role=no-copy]\n----\nOPERATION-ID          STATUS   STARTED\n----', ['block-language']],
    ['a format specifier', '[,bash]\n----\n%a{compression}\n----', ['block-language']]
  ])('%s', (_, adoc, expected) => {
    expect(invariants(checkBlockLanguages(adoc))).toEqual(expected)
  })
})

describe('checkCellShape', () => {
  test('a summary that ends in a colon (rpk cluster license info)', () => {
    const { mainDescription } = g.parseDescriptionSections(help('rpk cluster license info').description)
    const summary = quiet(() => g.ensurePeriod(g.capToTwoSentences(g.formatDescription(mainDescription, null, { skipTableConversion: true, skipListConversion: true }))))
    expect(summary).toBe('Retrieve license information.')
    expect(checkCellShape('Retrieve license information:', { summary: true })).toEqual([{ invariant: 'cell-shape', reason: 'ends in a colon: "...Retrieve license information:"' }])
    expect(checkCellShape(summary, { summary: true })).toEqual([])
  })

  test('a summary that holds a list', () => {
    expect(invariants(checkCellShape('Sets the OS parameters. Available tuners: * all.', { summary: true }))).toEqual(['cell-shape'])
  })

  test('a dash before a flag value is not a list marker', () => {
    expect(checkCellShape('Write raw bytes to stdout or a local file. Pass --output - for stdout.', { summary: true })).toEqual([])
  })
})

describe('checkTree: flag rows in the page template', () => {
  test('a flag type with a pipe splits its row (rpk ai trigger create --teams-bridge)', () => {
    const flag = help('rpk ai trigger create').flags.find(f => f.name === 'teams-bridge')
    expect(flag.type).toBe('legacy|channel')
    // The row the template wrote before it escaped pipes in the type.
    const table = { cols: '[cols="1m,1a,2a"]', rows: ['|--teams-bridge |legacy|channel |Description.'] }
    const rows = checkFlagRows(table, [{ name: '--teams-bridge', type: flag.type }])
    expect(rows[0].map(v => v.reason)).toEqual([
      'flag row: Asciidoctor ERROR: dropping cells from incomplete row detected end of table',
      'flag type cell is "legacy", not "legacy|channel"'
    ])
    // The template escapes the pipe now, so the real row is three cells.
    const tree = { name: 'rpk', commands: [{ name: 'demo', description: 'Demo.', flags: [flag] }] }
    expect(checkTree(tree, null).violations.filter(v => v.scope === 'flag row')).toEqual([])
  })
})

describe('checkTree: textTransformations rules with no effect', () => {
  const tree = { name: 'rpk', commands: [{ name: 'demo', description: 'Run rpai auth login now.' }] }

  test('a rule that never matches and a rule that rewrites text to itself are both reported', () => {
    const overrides = {
      textTransformations: {
        replacements: [
          { pattern: '\\brpai\\b', replacement: 'rpk ai', applyToCode: true },
          { pattern: 'no such text', replacement: 'x' },
          { pattern: '\\brpk ai auth login\\b', replacement: 'rpk ai auth login' }
        ]
      }
    }
    const result = checkTree(tree, overrides)
    expect(result.unusedRules.map(r => [r.index, r.reason])).toEqual([
      [1, 'changes no text in this snapshot'],
      [2, 'changes no text in this snapshot']
    ])
  })

  test('a rule whose change every output would get anyway is reported', () => {
    // formatDescription spans single-quoted long flags on its own, so a rule
    // that does the same changes the text but no output.
    const flagTree = { name: 'rpk', commands: [{ name: 'demo', description: "Use '--brokers' to connect." }] }
    const overrides = { textTransformations: { replacements: [{ pattern: "'(--[a-z][a-z0-9-]*)'", replacement: '`$1`' }] } }
    const result = checkTree(flagTree, overrides)
    expect(result.unusedRules.map(r => r.reason)).toEqual(['changes text, but every output is the same without it'])
  })
})

describe('checkPage', () => {
  test.each([
    ['a table row with too many cells', '= P\n\n[cols="1m,1a,2a"]\n|===\n|Value |Type |Description\n\n|--teams-bridge |legacy|channel |Bridge.\n|===\n', 'render-log'],
    ['a list rendered as a paragraph', '= P\n\nThis command performs an operation that:\n1. Rejects all writes to the topic\n2. Flushes data\n', 'paragraph-list'],
    ['a backtick that prints', "= P\n\nFor disk, it`s `seastar::dma_read'.\n", 'stray-backtick'],
    ['bold in the description attribute', '= P\n:description: pass:q[the `+--teams-*+` flags and the `+--slack-*+` flags]\n\nBody.\n', 'description-attribute']
  ])('%s', (_, adoc, invariant) => {
    expect(invariants(checkPage(adoc))).toContain(invariant)
  })

  test('a clean page passes, and a missing include is not a problem', () => {
    expect(checkPage('= P\n:description: Lists topics.\n\ninclude::reference:partial$missing.adoc[]\n\n* one\n* two\n\n[,bash]\n----\nrpk topic list\n----\n')).toEqual([])
  })
})

describe('findHelpTextTypos', () => {
  test('finds the doubled words and the en dash before a flag in the real help text', () => {
    const found = findHelpTextTypos(snapshot.raw_tree).map(t => `${t.command}${t.flag ? ` ${t.flag}` : ''}: ${t.kind}`)
    expect(found).toEqual(expect.arrayContaining([
      'rpk cluster logdirs describe: doubled word',
      'rpk debug bundle: doubled word',
      'rpk security acl create --deny-host: doubled word',
      'rpk profile create: doubled word',
      'rpk group describe: dash before a flag name'
    ]))
  })

  test('section headers, hyphenated names, and table rows are not doubled words', () => {
    const tree = {
      name: 'rpk',
      commands: [{
        name: 'demo',
        description: 'Intro.\n\nTOPICS\nTopics can be listed.\n\n    byte   byte  one byte\n',
        flags: [{ name: 'code-mode', description: 'Target the <server>-code Code MCP' }]
      }]
    }
    expect(findHelpTextTypos(tree)).toEqual([])
  })
})
