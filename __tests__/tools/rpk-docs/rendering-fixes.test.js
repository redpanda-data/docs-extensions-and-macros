'use strict'

// Regressions for rendering bugs found in the v26.3.1 rpk reference. Every
// input is help text from docs-data/rpk-v26.3.1.json (raw_tree) in the docs
// repo.

const fs = require('fs')
const path = require('path')
const os = require('os')
const {
  generateRpkDocs,
  flagDefaultToShow,
  formatDescription,
  formatExamples,
  filterExamples
} = require('../../../tools/rpk-docs/generate-rpk-docs.js')
const { wrapDescriptionPassthrough } = require('../../../tools/rpk-docs/helpers')

async function renderPage (command) {
  const tree = { name: 'rpk', description: 'Root command', commands: [command], global_flags: [] }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-render-'))
  try {
    await generateRpkDocs({ tree, outputDir: tmp, rpkVersion: 'test', pluginVersions: {} })
    return fs.readFileSync(path.join(tmp, `rpk-${command.name}.adoc`), 'utf8')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

describe('flag table cells', () => {
  // rpk ai trigger create --teams-bridge: pflag prints an enum type as a|b.
  test('escapes a pipe in a flag type so the row keeps its description', async () => {
    const page = await renderPage({
      name: 'trigger',
      description: 'Create a trigger.',
      usage: 'rpk trigger [flags]',
      flags: [{
        name: 'teams-bridge',
        type: 'legacy|channel',
        description: "Microsoft Teams: bridge that reports the messaging endpoint and health, legacy or channel; on create, leaving it out uses the cluster's default"
      }]
    })
    expect(page).toContain('|--teams-bridge |legacy{vbar}channel |Microsoft Teams: bridge')
    expect(page).not.toContain('legacy|channel')
  })
})

describe('flag defaults', () => {
  // rpk topic produce --format and --output-format end in a newline.
  test('escapes a newline the way rpk --help (Go %q) prints it', () => {
    expect(flagDefaultToShow({ name: 'format', type: 'string', description: 'Input record format', default: '%v\n' }))
      .toBe('%v\\n')
    expect(flagDefaultToShow({ name: 'output-format', type: 'string', default: 'Produced to partition %p at offset %o with timestamp %d.\n' }))
      .toBe('Produced to partition %p at offset %o with timestamp %d.\\n')
    expect(flagDefaultToShow({ type: 'string', default: 'a\tb\x01' })).toBe('a\\tb\\x01')
  })
})

describe('short flags inside words', () => {
  // rpk ai guardrail
  test('does not wrap -v in guardrails-v2 or guardrail-v1', () => {
    const out = formatDescription('The gateway serves these commands only when v1alpha2 guardrails are enabled (the guardrails-v2 feature gate). Elsewhere, use the guardrail-v1 command.')
    expect(out).toContain('(the guardrails-v2 feature gate)')
    expect(out).toContain('use the guardrail-v1 command')
    expect(out).not.toContain('`-v`')
  })

  // rpk topic analyze
  test('still wraps a standalone short flag', () => {
    expect(formatDescription('Topics can either be listed individually or by regex via the --regex flag (-r).'))
      .toContain('(`-r`)')
  })
})

describe('single-quoted flag with a value', () => {
  // rpk topic storage mode-migration migrate-tiered
  test('drops the quotes and keeps the value in the span', () => {
    const out = formatDescription("any topic, and fails if one does not within 30 seconds. Use\n'--update-default=false' to keep the cluster defaults.")
    expect(out).toContain('`--update-default=false` to keep')
    expect(out).not.toContain("'")
  })
})

describe('meta description', () => {
  // rpk ai trigger create: the flag-glob passthrough is not honored by pass:q.
  test('writes flag globs without + passthrough or bare asterisks', () => {
    const desc = formatDescription('Exactly one kind: the --teams-* flags register a Microsoft Teams entry point, the --slack-* flags a Slack app, the --cron-* flags a schedule.')
    expect(desc).toContain('`+--teams-*+`')
    const meta = wrapDescriptionPassthrough(desc)
    expect(meta).toContain('`--teams-&#42;` flags register')
    expect(meta).toContain('`--slack-&#42;` flags a Slack app')
    expect(meta).not.toMatch(/`\+|\*/)
  })
})

describe('Go struct in help text', () => {
  // rpk plugin
  const raw = 'The expected return for plugins from --help-autocomplete is an array of the\nfollowing:\n\n  type pluginHelp struct {\n          Path    string   `json:"path,omitempty"`\n          Short   string   `json:"short,omitempty"`\n          Long    string   `json:"long,omitempty"`\n          Example string   `json:"example,omitempty"`\n          Args    []string `json:"args,omitempty"`\n  }\n\nwhere "path" is an underscore delimited argument path to a command.'

  test('renders the aligned struct as a Go block, not prose', () => {
    const out = formatDescription(raw)
    expect(out).toContain('[,go]\n----\ntype pluginHelp struct {\n        Path    string   `json:"path,omitempty"`\n')
    expect(out).toContain('        Args    []string `json:"args,omitempty"`\n}\n----')
  })
})

describe('commands with trailing # comments', () => {
  // rpk topic analyze, TOPICS section
  const raw = "For example,\n\n    analyze foo bar            # analyze topics foo and bar\n    analyze -r '^f.*' '.*r$'   # analyze all topics starting with f and all topics ending in r\n    analyze -r '*'             # analyze all topics\n    analyze -r .               # analyze any one-character topics\n"

  test('keeps the commands and their comments in one shell block', () => {
    const out = formatDescription(raw)
    expect(out).not.toContain('|Value |Description')
    expect(out).toContain("[,bash]\n----\nanalyze foo bar            # analyze topics foo and bar\nanalyze -r '^f.*' '.*r$'   # analyze all topics starting with f and all topics ending in r\nanalyze -r '*'             # analyze all topics\nanalyze -r .               # analyze any one-character topics\n----")
  })

  // rpk topic analyze, TIME RANGE section: aligned values with no comment
  // are still a table.
  test('leaves an aligned value list without comments as a table', () => {
    const out = formatDescription('Durations are parsed simply:\n\n    3ms    three milliseconds\n    10s    ten seconds\n    9m     nine minutes\n')
    expect(out).toContain('|Value |Description')
    expect(out).toContain('|3ms |three milliseconds')
  })
})

describe('tab-indented examples', () => {
  // rpk cluster storage status-mount and rpk cluster connections list
  test('treats a tab-indented line as a command', () => {
    const out = formatExamples('Status for a mount/unmount operation\n\trpk cluster storage status-mount 123')
    expect(out).toBe('Status for a mount/unmount operation\n[,bash]\n----\nrpk cluster storage status-mount 123\n----')
  })

  test('groups consecutive tab-indented commands', () => {
    const out = formatExamples('List connections ordered by their recent produce throughput:\n\trpk cluster connections list --order-by="recent_request_statistics.produce_bytes desc"\n\nList extended output for open connections in json format:\n\trpk cluster connections list --format=json --state="OPEN"')
    expect(out.match(/\[,bash\]/g)).toHaveLength(2)
    expect(out).toContain('----\nrpk cluster connections list --format=json --state="OPEN"\n----')
  })
})

describe('filterExamples', () => {
  // rpk ai agent a2a writes captions as indented # comments.
  const a2a = '  # Discover what an agent can do\n  rpai agent a2a card financial-advisor\n\n  # Ask a question (waits for the reply)\n  rpai agent a2a send financial-advisor "How did tech stocks do today?"\n\n  # Continue the same conversation\n  rpai agent a2a send financial-advisor --context-id CTX "And yesterday?"'

  test('drops a comment-caption example with its caption and keeps the rest indented', () => {
    const out = filterExamples(a2a, ['context-id'])
    expect(out).toBe('  # Discover what an agent can do\n  rpai agent a2a card financial-advisor\n\n  # Ask a question (waits for the reply)\n  rpai agent a2a send financial-advisor "How did tech stocks do today?"')
    // The first caption stays a caption, not a column-0 "# " heading.
    expect(formatExamples(out)).toMatch(/^Discover what an agent can do\n\[,bash\]/)
  })

  test('drops a whole example when its caption matches', () => {
    const out = filterExamples(a2a, ['^# Ask'])
    expect(out).not.toContain('Ask a question')
    expect(out).not.toContain('How did tech stocks')
    expect(out).toContain('--context-id CTX')
  })

  test('drops one command of an uncaptioned run and keeps its neighbors', () => {
    expect(filterExamples('  rpk topic list\n  rpk topic delete foo\n  rpk topic create bar', ['delete']))
      .toBe('  rpk topic list\n  rpk topic create bar')
  })

  test('drops every line of a multi-line command', () => {
    const out = filterExamples('Create a topic:\n  rpk topic create foo \\\n    --partitions 3\n\nDelete it:\n  rpk topic delete foo', ['--partitions'])
    expect(out).toBe('Delete it:\n  rpk topic delete foo')
  })

  test('matches a multi-line command as the single line it stands for', () => {
    const out = filterExamples('Create a topic:\n  rpk topic create foo \\\n    --partitions 3\n\nDelete it:\n  rpk topic delete foo', ['create foo --partitions'])
    expect(out).toBe('Delete it:\n  rpk topic delete foo')
  })

  test('keeps the description plus one command shape', () => {
    expect(filterExamples('List topics:\n  rpk topic list\n\nDelete a topic:\n  rpk topic delete foo', ['delete']))
      .toBe('List topics:\n  rpk topic list')
  })
})
