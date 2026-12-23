'use strict'

const fs = require('fs')
const path = require('path')
const YAML = require('yaml')

/**
 * GitHub rejects a whole workflow file when one string that contains a
 * `${{ }}` expression passes 21,000 characters ("Exceeded max expression
 * length 21000"). The file still parses as YAML, and the failed run does not
 * show up as a PR check, so only a test catches it before merge.
 */
const GITHUB_LIMIT = 21000
// Headroom, so the test fails before GitHub does.
const MAX_LENGTH = 20000

const GITHUB_DIR = path.join(__dirname, '..', '..', '.github')

function yamlFiles (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return yamlFiles(file)
    return /\.ya?ml$/.test(entry.name) ? [file] : []
  })
}

function tooLong (node, at = '') {
  if (typeof node === 'string') {
    return node.includes('${{') && node.length > MAX_LENGTH ? [`${at} (${node.length} characters)`] : []
  }
  if (node === null || typeof node !== 'object') return []
  return Object.entries(node).flatMap(([key, value]) => tooLong(value, at ? `${at}.${key}` : key))
}

describe('GitHub expression length limit', () => {
  const files = ['workflows', 'actions'].flatMap((dir) => yamlFiles(path.join(GITHUB_DIR, dir)))

  test('finds the workflows and composite actions', () => {
    expect(files.some((f) => f.endsWith('workflows/doc-strings-review.yml'))).toBe(true)
    expect(files.some((f) => f.endsWith('actions/claude-skill/action.yml'))).toBe(true)
  })

  test.each(files.map((f) => [path.relative(GITHUB_DIR, f), f]))('%s stays under the limit', (_, file) => {
    expect(tooLong(YAML.parse(fs.readFileSync(file, 'utf8')))).toEqual([])
  })

  test('flags a long string only when it contains an expression', () => {
    const text = 'x'.repeat(GITHUB_LIMIT)
    expect(tooLong({ with: { prompt: `${text}\${{ github.repository }}` } })).toHaveLength(1)
    expect(tooLong({ with: { prompt: text } })).toEqual([])
  })
})
