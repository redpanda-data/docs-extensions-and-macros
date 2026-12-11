'use strict'

const fs = require('fs')
const path = require('path')
const os = require('os')

const {
  filterExamples,
  formatExamples,
  mergeCommandOverrides,
  processContentArray,
  generateRpkDocs
} = require('../../../tools/rpk-docs/generate-rpk-docs.js')

describe('Override Features', () => {
  describe('filterExamples', () => {
    const sampleExamples = `Trim records in 'foo' topic to offset 120 in partition 1
    rpk topic trim-prefix foo --offset 120 --partitions 1

Trim records in all partitions of topic foo previous to an specific timestamp
    rpk topic trim-prefix foo -o "@1622505600"

Trim records from a JSON file
    rpk topic trim-prefix --from-file /tmp/to_trim.json`

    test('returns text unchanged when no patterns provided', () => {
      expect(filterExamples(sampleExamples, [])).toBe(sampleExamples)
      expect(filterExamples(sampleExamples, null)).toBe(sampleExamples)
      expect(filterExamples(sampleExamples, undefined)).toBe(sampleExamples)
    })

    test('returns text unchanged when text is empty', () => {
      expect(filterExamples('', ['pattern'])).toBe('')
      expect(filterExamples(null, ['pattern'])).toBe(null)
      expect(filterExamples(undefined, ['pattern'])).toBe(undefined)
    })

    test('filters out example matching description pattern', () => {
      const result = filterExamples(sampleExamples, ['JSON file'])

      expect(result).toContain("Trim records in 'foo' topic")
      expect(result).toContain('rpk topic trim-prefix foo --offset 120')
      expect(result).toContain('Trim records in all partitions')
      expect(result).toContain('rpk topic trim-prefix foo -o')
      expect(result).not.toContain('Trim records from a JSON file')
      expect(result).not.toContain('--from-file /tmp/to_trim.json')
    })

    test('filters out example matching command pattern', () => {
      const result = filterExamples(sampleExamples, ['--from-file'])

      expect(result).toContain("Trim records in 'foo' topic")
      expect(result).not.toContain('Trim records from a JSON file')
      expect(result).not.toContain('--from-file')
    })

    test('filters with case-insensitive matching', () => {
      const result = filterExamples(sampleExamples, ['json FILE'])

      expect(result).not.toContain('Trim records from a JSON file')
    })

    test('filters multiple patterns', () => {
      const result = filterExamples(sampleExamples, ['JSON file', 'timestamp'])

      expect(result).toContain("Trim records in 'foo' topic")
      expect(result).not.toContain('Trim records from a JSON file')
      expect(result).not.toContain('previous to an specific timestamp')
    })

    test('filters using regex patterns', () => {
      const result = filterExamples(sampleExamples, ['offset \\d+'])

      expect(result).not.toContain("Trim records in 'foo' topic to offset 120")
      expect(result).toContain('Trim records in all partitions')
      expect(result).toContain('Trim records from a JSON file')
    })

    test('handles examples with 4-space indentation', () => {
      const fourSpaceExamples = `First example description
    rpk command --flag value

Second example to exclude
    rpk other-command --exclude

Third example description
    rpk third-command`

      const result = filterExamples(fourSpaceExamples, ['exclude'])

      expect(result).toContain('First example description')
      expect(result).toContain('rpk command --flag value')
      expect(result).toContain('Third example description')
      expect(result).not.toContain('Second example to exclude')
      expect(result).not.toContain('rpk other-command --exclude')
    })

    test('cleans up multiple consecutive blank lines', () => {
      const withBlanks = `Example 1
    rpk cmd1


Example 2 to remove
    rpk cmd2


Example 3
    rpk cmd3`

      const result = filterExamples(withBlanks, ['remove'])

      // Should not have more than 2 consecutive newlines
      expect(result).not.toMatch(/\n{3,}/)
    })
  })

  describe('formatExamples', () => {
    test('converts 4-space indented commands to code blocks', () => {
      const input = `Example description
    rpk topic create my-topic`

      const result = formatExamples(input)

      expect(result).toContain('Example description')
      expect(result).toContain('[,bash]')
      expect(result).toContain('----')
      expect(result).toContain('rpk topic create my-topic')
    })

    test('converts 2-space indented commands to code blocks', () => {
      const input = `Example description
  rpk topic create my-topic`

      const result = formatExamples(input)

      expect(result).toContain('[,bash]')
      expect(result).toContain('rpk topic create my-topic')
    })

    test('handles multiple examples', () => {
      const input = `First example
    rpk cmd1 --flag

Second example
    rpk cmd2 --other`

      const result = formatExamples(input)

      expect(result).toContain('First example')
      expect(result).toContain('rpk cmd1 --flag')
      expect(result).toContain('Second example')
      expect(result).toContain('rpk cmd2 --other')
      // Should have multiple code blocks
      expect((result.match(/\[,bash\]/g) || []).length).toBe(2)
    })

    test('tags a manifest under a file-name comment with its language', () => {
      const input = [
        '  # github.yaml',
        '  name: egressCredentials/github',
        '  allowed_hosts:',
        '    - api.github.com',
        '',
        '  rpai egress-credential diff -f github.yaml',
        '',
        '  # config.json',
        '  {"name": "x"}',
        '',
        '  # Apply github.yaml',
        '  rpai egress-credential apply -f github.yaml'
      ].join('\n')
      const result = formatExamples(input)

      expect(result).toContain('github.yaml\n[,yaml]\n----\nname: egressCredentials/github\nallowed_hosts:\n  - api.github.com\n----')
      expect(result).toContain('[,bash]\n----\nrpai egress-credential diff -f github.yaml\n----')
      expect(result).toContain('config.json\n[,json]\n----')
      expect(result).toContain('Apply github.yaml\n[,bash]\n----')
    })

    test('reads a plus sign as part of a manifest file name', () => {
      const result = formatExamples('  # config+prod.yaml\n  name: x')
      expect(result).toContain('config+prod.yaml\n[,yaml]\n----\nname: x\n----')
    })

    test('a file-name comment does not tag a later command block', () => {
      const input = [
        '  # github.yaml',
        '',
        '`rpk ai x apply -f github.yaml`',
        '',
        '  rpk ai x list'
      ].join('\n')
      const result = formatExamples(input)
      expect(result).not.toContain('[,yaml]')
      expect(result).toContain('[,bash]\n----\nrpk ai x list\n----')
    })

    test('handles empty/null input', () => {
      expect(formatExamples('')).toBe('')
      // formatExamples returns null for null input
      expect(formatExamples(null)).toBe(null)
    })

    test('preserves non-indented text', () => {
      const input = `This is a description paragraph.

It continues here.`

      const result = formatExamples(input)

      expect(result).toContain('This is a description paragraph.')
      expect(result).toContain('It continues here.')
      expect(result).not.toContain('[,bash]')
    })

    test('keeps multi-line commands with backslash continuations in one code block', () => {
      const input = [
        '  # Bootstrap all clusters from a kubeconfig file',
        '  rpk k8s multicluster bootstrap \\',
        '    --kubeconfig /path/to/kubeconfig \\',
        '    --namespace redpanda'
      ].join('\n')

      const result = formatExamples(input)

      // One code block containing the whole command
      expect((result.match(/\[,bash\]/g) || []).length).toBe(1)
      // Comment becomes a description line outside the block
      expect(result).toContain('Bootstrap all clusters from a kubeconfig file')
      expect(result).not.toMatch(/^#/m)
      // Continuation lines keep their relative indentation (dedent, not trim)
      expect(result).toContain('rpk k8s multicluster bootstrap \\\n  --kubeconfig /path/to/kubeconfig \\\n  --namespace redpanda')
    })

    test('separates blank-line-delimited examples into distinct code blocks', () => {
      const input = [
        '  rpk k8s multicluster bundle --context cluster-a \\',
        '    -o /tmp/operator-bundle.zip',
        '',
        '  rpk k8s multicluster status --context cluster-a'
      ].join('\n')

      const result = formatExamples(input)

      expect((result.match(/\[,bash\]/g) || []).length).toBe(2)
      expect(result).toContain('rpk k8s multicluster bundle --context cluster-a \\\n  -o /tmp/operator-bundle.zip')
      expect(result).toContain('rpk k8s multicluster status --context cluster-a')
    })
  })

  describe('mergeCommandOverrides with excludeExamples', () => {
    test('copies excludeExamples from override to result', () => {
      const command = {
        name: 'trim-prefix',
        description: 'Trim records',
        flags: []
      }
      const overrides = {
        commands: {
          'rpk topic trim-prefix': {
            excludeExamples: ['JSON file', 'timestamp']
          }
        }
      }

      const merged = mergeCommandOverrides(command, overrides, 'rpk topic trim-prefix')

      expect(merged.excludeExamples).toEqual(['JSON file', 'timestamp'])
    })

    test('preserves other properties when excludeExamples is set', () => {
      const command = {
        name: 'trim-prefix',
        description: 'Original description',
        flags: [{ name: 'offset', description: 'Original offset desc' }]
      }
      const overrides = {
        commands: {
          'rpk topic trim-prefix': {
            description: 'New description',
            excludeExamples: ['pattern']
          }
        }
      }

      const merged = mergeCommandOverrides(command, overrides, 'rpk topic trim-prefix')

      expect(merged.description).toBe('New description')
      expect(merged.excludeExamples).toEqual(['pattern'])
    })

    test('returns command unchanged if no excludeExamples in override', () => {
      const command = {
        name: 'create',
        description: 'Create topic'
      }
      const overrides = {
        commands: {
          'rpk topic create': {
            description: 'New desc'
          }
        }
      }

      const merged = mergeCommandOverrides(command, overrides, 'rpk topic create')

      expect(merged.excludeExamples).toBeUndefined()
    })
  })

  describe('Section Content Replacement', () => {
    test('section with id and content replaces source section', () => {
      const command = {
        name: 'balancer-status',
        description: `Check status.

FIELDS

Original fields content here.

NOTES

Some notes.`,
        flags: []
      }
      const overrides = {
        commands: {
          'rpk cluster partitions balancer-status': {
            content: [
              {
                type: 'section',
                id: 'FIELDS',
                content: 'Replacement content for fields.'
              }
            ]
          }
        }
      }

      const merged = mergeCommandOverrides(command, overrides, 'rpk cluster partitions balancer-status')

      // The content array should be merged
      expect(merged.content).toBeDefined()
      expect(merged.content.length).toBe(1)
      expect(merged.content[0].id).toBe('FIELDS')
      expect(merged.content[0].content).toBe('Replacement content for fields.')
    })

    test('section with id and exclude removes source section', () => {
      const command = {
        name: 'test',
        description: `Description.

EXAMPLES

Some examples.`,
        flags: []
      }
      const overrides = {
        commands: {
          'rpk test': {
            content: [
              {
                type: 'section',
                id: 'EXAMPLES',
                exclude: true
              }
            ]
          }
        }
      }

      const merged = mergeCommandOverrides(command, overrides, 'rpk test')

      expect(merged.content).toBeDefined()
      expect(merged.content[0].exclude).toBe(true)
    })
  })

  describe('processContentArray', () => {
    test('handles empty content array', () => {
      const result = processContentArray([], 'rpk test')

      // Returns initialized structure with empty arrays for each position
      expect(result.sections).toBeDefined()
      expect(result.admonitions).toBeDefined()
      expect(result.includes).toBeDefined()
    })

    test('handles null/undefined content', () => {
      const nullResult = processContentArray(null, 'rpk test')
      const undefinedResult = processContentArray(undefined, 'rpk test')

      // Returns structure with empty objects
      expect(nullResult.sections).toEqual({})
      expect(undefinedResult.sections).toEqual({})
    })

    test('groups admonitions by position', () => {
      const content = [
        { type: 'note', position: 'after_flags', content: 'Note 1' },
        { type: 'warning', position: 'after_flags', content: 'Warning 1' },
        { type: 'note', position: 'after_description', content: 'Note 2' }
      ]

      const result = processContentArray(content, 'rpk test')

      // Admonitions are joined into a single string per position
      expect(result.admonitions.after_flags).toBeDefined()
      expect(typeof result.admonitions.after_flags).toBe('string')
      // Both admonitions are in the joined string
      expect(result.admonitions.after_flags).toContain('NOTE:')
      expect(result.admonitions.after_flags).toContain('Note 1')
      expect(result.admonitions.after_flags).toContain('WARNING:')
      expect(result.admonitions.after_flags).toContain('Warning 1')
      expect(result.admonitions.after_description).toBeDefined()
      expect(result.admonitions.after_description).toContain('NOTE:')
      expect(result.admonitions.after_description).toContain('Note 2')
    })

    test('handles include type', () => {
      const content = [
        { type: 'include', position: 'after_header', path: 'shared:partial$test.adoc' }
      ]

      const result = processContentArray(content, 'rpk test')

      // Includes go to includes object
      expect(result.includes.after_header).toBeDefined()
      expect(result.includes.after_header.length).toBe(1)
      expect(result.includes.after_header[0]).toBe('shared:partial$test.adoc')
    })

    test('handles examples type with items', () => {
      const content = [
        {
          type: 'examples',
          position: 'after_aliases',
          items: [
            { description: 'Example 1', code: 'rpk cmd1' },
            { description: 'Example 2', code: 'rpk cmd2' }
          ]
        }
      ]

      const result = processContentArray(content, 'rpk test')

      expect(result.sections.after_aliases).toBeDefined()
      expect(result.sections.after_aliases[0].type).toBe('examples')
      expect(result.sections.after_aliases[0].items.length).toBe(2)
    })

    test('handles examples with output blocks', () => {
      const content = [
        {
          type: 'examples',
          position: 'after_aliases',
          items: [
            {
              description: 'Example with output',
              code: 'rpk cluster status',
              output: 'CLUSTER\n=======\nredpanda.123',
              outputLanguage: 'bash'
            }
          ]
        }
      ]

      const result = processContentArray(content, 'rpk test')

      const example = result.sections.after_aliases[0].items[0]
      expect(example.output).toBe('CLUSTER\n=======\nredpanda.123')
      expect(example.outputLanguage).toBe('bash')
    })

    test('handles section type with position', () => {
      const content = [
        {
          type: 'section',
          id: 'custom-section',
          title: 'Custom Section',
          content: 'Custom content',
          position: 'after_flags'
        }
      ]

      const result = processContentArray(content, 'rpk test')

      expect(result.sections.after_flags).toBeDefined()
      expect(result.sections.after_flags[0].id).toBe('custom-section')
      expect(result.sections.after_flags[0].content).toBe('Custom content')
    })

    test('handles all valid positions for sections', () => {
      const positions = [
        'after_header',
        'after_description',
        'after_usage',
        'after_aliases',
        'after_flags',
        'end'
      ]

      const content = positions.map(pos => ({
        type: 'section',
        id: `section-${pos}`,
        title: `Section at ${pos}`,
        content: `Content at ${pos}`,
        position: pos
      }))

      const result = processContentArray(content, 'rpk test')

      positions.forEach(pos => {
        expect(result.sections[pos]).toBeDefined()
        expect(result.sections[pos].length).toBe(1)
        expect(result.sections[pos][0].id).toBe(`section-${pos}`)
      })
    })

    test('skips items with invalid position and logs warning', () => {
      // Mock console.warn to capture warnings
      const originalWarn = console.warn
      const warnings = []
      console.warn = (...args) => warnings.push(args.join(' '))

      const content = [
        { type: 'section', id: 'test', content: 'Content', position: 'invalid_position' }
      ]

      const result = processContentArray(content, 'rpk test')

      // Restore console.warn
      console.warn = originalWarn

      // Item should be skipped
      expect(result.sections.end.length).toBe(0)

      // Warning should have been logged
      expect(warnings.some(w => w.includes('Invalid content position'))).toBe(true)
    })

    test('skips items with exclude: true', () => {
      const content = [
        { type: 'section', id: 'excluded', content: 'Content', position: 'end', exclude: true },
        { type: 'section', id: 'included', content: 'Content', position: 'end' }
      ]

      const result = processContentArray(content, 'rpk test')

      // Only the non-excluded item should be present
      expect(result.sections.end.length).toBe(1)
      expect(result.sections.end[0].id).toBe('included')
    })
  })

  describe('Integration Tests', () => {
    let tempDir

    beforeEach(() => {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-override-test-'))
    })

    afterEach(() => {
      fs.rmSync(tempDir, { recursive: true, force: true })
    })

    test('excludeExamples filters examples in generated output', async () => {
      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'test-cmd',
            description: `Test command.

EXAMPLES

First example
    rpk test-cmd --flag1

Second example to exclude
    rpk test-cmd --exclude-me

Third example
    rpk test-cmd --flag3`,
            usage: 'rpk test-cmd [flags]',
            flags: []
          }
        ],
        global_flags: []
      }

      const testOverrides = {
        commands: {
          'rpk test-cmd': {
            excludeExamples: ['exclude-me', 'Second example']
          }
        }
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: testOverrides,
        outputDir: tempDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const generatedFile = path.join(tempDir, 'rpk-test-cmd.adoc')
      expect(fs.existsSync(generatedFile)).toBe(true)

      const content = fs.readFileSync(generatedFile, 'utf8')

      // First and third examples should be present
      expect(content).toContain('First example')
      expect(content).toContain('--flag1')
      expect(content).toContain('Third example')
      expect(content).toContain('--flag3')

      // Second example should be filtered out
      expect(content).not.toContain('Second example to exclude')
      expect(content).not.toContain('--exclude-me')
    }, 30000)

    test('section content replacement works in generated output', async () => {
      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'test-cmd',
            description: `Test command.

FIELDS

Original fields content that should be replaced.`,
            usage: 'rpk test-cmd [flags]',
            flags: []
          }
        ],
        global_flags: []
      }

      const testOverrides = {
        commands: {
          'rpk test-cmd': {
            content: [
              {
                type: 'section',
                id: 'FIELDS',
                content: 'This is the replacement content for fields.'
              }
            ]
          }
        }
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: testOverrides,
        outputDir: tempDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const generatedFile = path.join(tempDir, 'rpk-test-cmd.adoc')
      const content = fs.readFileSync(generatedFile, 'utf8')

      // Replacement content should be present
      expect(content).toContain('This is the replacement content for fields.')

      // Original content should NOT be present
      expect(content).not.toContain('Original fields content that should be replaced.')
    }, 30000)

    test('structured examples with output blocks render correctly', async () => {
      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'test-cmd',
            description: 'Test command.',
            usage: 'rpk test-cmd [flags]',
            flags: []
          }
        ],
        global_flags: []
      }

      const testOverrides = {
        commands: {
          'rpk test-cmd': {
            content: [
              {
                type: 'examples',
                position: 'after_aliases',
                items: [
                  {
                    description: 'Example with output',
                    code: 'rpk test-cmd --status',
                    output: 'STATUS: OK\nCOUNT: 42',
                    outputLanguage: 'bash'
                  }
                ]
              }
            ]
          }
        }
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: testOverrides,
        outputDir: tempDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const generatedFile = path.join(tempDir, 'rpk-test-cmd.adoc')
      const content = fs.readFileSync(generatedFile, 'utf8')

      // Example should be present
      expect(content).toContain('Example with output')
      expect(content).toContain('rpk test-cmd --status')

      // Output block should be present with .no-wrap class
      expect(content).toContain('Output:')
      expect(content).toContain('.no-wrap')
      expect(content).toContain('STATUS: OK')
      expect(content).toContain('COUNT: 42')
    }, 30000)

    test('renders the deprecation message when a tree flag carries it as deprecated', async () => {
      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'test-cmd',
            description: 'Test command.',
            usage: 'rpk test-cmd [flags]',
            flags: [{ name: 'retries', type: 'int', description: 'Retries', deprecated: 'use --attempts' }]
          }
        ],
        global_flags: []
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: { commands: {} },
        outputDir: tempDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const content = fs.readFileSync(path.join(tempDir, 'rpk-test-cmd.adoc'), 'utf8')
      expect(content).toContain('badge::[label=Deprecated] (use --attempts) ')
    }, 30000)

    test('escapes pipes in a flag deprecation message so the cell stays whole', async () => {
      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'test-cmd',
            description: 'Test command.',
            usage: 'rpk test-cmd [flags]',
            flags: [{ name: 'mode', type: 'string', description: 'Mode', deprecated: 'use --format a|b' }]
          }
        ],
        global_flags: []
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: { commands: {} },
        outputDir: tempDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const content = fs.readFileSync(path.join(tempDir, 'rpk-test-cmd.adoc'), 'utf8')
      expect(content).toContain('badge::[label=Deprecated] (use --format a{vbar}b) ')
    }, 30000)
  })

  describe('asPartial write path and stale file cleanup', () => {
    let outputDir
    let secretDir

    beforeEach(() => {
      outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-out-'))
      secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-partials-'))
    })

    afterEach(() => {
      fs.rmSync(outputDir, { recursive: true, force: true })
      fs.rmSync(secretDir, { recursive: true, force: true })
    })

    // Finding 1: an asPartial that arrives through $ref must send the generated
    // page to cloudSecretDir, matching the nav/xref decision (which uses the
    // resolved overrides). The write path previously used the raw overrides, so a
    // $ref-sourced asPartial landed in the normal output tree.
    test('routes a $ref-sourced asPartial command to cloudSecretDir', async () => {
      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'ai',
            description: 'AI command.',
            usage: 'rpk ai [flags]',
            flags: [],
            commands: [
              {
                name: 'agent',
                description: 'Agent command.',
                usage: 'rpk ai agent [flags]',
                flags: []
              }
            ]
          }
        ],
        global_flags: []
      }

      // asPartial is delivered via $ref, so it only exists after reference
      // resolution — the raw overrides object never carries the flag directly.
      const testOverrides = {
        definitions: {
          'partial-command': { asPartial: true }
        },
        commands: {
          'rpk ai': { $ref: '#/definitions/partial-command' }
        }
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: testOverrides,
        outputDir,
        cloudSecretDir: secretDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      // Generated pages live in the partials directory, not the normal output tree.
      expect(fs.existsSync(path.join(secretDir, 'rpk-ai', 'rpk-ai-agent.adoc'))).toBe(true)
      expect(fs.existsSync(path.join(outputDir, 'rpk-ai', 'rpk-ai-agent.adoc'))).toBe(false)
      expect(fs.existsSync(path.join(outputDir, 'rpk-ai'))).toBe(false)
    }, 30000)

    // An asPartial parent's partial is included by a stub in the component that
    // publishes the whole subtree, so its Subcommands table keeps rows for its
    // asPartial children. Regular pages still drop rows for asPartial commands.
    test('keeps subcommand rows inside an asPartial subtree', async () => {
      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'sql',
            description: 'Interact with a Redpanda SQL cluster.',
            usage: 'rpk sql [flags]',
            flags: [],
            commands: [
              {
                name: 'debug',
                description: 'Debug a Redpanda SQL cluster.',
                usage: 'rpk sql debug [flags]',
                flags: [],
                commands: [
                  { name: 'bundle', description: 'Collect a bundle.', usage: 'rpk sql debug bundle [flags]', flags: [] }
                ]
              }
            ]
          },
          {
            name: 'topic',
            description: 'Manage topics.',
            usage: 'rpk topic [flags]',
            flags: [],
            commands: [
              { name: 'create', description: 'Create topics.', usage: 'rpk topic create [flags]', flags: [] },
              { name: 'internal', description: 'Partial-only child.', usage: 'rpk topic internal [flags]', flags: [] }
            ]
          }
        ],
        global_flags: []
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: { commands: { 'rpk sql': { asPartial: true }, 'rpk topic internal': { asPartial: true } } },
        outputDir,
        cloudSecretDir: secretDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const sql = fs.readFileSync(path.join(secretDir, 'rpk-sql', 'rpk-sql.adoc'), 'utf8')
      expect(sql).toContain('xref:reference:rpk/rpk-sql/rpk-sql-debug.adoc[`rpk sql debug`]')
      const debug = fs.readFileSync(path.join(secretDir, 'rpk-sql', 'rpk-sql-debug.adoc'), 'utf8')
      expect(debug).toContain('xref:reference:rpk/rpk-sql/rpk-sql-debug-bundle.adoc[`rpk sql debug bundle`]')

      const topic = fs.readFileSync(path.join(outputDir, 'rpk-topic', 'rpk-topic.adoc'), 'utf8')
      expect(topic).toContain('rpk-topic-create.adoc')
      expect(topic).not.toContain('rpk-topic-internal')
    }, 30000)

    // The root `rpk` command must not generate an rpk.adoc; its reference is the
    // hand-written index.adoc landing page, which generation must leave untouched.
    test('skips the root rpk command and does not touch index.adoc', async () => {
      const existingIndex = '= rpk Commands\n:page-layout: index\n\nHand-written landing content.\n'
      fs.writeFileSync(path.join(outputDir, 'index.adoc'), existingIndex, 'utf8')

      const testTree = {
        name: 'rpk',
        description: 'rpk is the Redpanda CLI.',
        usage: 'rpk [command]',
        flags: [],
        commands: [
          {
            name: 'version',
            description: 'Version command.',
            usage: 'rpk version [flags]',
            flags: []
          }
        ],
        global_flags: []
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: { commands: { rpk: { description: 'rpk root.' } } },
        outputDir,
        cloudSecretDir: secretDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      // Subcommand page is generated; the root command is not.
      expect(fs.existsSync(path.join(outputDir, 'rpk-version.adoc'))).toBe(true)
      expect(fs.existsSync(path.join(outputDir, 'rpk.adoc'))).toBe(false)
      // The hand-written landing page is left byte-for-byte unchanged.
      expect(fs.readFileSync(path.join(outputDir, 'index.adoc'), 'utf8')).toBe(existingIndex)
    }, 30000)

    // Finding 2a: the root output directory is never cleaned. It holds
    // hand-written pages (e.g. index.adoc, rpk-commands.adoc, rpk-x-options.adoc)
    // that share the "rpk-*.adoc" naming with generated pages, so there is no
    // safe way to tell a stale generated root page from a hand-written one.
    // Everything at the root must survive a run.
    test('never deletes files at the root output directory', async () => {
      // Hand-written root pages that the docs repo actually ships and links in nav.
      fs.writeFileSync(path.join(outputDir, 'rpk-commands.adoc'), 'hand-written', 'utf8')
      fs.writeFileSync(path.join(outputDir, 'rpk-x-options.adoc'), 'hand-written', 'utf8')
      fs.writeFileSync(path.join(outputDir, 'index.adoc'), 'hand-written landing', 'utf8')
      // A non-rpk file and a root page for a command not in this run's tree.
      fs.writeFileSync(path.join(outputDir, 'handwritten.adoc'), 'keep me', 'utf8')
      fs.writeFileSync(path.join(outputDir, 'rpk-help.adoc'), 'not regenerated this run', 'utf8')

      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'version',
            description: 'Version command.',
            usage: 'rpk version [flags]',
            flags: []
          }
        ],
        global_flags: []
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: {},
        outputDir,
        cloudSecretDir: secretDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      expect(fs.existsSync(path.join(outputDir, 'rpk-version.adoc'))).toBe(true)
      // Nothing at the root is ever deleted.
      for (const name of ['rpk-commands.adoc', 'rpk-x-options.adoc', 'index.adoc', 'handwritten.adoc', 'rpk-help.adoc']) {
        expect(fs.existsSync(path.join(outputDir, name))).toBe(true)
      }
    }, 30000)

    // Finding 2b: when a whole command subtree is removed, its subdirectory
    // receives zero writes this run, yet its stale files must still be deleted
    // and the empty directory cleaned up.
    test('removes stale files from a fully removed subtree', async () => {
      const staleDir = path.join(outputDir, 'rpk-topic')
      fs.mkdirSync(staleDir, { recursive: true })
      fs.writeFileSync(path.join(staleDir, 'rpk-topic-create.adoc'), 'stale', 'utf8')

      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'version',
            description: 'Version command.',
            usage: 'rpk version [flags]',
            flags: []
          }
        ],
        global_flags: []
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: {},
        outputDir,
        cloudSecretDir: secretDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      expect(fs.existsSync(path.join(staleDir, 'rpk-topic-create.adoc'))).toBe(false)
      // Empty managed subdirectory removed.
      expect(fs.existsSync(staleDir)).toBe(false)
    }, 30000)

    // Finding 2c: hand-written files at the shared partials root are never
    // touched, but stale generated pages inside managed rpk-* subdirs are.
    test('cleans rpk-* subdirs in cloudSecretDir but preserves the partials root', async () => {
      fs.writeFileSync(path.join(secretDir, 'some-partial.adoc'), 'hand-written partial', 'utf8')
      const staleCloudDir = path.join(secretDir, 'rpk-cloud')
      fs.mkdirSync(staleCloudDir, { recursive: true })
      fs.writeFileSync(path.join(staleCloudDir, 'rpk-cloud-old.adoc'), 'stale', 'utf8')

      const testTree = {
        name: 'rpk',
        description: 'Root command',
        commands: [
          {
            name: 'cloud',
            description: 'Cloud command.',
            usage: 'rpk cloud [flags]',
            flags: [],
            commands: [
              {
                name: 'login',
                description: 'Login command.',
                usage: 'rpk cloud login [flags]',
                flags: []
              }
            ]
          }
        ],
        global_flags: []
      }

      await generateRpkDocs({
        tree: testTree,
        overrides: {},
        outputDir,
        cloudSecretDir: secretDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      // rpk cloud commands land in the partials dir (cloudSecretDir).
      expect(fs.existsSync(path.join(staleCloudDir, 'rpk-cloud-login.adoc'))).toBe(true)
      // Stale generated page in the managed subdir removed.
      expect(fs.existsSync(path.join(staleCloudDir, 'rpk-cloud-old.adoc'))).toBe(false)
      // Hand-written file at the shared partials root untouched.
      expect(fs.existsSync(path.join(secretDir, 'some-partial.adoc'))).toBe(true)
    }, 30000)
  })

  describe('subcommand table env-cloud gating', () => {
    let outputDir
    let secretDir

    beforeEach(() => {
      outputDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-out-'))
      secretDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-partials-'))
    })

    afterEach(() => {
      fs.rmSync(outputDir, { recursive: true, force: true })
      fs.rmSync(secretDir, { recursive: true, force: true })
    })

    const clusterTree = () => ({
      name: 'rpk',
      description: 'Root command',
      commands: [
        {
          name: 'cluster',
          description: 'Cluster command.',
          usage: 'rpk cluster [flags]',
          flags: [],
          commands: [
            { name: 'health', description: 'Health command.', usage: 'rpk cluster health [flags]', flags: [] },
            { name: 'info', description: 'Info command.', usage: 'rpk cluster info [flags]', flags: [] }
          ]
        }
      ],
      global_flags: []
    })

    // Cloud-docs single-sources these tables, so a row whose page only exists
    // in the self-managed docs must not render in the cloud build.
    test('wraps selfHostedOnly subcommand rows in ifndef::env-cloud', async () => {
      await generateRpkDocs({
        tree: clusterTree(),
        overrides: { commands: { 'rpk cluster health': { selfHostedOnly: true } } },
        outputDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const page = fs.readFileSync(path.join(outputDir, 'rpk-cluster', 'rpk-cluster.adoc'), 'utf8')
      expect(page).toMatch(
        /ifndef::env-cloud\[\]\n\|xref:reference:rpk\/rpk-cluster\/rpk-cluster-health\.adoc\[`rpk cluster health`\]\n\|Health command\.\nendif::\[\]/
      )
      // The ungated sibling stays a plain row.
      expect(page).not.toMatch(/ifndef::env-cloud\[\]\n\|xref:reference:rpk\/rpk-cluster\/rpk-cluster-info\.adoc/)
      expect(page).toContain('|xref:reference:rpk/rpk-cluster/rpk-cluster-info.adoc[`rpk cluster info`]')
    }, 30000)

    test('the single-source region nests a meta tag around the description', async () => {
      await generateRpcDocsForMetaTest()
      const page = fs.readFileSync(path.join(outputDir, 'rpk-cluster', 'rpk-cluster-health.adoc'), 'utf8')
      const lines = page.split('\n')
      // The single description lives in the page header, wrapped by the
      // meta tag region so stubs can inherit it as a header attribute.
      expect(lines[0]).toBe('= rpk cluster health')
      expect(lines[1]).toBe('// tag::meta[]')
      expect(lines[2]).toMatch(/^:description: /)
      expect(lines[3]).toBe('// end::meta[]')
      // No duplicate description inside the single-source region.
      const tagIdx = lines.indexOf('// tag::single-source[]')
      expect(lines.slice(tagIdx).filter((l) => l.startsWith(':description:'))).toHaveLength(0)
    }, 30000)

    async function generateRpcDocsForMetaTest () {
      await generateRpkDocs({
        tree: clusterTree(),
        overrides: {},
        outputDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })
    }

    // Availability never wraps the page itself: includes only extract the
    // single-source tag region (a page-level conditional outside it is dead
    // code), and a build that did consume it would publish an empty,
    // untitled page. Row and flag gating inside the tag does the real work.
    test('selfHostedOnly never wraps the command page in a conditional', async () => {
      await generateRpkDocs({
        tree: clusterTree(),
        overrides: { commands: { 'rpk cluster health': { selfHostedOnly: true } } },
        outputDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const page = fs.readFileSync(path.join(outputDir, 'rpk-cluster', 'rpk-cluster-health.adoc'), 'utf8')
      expect(page.startsWith('= rpk cluster health')).toBe(true)
      expect(page).not.toMatch(/^ifndef::env-cloud/m)
      expect(page.trimEnd().endsWith('// end::single-source[]')).toBe(true)
    }, 30000)

    test('wraps cloudOnly subcommand rows in ifdef::env-cloud', async () => {
      await generateRpkDocs({
        tree: clusterTree(),
        overrides: { commands: { 'rpk cluster health': { cloudOnly: true } } },
        outputDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const page = fs.readFileSync(path.join(outputDir, 'rpk-cluster', 'rpk-cluster.adoc'), 'utf8')
      expect(page).toMatch(
        /ifdef::env-cloud\[\]\n\|xref:reference:rpk\/rpk-cluster\/rpk-cluster-health\.adoc\[`rpk cluster health`\]\n\|Health command\.\nendif::\[\]/
      )
    }, 30000)

    const securityTree = () => ({
      name: 'rpk',
      description: 'Root command',
      commands: [
        {
          name: 'security',
          description: 'Security command.',
          usage: 'rpk security [flags]',
          flags: [],
          commands: [
            {
              name: 'secret',
              description: 'Secret command.',
              usage: 'rpk security secret [flags]',
              flags: [],
              commands: [
                { name: 'list', description: 'List command.', usage: 'rpk security secret list [flags]', flags: [] }
              ]
            },
            { name: 'acl', description: 'Acl command.', usage: 'rpk security acl [flags]', flags: [] }
          ]
        },
        {
          name: 'cloud',
          description: 'Cloud command.',
          usage: 'rpk cloud [flags]',
          flags: [],
          commands: [
            { name: 'login', description: 'Login command.', usage: 'rpk cloud login [flags]', flags: [] }
          ]
        }
      ],
      global_flags: []
    })

    // rpk cloud and rpk security secret pages are routed to cloudSecretDir and
    // published by cloud-docs, so rows in regular pages must cross components —
    // an in-component xref would point at a page that does not exist.
    test('links cloudSecretDir-routed rows across to the cloud component', async () => {
      await generateRpkDocs({
        tree: securityTree(),
        overrides: { commands: {} },
        outputDir,
        cloudSecretDir: secretDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const security = fs.readFileSync(path.join(outputDir, 'rpk-security', 'rpk-security.adoc'), 'utf8')
      expect(security).toContain(
        '|xref:cloud-data-platform:reference:rpk/rpk-security/rpk-security-secret.adoc[`rpk security secret`]'
      )
      expect(security).toContain('|xref:reference:rpk/rpk-security/rpk-security-acl.adoc[`rpk security acl`]')

      // Inside the cloud family the tables render in cloud-docs itself, so
      // in-component xrefs are correct and must not gain a component prefix.
      const secret = fs.readFileSync(path.join(secretDir, 'rpk-security', 'rpk-security-secret.adoc'), 'utf8')
      expect(secret).toContain('|xref:reference:rpk/rpk-security/rpk-security-secret-list.adoc[`rpk security secret list`]')
      expect(secret).not.toContain('cloud-data-platform:')

      const cloud = fs.readFileSync(path.join(secretDir, 'rpk-cloud', 'rpk-cloud.adoc'), 'utf8')
      expect(cloud).toContain('|xref:reference:rpk/rpk-cloud/rpk-cloud-login.adoc[`rpk cloud login`]')
      expect(cloud).not.toContain('cloud-data-platform:')
    }, 30000)

    // Without cloudSecretDir every page lands in the normal output tree, so
    // in-component xrefs stay correct.
    test('keeps in-component xrefs when no cloudSecretDir is configured', async () => {
      await generateRpkDocs({
        tree: securityTree(),
        overrides: { commands: {} },
        outputDir,
        rpkVersion: 'test',
        pluginVersions: {}
      })

      const security = fs.readFileSync(path.join(outputDir, 'rpk-security', 'rpk-security.adoc'), 'utf8')
      expect(security).toContain('|xref:reference:rpk/rpk-security/rpk-security-secret.adoc[`rpk security secret`]')
      expect(security).not.toContain('cloud-data-platform:')
    }, 30000)
  })
})
