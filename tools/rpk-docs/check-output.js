#!/usr/bin/env node
'use strict'

/**
 * Deterministic output check for the rpk-docs generator.
 *
 * The generator rewrites help text it has never seen before, so this check
 * does not compare against expected pages. It checks invariants that must
 * hold for any help text, on the HTML Asciidoctor produces, because that is
 * what readers see.
 *
 * Per text (checkTree): every main description, every ALL-CAPS section,
 * every examples block, every summary (shortDesc), and every flag row, each
 * through the same generator calls generateRpkDocs makes.
 *
 * - text-preserved: the rendered prose says the same words, in the same
 *   order, as the source. Only the changes the generator is built to make
 *   are normalized away (applySourceRewrites and normalizeWords name each
 *   one). A list marker counts as one only where the output has a list
 *   item. No internal placeholder (__INLINE_CODE_n__ and friends) survives.
 * - punctuation: no period is added or dropped inside a paragraph. A period
 *   at the end of a block (paragraph, list item, table cell) may differ,
 *   because ensurePeriod adds one there by design.
 * - code-preserved: every line of a rendered code block is a source line,
 *   unchanged apart from indentation, a dropped "$ " prompt where the
 *   generator's own prompt expression matched, and a " \" continuation
 *   where the next line is a flag. A source line that was prose never
 *   lands in a code block: a line that is not indented (sample output the
 *   generator keeps as a block by design aside), or an indented list item
 *   and the wrapped lines that continue it.
 * - whole-token-spans: every inline code span covers a whole token. A
 *   possessive 's after a span ends the token.
 * - block-language: a [,yaml] block parses as YAML, a [,json] block as JSON,
 *   and the first line of a [,bash] block is a command or a "$ " prompt.
 * - cell-shape: a summary has no list markers and does not end in ":", a
 *   flag description does not end in ":", and each flag row renders as
 *   exactly its name, type, and description cells.
 *
 * Per page (checkPages): every generated .adoc renders with no Asciidoctor
 * warning or error (missing includes aside), no paragraph holds list
 * markers, no backtick prints outside code, and the description attribute
 * holds no bold or literal passthrough markup.
 *
 * It also reports textTransformations rules that change no output
 * (unusedRules), the way unused outputCheckExceptions are reported, and
 * collects likely upstream typos in the help text (findHelpTextTypos) for
 * the PR summary.
 *
 * Library: checkDescription(sourceText, generatedAdoc, options)
 *          checkTree(tree, overrides), checkPages(dirs)
 * CLI:     node tools/rpk-docs/check-output.js --snapshot <rpk-vX.json> [--overrides <rpk-overrides.json>] [--pages <dir>... | --render-pages]
 *
 * Intentional exceptions live in the overrides file as outputCheckExceptions:
 * [{ "command": "rpk x", "flag": "--y", "scope": "...", "invariant": "...", "reason": "..." }].
 * An exception that no longer matches anything is reported, so the list
 * cannot go stale.
 */

const fs = require('fs')
const os = require('os')
const path = require('path')
const YAML = require('yaml')
const {
  formatDescription,
  formatExamples,
  filterExamples,
  applyTextTransformationsToExamples,
  ensurePeriod,
  capToTwoSentences,
  parseDescriptionSections,
  mergeCommandOverrides,
  resolveReferences,
  flattenCommands,
  shouldExcludeCommand,
  registerKnownCommandPaths,
  isListItemContinuation,
  isUnderlinedOutputTitle,
  isUnindentedExampleRun,
  findSourceSectionKey,
  VALID_CONTENT_POSITIONS,
  decodeHtmlEntities,
  flagDefaultToShow,
  loadTemplate,
  observeTextTransformationRules,
  SHELL_PROMPT
} = require('./generate-rpk-docs')

// The placeholder names formatDescription uses while it protects spans.
const PLACEHOLDER = /__(?:EARLY_CODE_BLOCK|CODE_BLOCK|INLINE_CODE|XREF)_\d+__/

// Markers in the extracted text. Control characters never occur in help
// text, so they cannot collide with real content.
const CODE_OPEN = '\u0001'
const CODE_CLOSE = '\u0002'
const LIST_ITEM = '\u0004'
const BREAK = '\u0005'

const OPENERS = new Set(['(', '[', '{', '<', "'", '"', '‘', '“'])
const CLOSERS = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', "'", '"', '’', '”'])
// A separator between two spans joins whole values (`json`,`yaml` from the
// override list rules, `--wait`/`-w`), so it is not a span cut mid-token.
const SEPARATORS = new Set([',', '/', '|'])

// A list marker at the start of a help-text line: "- x", "* x", "1. x",
// "1) x", and ". x" (what the override rule "1) -> . " writes). A dot
// followed by a column of spaces is a table row whose value is "."
// (rpk topic consume's unpack table), not a marker.
const SOURCE_LIST_MARKER = /^[ \t]*(?:(?:-|\*+|\u2022|\d+[.)])[ \t]+|\.+ (?=\S))/gm

// First line of a shell block: a "$ " prompt, a VAR=value assignment, a
// path, a lowercase program name (rpk, cat, sudo), or a flag-only line.
// Sample output (OVERVIEW, OPERATION-ID  STATUS), YAML (name: x), and
// format specifiers (%a{...}) are not commands.
const SHELL_COMMAND_LINE = /^(?:\$\s|[A-Za-z_][A-Za-z0-9_]*=|\.{0,2}\/|[a-z][a-z0-9._+-]*(?:\s|$)|--?[a-zA-Z])/
// A run of 2+ spaces between words: a definition column (flag, then its
// meaning), which reads as a table row, not as a command.
const PROSE_COLUMN = /\S[ ]{2,}[A-Za-z(]/

let asciidoctor = null
function getAsciidoctor() {
  if (!asciidoctor) {
    // @asciidoctor/core comes with Antora (a peer dependency), so every repo
    // that renders these pages already has it.
    asciidoctor = require('@asciidoctor/core')()
  }
  return asciidoctor
}

/**
 * Render AsciiDoc and return the HTML and the logger messages at WARN or
 * above (missing includes aside: partials resolve only inside Antora).
 */
function renderLogged(adoc, options = {}) {
  const a = getAsciidoctor()
  const logger = a.MemoryLogger.create()
  a.LoggerManager.setLogger(logger)
  const doc = a.load(adoc, { safe: 'safe', ...options })
  const html = doc.convert()
  const messages = logger.getMessages()
    .filter(m => /^(WARN|ERROR|FATAL)/i.test(String(m.getSeverity())))
    .map(m => {
      const where = m.getSourceLocation && m.getSourceLocation()
      return { severity: String(m.getSeverity()), text: m.getText(), line: where ? where.getLineNumber() : undefined }
    })
    .filter(m => !/include file not found|unresolved directive/.test(m.text))
  return { html, messages, doc }
}

function render(adoc) {
  return renderLogged(adoc).html
}

const decodeAll = (text) => text.split(/(&[#a-z0-9]+;)/i).map(part => decodeHtmlEntities(part)).join('')

/**
 * Split rendered HTML into prose text and code blocks. Prose keeps inline
 * code spans as CODE_OPEN/CODE_CLOSE, list items as LIST_ITEM, and block ends
 * as BREAK. Code blocks keep their language and lines.
 */
function renderParts(adoc) {
  const html = render(adoc)
  const blocks = []
  const withoutPre = html.replace(/<pre\b([^>]*)>([\s\S]*?)<\/pre>/g, (_, attrs, inner) => {
    const lang = (inner.match(/data-lang="([^"]+)"/) || [])[1] || null
    blocks.push({ lang, lines: decodeAll(inner.replace(/<[^>]+>/g, '')).split('\n') })
    return ` ${BREAK} `
  })
  const text = withoutPre
    // Admonition labels ("Note") come from the NOTE: prefix, not the text.
    .replace(/<td class="icon">[\s\S]*?<\/td>/g, ' ')
    // convertIndentedTablesToAsciiDoc adds a "Value | Description" header.
    .replace(/<thead>[\s\S]*?<\/thead>/g, ' ')
    .replace(/<code>/g, CODE_OPEN)
    .replace(/<\/code>/g, CODE_CLOSE)
    .replace(/<li\b[^>]*>/g, ` ${BREAK} ${LIST_ITEM} `)
    // Block boundaries separate words and end a sentence; inline tags
    // (strong, em, a) do neither.
    .replace(/<\/(?:p|div|li|ul|ol|dl|dt|dd|table|tbody|tr|td|th|h\d|blockquote)>/g, ` ${BREAK} `)
    .replace(/<\/?(?:p|div|li|ul|ol|dl|dt|dd|table|tbody|tr|td|th|br|h\d|colgroup|col|blockquote)\b[^>]*>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;|&#8201;/g, ' ')
    .replace(/&#8203;/g, '')
  return { html, text: decodeAll(text), blocks }
}

/** Visible text of rendered AsciiDoc (prose and code), with span markers. */
function renderedText(adoc) {
  const { text, blocks } = renderParts(adoc)
  return [text, ...blocks.map(b => b.lines.join('\n'))].join(' ')
}

/** Apply override replacement rules; codeOnly keeps only applyToCode rules. */
function applyRules(text, textTransformations, codeOnly) {
  return (textTransformations?.replacements || []).reduce((out, rule) => {
    if (codeOnly && !rule.applyToCode) return out
    try {
      return out.replace(new RegExp(rule.pattern, rule.flags || 'g'), rule.replacement)
    } catch {
      return out // formatDescription warns about and skips invalid patterns
    }
  }, text)
}

function applyCodeRules(line, textTransformations) {
  return decodeHtmlEntities(applyRules(line, textTransformations, true))
}

/**
 * Word-level rewrites the generator makes on purpose, applied to the source
 * so that the comparison flags only what it was not built to do.
 * @param {string} text
 * @param {Object} [textTransformations]
 * @param {Object} [options]
 * @param {boolean} [options.examples] - Examples text: the rules are already
 *   applied (applyTextTransformationsToExamples) and formatExamples makes no
 *   style rewrites
 */
function applySourceRewrites(text, textTransformations, options = {}) {
  // Override replacement rules (textTransformations.replacements), applied
  // by formatDescription in STEP 1 and STEP 3. Rules can rewrite words
  // (rpai -> rpk ai, Note: -> NOTE:, [X] -> <X>), so the expected text has
  // them applied. Code block lines are matched before this runs (see
  // checkCodeBlocks), so only prose reaches it.
  if (options.examples) return decodeHtmlEntities(text)
  let out
  if (options.maskIndented) {
    // Override AsciiDoc: its indented lines render as literal blocks, which
    // only applyToCode rules touch.
    const codeLines = []
    const masked = text.replace(/^[ ]{2,}\S.*$/gm, line => `\u0003${codeLines.push(line) - 1}\u0003`)
    out = applyRules(masked, textTransformations, false)
      .replace(/\u0003(\d+)\u0003/g, (_, n) => applyRules(codeLines[n], textTransformations, true))
  } else {
    out = applyRules(text, textTransformations, false)
  }
  return decodeHtmlEntities(out)
    // formatDescription "STYLE GUIDE COMPLIANCE" and "TYPO CORRECTIONS",
    // in the order it applies them.
    .replace(/[,;]?\s*\be\.g\.[\s,]*$/i, '')
    .replace(/,?[^\S\n]*\be\.g\.:[^\S\n]*/gi, ', for example: ')
    .replace(/\be\.g\.[^\S\n]*/gi, 'for example, ')
    .replace(/\bi\.e\.[^\S\n]*/gi, 'that is, ')
    .replace(/\ban\s+(prod|dev|test|local|remote|new|cluster|config|file)\b/gi, 'a $1')
}

/**
 * Normalize text to a comparable token sequence. Each rule is a change the
 * generator or Asciidoctor makes by design. Each token keeps whether it ended
 * in a period and whether a block ends after it, for the punctuation check.
 * @returns {Array<{w: string, period: boolean, end: boolean}>}
 */
function normalizeTokens(text) {
  const raw = text
    // Asciidoctor's typographic replacements, mapped back to their source.
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\u2014/g, '--')
    .replace(/\u2026/g, '...')
    .replace(/\u2192/g, '->').replace(/\u21d2/g, '=>')
    .replace(/\u2190/g, '<-').replace(/\u21d0/g, '<=')
    .replace(/\u00a9/g, '(C)').replace(/\u00ae/g, '(R)').replace(/\u2122/g, '(TM)')
    // Admonition labels (override rules turn Note: into NOTE:, which renders
    // as an icon cell that renderedText drops).
    .replace(/(^|\n|\u0004 )[ \t]*(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION):[ \t]+/g, '$1')
    // Code span delimiters and the quotes the generator turns into spans
    // (formatDescription strips '--flag' quotes; override rules turn 'cmd',
    // "cmd" and "`x`" into spans).
    .replace(/[`'"\u0001\u0002]/g, '')
    // Bold that override rules make from "# Word:" headers.
    .replace(/\*\*/g, '')
    // formatDescription removes a stray space before a closing parenthesis.
    .replace(/\s+\)/g, ')')
    // A blank line ends a block.
    .replace(/\n[ \t]*\n/g, ` ${BREAK} `)

  const tokens = []
  for (const word of raw.split(/\s+/).filter(Boolean)) {
    if (word === BREAK) {
      if (tokens.length) tokens[tokens.length - 1].end = true
      continue
    }
    // Colons: convertIndentedTablesToAsciiDoc drops the one after a table's
    // value column, and formatExamples turns a caption's into a period.
    let w = word.replace(/:+$/, '')
    // One closing period (not an ellipsis or a version like 1.2.).
    const period = /[^.]\.$/.test(w)
    if (period) w = w.slice(0, -1)
    if (!w) continue
    // Case: formatDescription capitalizes "redpanda" (the product) and
    // "Redpanda Cloud"; admonition labels change case.
    tokens.push({ w: w.toLowerCase(), period, end: false })
  }
  if (tokens.length) tokens[tokens.length - 1].end = true
  return tokens
}

/** Words only: the comparison text-preserved uses. */
function normalizeWords(text) {
  return normalizeTokens(text).map(t => t.w)
}

function firstDifference(a, b) {
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  const from = Math.max(0, i - 4)
  return { index: i, expected: a.slice(from, i + 4).join(' '), actual: b.slice(from, i + 4).join(' ') }
}

function spanAt(text, index) {
  const open = text.lastIndexOf(CODE_OPEN, index)
  const close = text.indexOf(CODE_CLOSE, open)
  return '`' + text.slice(open + 1, close === -1 ? undefined : close) + '`'
}

// Forms a source line can take inside a rendered code block.
function codeLineForms(sourceLine) {
  const trimmed = sourceLine.trim()
  const forms = [trimmed]
  // The generator drops a "$ " prompt, but only where its own expression
  // matches, and only a prompt: "$    match the end of the line" (a column
  // of spaces after the "$") is a table row whose value is "$", from rpk
  // topic consume's unpack table.
  if (SHELL_PROMPT.test(trimmed) && /^\$ \S/.test(trimmed)) {
    const command = trimmed.replace(SHELL_PROMPT, '')
    if (SHELL_COMMAND_LINE.test(command) && !PROSE_COLUMN.test(command)) forms.push(command)
  }
  // formatExamples unwraps a backticked command alone on its line.
  if (/^`rpk .+`$/.test(trimmed)) forms.push(trimmed.slice(1, -1))
  return forms.map(f => f.replace(/\s*\\$/, ''))
}

/**
 * Indexes of the indented source lines that are list prose, not code: a
 * list item ("  - managed: the helper prints") and the wrapped lines that
 * continue it ("    the stored ADP API key."). convertMarkdownLists turns
 * them into a list, so they get every replacement rule and never belong in
 * a code block. A line inside a code chunk stays code, even when it starts
 * with a bullet (a YAML list under "skills:"), and so does a YAML block
 * that starts with a bullet ("  - name: x" and a second YAML line).
 * @param {string[]} lines - Source lines
 * @returns {Set<number>}
 */
function listProseLines(lines) {
  const indented = (line) => /^[ ]{2,}\S/.test(line)
  const yamlStart = (line, next) =>
    (/^[ ]{2,}-\s+\w+:(?:\s*$|\s+\S{1,20}\s*$)/.test(line) || /^[ ]{2,}\w+:\s*$/.test(line)) &&
    !/^[ ]{2,}-\s+\w+:\s+\w+\s+\w+\s+\w+/.test(line) &&
    next !== undefined && /^[ ]{2,}/.test(next) && /^[ ]*-?\s*(?:\w+:|\[)|^[ ]{4,}\S/.test(next)
  const prose = new Set()
  // convertIndentedCodeBlocksToAsciiDoc keeps a blank line in a literal or
  // YAML block when the next line is indented, but ends a command example
  // there.
  let inCode = false
  let inCommand = false
  lines.forEach((line, i) => {
    if (!indented(line)) {
      if (!(inCode && !inCommand && line.trim() === '' && i + 1 < lines.length && indented(lines[i + 1]))) inCode = false
      return
    }
    if (!inCode && !yamlStart(line, lines[i + 1]) &&
      (/^\s*(?:[-*]|\d+[.)])\s+/.test(line) || isListItemContinuation(lines, i))) {
      prose.add(i)
      return
    }
    if (!inCode) inCommand = /^[ ]{2,}(--|rpk\s|\$\s)/.test(line)
    inCode = true
  })
  return prose
}

/**
 * Match every line of the output's code blocks to a source line. Returns
 * the violations and the indexes of the source lines the blocks consumed,
 * which the prose comparison then leaves out.
 */
function checkCodeBlocks(sourceLines, blocks, options) {
  const violations = []
  const consumed = new Set()
  let cursor = 0
  const indented = (i) => /^[ \t]{2,}\S/.test(sourceLines[i])
  // A "$ cmd" line at column 0 and the sample output under it (up to a
  // blank line) are a code block by design.
  const inPromptRun = (i) => {
    for (let p = i; p >= 0 && sourceLines[p].trim() !== ''; p--) {
      if (/^\$\s/.test(sourceLines[p])) return true
    }
    return false
  }
  // Unindented sample output the generator keeps as a block by design: an
  // underlined all-caps title over a column header row, with its rows, and
  // a run of short lines after a lead-in ending in "Example:". Both use
  // the generator's own tests.
  const inSampleRun = (i) => {
    let start = i
    while (start > 0 && sourceLines[start - 1].trim() !== '') start--
    for (let p = start; p <= i; p++) {
      if (isUnderlinedOutputTitle(sourceLines, p)) return true
    }
    if (start === 0) return false
    let end = i
    while (end + 1 < sourceLines.length && sourceLines[end + 1].trim() !== '') end++
    const lead = sourceLines.slice(0, start).reverse().find(l => l.trim() !== '')
    return /^\S/.test(sourceLines[start]) && isUnindentedExampleRun(lead, sourceLines.slice(start, end + 1))
  }
  // An indented list item is prose, like a line that is not indented.
  const listProse = options.examples ? new Set() : listProseLines(sourceLines)
  const find = (line) => {
    const want = line.replace(/\s*\\$/, '').trim()
    if (!want) return -1
    for (const start of [cursor, 0]) {
      for (let i = start; i < sourceLines.length; i++) {
        if (!consumed.has(i) && codeLineForms(sourceLines[i]).includes(want)) return i
      }
    }
    return -1
  }

  for (const block of blocks) {
    const lines = block.lines
    for (let k = 0; k < lines.length; k++) {
      const line = lines[k]
      if (!line.trim()) continue
      const i = find(line)
      if (i === -1) {
        violations.push({ invariant: 'code-preserved', reason: `code block line not in the source: "${line.trim()}"` })
        continue
      }
      consumed.add(i)
      cursor = i + 1
      if (!options.examples && !indented(i) && !inPromptRun(i) && !inSampleRun(i) && !/^`rpk .+`$/.test(sourceLines[i].trim())) {
        violations.push({ invariant: 'code-preserved', reason: `prose line moved into a code block: "${sourceLines[i].trim()}"` })
      } else if (listProse.has(i)) {
        violations.push({ invariant: 'code-preserved', reason: `list item moved into a code block: "${sourceLines[i].trim()}"` })
      }
      // A continuation the generator added joins a command to its next flag
      // line. On anything else it turns prose or a second command into
      // shell syntax.
      if (/\s\\$/.test(line) && !/\\\s*$/.test(sourceLines[i])) {
        const next = lines.slice(k + 1).find(l => l.trim())
        if (!next || !/^\s*-/.test(next) || PROSE_COLUMN.test(line.replace(/\s*\\$/, '').trim())) {
          violations.push({ invariant: 'code-preserved', reason: `continuation added after a line that does not continue: "${line.trim()}"` })
        }
      }
    }
  }
  return { violations, consumed }
}

/**
 * Check the language of each delimited listing block in generated AsciiDoc.
 * @param {string} adoc
 * @returns {Array<{invariant: string, reason: string, index: number}>} index: where the block starts in adoc
 */
function checkBlockLanguages(adoc) {
  const violations = []
  const re = /^\[(?:source)?,([a-z]+)[^\]\n]*\]\n(-{4,})\n([\s\S]*?)\n\2$/gm
  let m
  while ((m = re.exec(adoc || ''))) {
    const [, lang, , body] = m
    if (lang === 'yaml') {
      // A plain scalar parses as YAML too, so a command or a sentence tagged
      // yaml would pass: the block must be a mapping or a sequence.
      let parsed
      try {
        parsed = YAML.parse(body)
      } catch (err) {
        violations.push({ invariant: 'block-language', index: m.index, reason: `[,yaml] block does not parse: ${String(err.message).split('\n')[0]}` })
        continue
      }
      if (parsed === null || typeof parsed !== 'object') {
        violations.push({ invariant: 'block-language', index: m.index, reason: `[,yaml] block is not a YAML mapping or sequence: "${body.split('\n')[0].slice(0, 80)}"` })
      }
    } else if (lang === 'json') {
      try {
        JSON.parse(body)
      } catch (err) {
        violations.push({ invariant: 'block-language', index: m.index, reason: `[,json] block does not parse: ${err.message}` })
      }
    } else if (lang === 'bash') {
      const first = body.split('\n').find(l => l.trim() && !/^\s*#/.test(l))
      if (first !== undefined && (!SHELL_COMMAND_LINE.test(first.trim()) || PROSE_COLUMN.test(first.trim().replace(/\s*\\$/, '')))) {
        violations.push({ invariant: 'block-language', index: m.index, reason: `[,bash] block does not start with a command: "${first.trim().slice(0, 80)}"` })
      }
    }
  }
  return violations
}

function spanViolations(html, text) {
  const violations = []
  // A span next to a word character is not a constrained span, so
  // Asciidoctor prints its backticks instead of rendering it (name:`web`).
  // That is a mid-token span the HTML has no <code> element for.
  const stray = html
    .replace(/<pre\b[\s\S]*?<\/pre>/g, '')
    .replace(/<code>([\s\S]*?)<\/code>/g, (_, code) => code.replace(/`/g, ''))
    .replace(/<[^>]+>/g, '')
    .match(/\S*`\S*/)
  if (stray) {
    violations.push({ invariant: 'whole-token-spans', reason: `unrendered code span: "${decodeHtmlEntities(stray[0])}"` })
  }

  for (let i = 0; i < text.length; i++) {
    if (text[i] === CODE_OPEN) {
      const before = text[i - 1]
      const joined = SEPARATORS.has(before) && text[i - 2] === CODE_CLOSE
      if (before !== undefined && !/\s/.test(before) && !OPENERS.has(before) && !joined) {
        violations.push({ invariant: 'whole-token-spans', reason: `code span ${spanAt(text, i)} starts mid-token after "${before}"` })
      }
    } else if (text[i] === CODE_CLOSE) {
      if (SEPARATORS.has(text[i + 1]) && text[i + 2] === CODE_OPEN) continue
      // A possessive ends the token: `rpk ai`'s credentials file. The
      // generator writes it as an unconstrained span, which renders whole.
      if (["'", '\u2019'].includes(text[i + 1]) && text[i + 2] === 's' && !/\w/.test(text[i + 3] || '')) continue
      let j = i + 1
      while (j < text.length && CLOSERS.has(text[j])) j++
      if (j < text.length && !/\s/.test(text[j])) {
        violations.push({ invariant: 'whole-token-spans', reason: `code span ${spanAt(text, i)} ends mid-token before "${text.slice(i + 1, j + 1).replace(/[\u0001\u0002]/g, '`')}"` })
      }
    }
  }
  return violations
}

/**
 * Check one generated text against its source.
 * @param {string} sourceText - Effective source: the override's text when the overrides replace it, else the raw help text
 * @param {string} generatedAdoc - What the generator wrote for it
 * @param {Object} [options]
 * @param {Object} [options.textTransformations] - Resolved overrides textTransformations
 * @param {boolean} [options.sourceIsAsciiDoc] - The source is override text (AsciiDoc), not raw help
 * @param {boolean} [options.examples] - The text went through formatExamples, not formatDescription
 * @param {boolean} [options.summary] - The output is a summary of the source (capToTwoSentences): its words must appear in order in the source, not all of them
 * @returns {Array<{invariant: string, reason: string}>} Empty when the output is fine
 */
function checkDescription(sourceText, generatedAdoc, options = {}) {
  const violations = []
  const adoc = generatedAdoc || ''
  const leak = adoc.match(PLACEHOLDER)
  if (leak) {
    violations.push({ invariant: 'text-preserved', reason: `internal placeholder ${leak[0]} in the output` })
  }

  const out = renderParts(adoc)

  // Source prose, minus the lines the code blocks took.
  let sourceProse
  if (options.sourceIsAsciiDoc) {
    // Override text is AsciiDoc its author wrote (xrefs, bold, lists, code
    // blocks), so it is rendered the same way as the output. Its code blocks
    // must come through line for line.
    const src = renderParts(applySourceRewrites(sourceText || '', options.textTransformations, { maskIndented: true }))
    const srcLines = src.blocks.flatMap(b => b.lines.map(l => `  ${l}`))
    violations.push(...checkCodeBlocks(srcLines, out.blocks, { examples: true }).violations)
    sourceProse = src.text
  } else {
    const tt = options.textTransformations
    let lines
    if (options.examples) {
      // formatExamples input: the generator applies the rules line by line
      // first (indented lines get only applyToCode rules), then turns an
      // indented "# caption" line into caption prose.
      lines = applyTextTransformationsToExamples(sourceText || '', tt).split('\n')
        .map(l => l.replace(/^[ \t]+#[ \t]*/, ''))
    } else {
      // Code blocks get only applyToCode rules, so each line is matched in
      // that form; the prose left over gets every rule.
      lines = (sourceText || '').split('\n').map(l => applyCodeRules(l, tt))
    }
    const code = checkCodeBlocks(lines, out.blocks, options)
    violations.push(...code.violations)
    const rest = (options.examples ? lines : (sourceText || '').split('\n'))
      .map((l, i) => code.consumed.has(i) ? '' : l).join('\n')
    // Raw help is plain text: it is compared as written, so markup it
    // accidentally triggers is caught. A list marker counts as one only
    // where the output has a list item.
    sourceProse = applySourceRewrites(rest, tt, { examples: options.examples })
      .replace(SOURCE_LIST_MARKER, ` ${BREAK} ${LIST_ITEM} `)
  }

  const expected = normalizeTokens(sourceProse)
  const actual = normalizeTokens(out.text)
  const ew = expected.map(t => t.w)
  const aw = actual.map(t => t.w)
  let aligned = null
  if (options.summary) {
    // Every summary word, in order, from the source.
    let j = 0
    const pairs = []
    for (let i = 0; i < aw.length; i++) {
      while (j < ew.length && ew[j] !== aw[i]) j++
      if (j === ew.length) {
        const from = Math.max(0, i - 4)
        violations.push({ invariant: 'text-preserved', reason: `summary word not in the source at word ${i + 1}: "${aw.slice(from, i + 4).join(' ')}"` })
        break
      }
      pairs.push([expected[j], actual[i]])
      j++
    }
    if (pairs.length === aw.length) aligned = pairs
  } else if (!leak && ew.join(' ') !== aw.join(' ')) {
    const d = firstDifference(ew, aw)
    violations.push({
      invariant: 'text-preserved',
      reason: `text differs at word ${d.index + 1}: expected "${d.expected}", got "${d.actual}"`
    })
  } else if (!leak) {
    aligned = expected.map((t, i) => [t, actual[i]])
  }

  // Sentence-final punctuation inside a block must match the source. Only
  // the period that ends a block may differ (ensurePeriod adds it there).
  if (aligned) {
    for (let i = 0; i < aligned.length; i++) {
      const [src, got] = aligned[i]
      if (got.end || src.period === got.period) continue
      if (options.summary && !src.period) continue
      const context = aligned.slice(Math.max(0, i - 3), i + 3).map(([, t]) => t.w + (t.period ? '.' : '')).join(' ')
      violations.push({
        invariant: 'punctuation',
        reason: got.period
          ? `period added inside a paragraph after "${got.w}": "${context}"`
          : `period dropped inside a paragraph after "${got.w}": "${context}"`
      })
      break
    }
    // A blank line in the source separates two blocks. Output that runs
    // them together has pulled a command or a paragraph into the one
    // before it.
    if (!options.summary && !options.sourceIsAsciiDoc) {
      for (let i = 0; i < aligned.length; i++) {
        const [src, got] = aligned[i]
        if (!src.end || got.end || i === aligned.length - 1) continue
        const context = aligned.slice(Math.max(0, i - 3), i + 4).map(([, t]) => t.w).join(' ')
        violations.push({ invariant: 'text-preserved', reason: `two source paragraphs run together after "${got.w}": "${context}"` })
        break
      }
    }
  }

  // Emphasis the source does not have: raw help text has no markup, so bold
  // or italics in the output came from the generator.
  if (!options.sourceIsAsciiDoc) {
    const emphasis = (html) => (html.replace(/<pre\b[\s\S]*?<\/pre>/g, '').match(/<(?:strong|em)>/g) || []).length
    const added = emphasis(out.html) - emphasis(render(sourceProse.replace(/[\u0004\u0005]/g, '')))
    if (added > 0) violations.push({ invariant: 'text-preserved', reason: `emphasis added: ${added} bold or italic span(s) the source does not have` })
  }

  violations.push(...spanViolations(out.html, out.text))
  violations.push(...checkBlockLanguages(adoc).map(({ invariant, reason }) => ({ invariant, reason })))
  return violations
}

/**
 * Rules for text that lands in a table cell or the description attribute.
 * @param {string} adoc - The generated text
 * @param {Object} [options]
 * @param {boolean} [options.summary] - A summary: no list markers either
 */
function checkCellShape(adoc, options = {}) {
  const violations = []
  const text = (adoc || '').trim()
  if (/:\.?$/.test(text)) {
    violations.push({ invariant: 'cell-shape', reason: `ends in a colon: "...${text.slice(-60)}"` })
  }
  if (options.summary) {
    const html = render(text)
    const visible = decodeAll(html.replace(/<[^>]+>/g, ''))
    if (/<li\b/.test(html) || /(^|\n)[ \t]*(?:[-*\u2022]|\d+[.)])[ \t]+\S/.test(visible) || /(?:^|[:.]\s)[-*\u2022]\s+\S/.test(text.replace(/`[^`]*`/g, ''))) {
      violations.push({ invariant: 'cell-shape', reason: `summary holds list markers: "${text.slice(0, 80)}"` })
    }
  }
  return violations
}

// The command page template, rendered with only flags so each row can be
// checked inside the real table markup.
let commandTemplate = null
function flagTableRows(flags, globalFlags) {
  if (!commandTemplate) commandTemplate = loadTemplate(path.join(__dirname, 'templates', 'command.hbs'))
  const adoc = commandTemplate({ commandPath: 'rpk check', name: 'check', flags, globalFlags, sections: {}, subcommands: [] })
  const tables = []
  const re = /^(\[cols=[^\]]*\])\n\|===\n\|Value \|Type \|Description\n\n([\s\S]*?)\n\|===$/gm
  let m
  while ((m = re.exec(adoc))) {
    const rows = []
    for (const line of m[2].split('\n')) {
      if (/^\|/.test(line)) rows.push(line)
      else if (rows.length && !/^(ifn?def::|endif::)/.test(line)) rows[rows.length - 1] += '\n' + line
    }
    tables.push({ cols: m[1], rows })
  }
  return tables
}

/**
 * Render each flag row on its own, in the template's table markup, and check
 * that it is exactly three cells: the name, the type, and the description.
 */
function checkFlagRows(table, expected) {
  return table.rows.map((row, i) => {
    const { html, messages } = renderLogged(`${table.cols}\n|===\n|Value |Type |Description\n\n${row}\n|===\n`)
    const body = (html.match(/<tbody>([\s\S]*?)<\/tbody>/) || [])[1] || ''
    const cells = (body.match(/<td\b[\s\S]*?<\/td>/g) || []).map(td => decodeAll(td.replace(/<[^>]+>/g, '')).trim())
    const want = expected[i]
    const found = []
    for (const msg of messages) found.push({ invariant: 'cell-shape', reason: `flag row: Asciidoctor ${msg.severity}: ${msg.text}` })
    if (cells.length !== 3) {
      found.push({ invariant: 'cell-shape', reason: `flag row renders as ${cells.length} cells, not 3: ${JSON.stringify(cells.slice(0, 4))}` })
    } else {
      if (cells[0] !== want.name) found.push({ invariant: 'cell-shape', reason: `flag name cell is "${cells[0]}", not "${want.name}"` })
      if (cells[1] !== want.type) found.push({ invariant: 'cell-shape', reason: `flag type cell is "${cells[1]}", not "${want.type}"` })
    }
    return found
  })
}

/**
 * Run every generated text in a tree through the same calls generateRpkDocs
 * makes, and check each one.
 * @param {Object} tree - Command tree (a snapshot's raw_tree)
 * @param {Object} [overrides] - Parsed rpk-overrides.json
 * @returns {{checked: number, scopes: Object<string, number>, violations: Array, excepted: Array, unusedExceptions: Array, unusedRules: Array}}
 */
function checkTree(tree, overrides) {
  const resolved = overrides ? resolveReferences(overrides, overrides) : null
  const textTransformations = resolved?.textTransformations || null
  const rules = textTransformations?.replacements || []
  const commands = flattenCommands(tree)
  registerKnownCommandPaths(commands.map(c => c.path))

  const items = []
  // Each item renders its output from a textTransformations object, so the
  // zero-effect report below can render it again without one rule.
  const add = (item, renderFn) => items.push({ ...item, renderFn })
  // formatDescription throws when a placeholder would leak. Report that as
  // a violation like any other instead of stopping the run.
  const safe = (fn) => (tt) => {
    try {
      return fn(tt)
    } catch (err) {
      return `formatDescription threw: ${err.message}`
    }
  }

  const flagRowItems = []
  for (const { path: commandPath, command } of commands) {
    // Same skips as generateRpkDocs: the root page is hand-written, and
    // excluded commands get no page.
    if (commandPath === 'rpk' || shouldExcludeCommand(resolved, commandPath)) continue
    const override = resolved?.commands?.[commandPath] || {}
    const merged = mergeCommandOverrides(command, resolved, commandPath)
    const descriptionIsOverride = Boolean(override.description || override.appendToDescription)
    const { mainDescription, sections } = parseDescriptionSections(merged.description || '')
    // A description override with no sections of its own keeps the help
    // text's sections (mergeCommandOverrides), so those are raw help.
    const helpSections = parseDescriptionSections(command.description || '').sections
    const formatOptions = { tableHeaders: override.tableHeaders }

    add({ command: commandPath, scope: 'description', source: mainDescription, sourceIsAsciiDoc: descriptionIsOverride },
      safe(tt => ensurePeriod(formatDescription(mainDescription, tt, formatOptions))))
    add({ command: commandPath, scope: 'summary', source: mainDescription, sourceIsAsciiDoc: descriptionIsOverride, summary: true },
      safe(tt => ensurePeriod(capToTwoSentences(formatDescription(mainDescription, tt, { skipTableConversion: true, skipListConversion: true })))))

    // Sections an override content item replaces or drops are not rendered
    // from the help text, so there is nothing of theirs to check.
    const contentItems = Array.isArray(merged.content) ? merged.content : []
    // generateRpkDocs matches an item id to a section name with
    // findSourceSectionKey (case, spaces, and hyphens aside), and a
    // positioned item takes the place of the section it names. The
    // examples field counts as an EXAMPLES section there.
    const replaced = new Set(contentItems
      .filter(c => c.type === 'section' && c.id && (c.exclude === true || VALID_CONTENT_POSITIONS.has(c.position) || c.content !== undefined))
      .map(c => findSourceSectionKey({ EXAMPLES: '', ...sections }, c.id))
      .filter(Boolean))
    const examplesOverridden = contentItems.some(c => c.id === 'examples' || c.type === 'examples' || c.type === 'example')

    for (const [name, body] of Object.entries(sections)) {
      if (name === 'EXAMPLES' || replaced.has(name)) continue
      add({ command: commandPath, scope: `section ${name}`, source: body, sourceIsAsciiDoc: descriptionIsOverride && helpSections[name] !== body },
        safe(tt => formatDescription(body, tt)))
    }

    // EXAMPLES section, else the examples field, as generateRpkDocs picks.
    let examples = sections.EXAMPLES
    if (examples === undefined && command.examples) examples = command.examples.replace(/^\n+/, '').replace(/\n+$/, '')
    if (examples && !examplesOverridden && !replaced.has('EXAMPLES')) {
      const filtered = merged.excludeExamples?.length ? filterExamples(examples, merged.excludeExamples) : examples
      add({ command: commandPath, scope: 'examples', source: filtered, examples: true },
        safe(tt => formatExamples(applyTextTransformationsToExamples(filtered, tt))))
    }

    for (const flag of merged.flags || []) {
      const flagIsOverride = Boolean(override.flags?.[flag.name]?.description)
      add({ command: commandPath, flag: `--${flag.name}`, scope: 'flag', source: flag.description || '', sourceIsAsciiDoc: flagIsOverride, cell: true },
        safe(tt => ensurePeriod(formatDescription(flag.description || '', tt))))
    }
    flagRowItems.push({ command: commandPath, flags: merged.flags || [] })
  }
  for (const flag of tree.global_flags || []) {
    add({ command: 'rpk', flag: `--${flag.name}`, scope: 'flag', source: flag.description || '', sourceIsAsciiDoc: false, cell: true },
      safe(tt => ensurePeriod(formatDescription(flag.description || '', tt))))
  }

  // Render every item once with all rules, noting which rules change text.
  const firedBy = new Map() // rule -> items it changed text in
  for (const item of items) {
    const fired = new Set()
    observeTextTransformationRules(rule => fired.add(rule))
    try {
      item.output = item.renderFn(textTransformations)
    } finally {
      observeTextTransformationRules(null)
    }
    for (const rule of fired) {
      if (!firedBy.has(rule)) firedBy.set(rule, [])
      firedBy.get(rule).push(item)
    }
  }

  const found = []
  for (const item of items) {
    const vs = checkDescription(item.source, item.output, {
      textTransformations,
      sourceIsAsciiDoc: item.sourceIsAsciiDoc,
      examples: item.examples,
      summary: item.summary
    })
    if (item.summary) vs.push(...checkCellShape(item.output, { summary: true }))
    else if (item.cell) vs.push(...checkCellShape(item.output))
    for (const v of vs) found.push({ item, v })
  }

  // Flag rows, rendered from the template the pages use.
  const rowContext = (flag) => ({
    ...flag,
    name: flag.shorthand ? `-${flag.shorthand}, --${flag.name}` : `--${flag.name}`,
    type: flag.type || '-',
    description: 'Description.',
    required: flag.required === true,
    defaultValue: flagDefaultToShow(flag),
    deprecated: false
  })
  const rowGroups = [...flagRowItems, { command: 'rpk', flags: tree.global_flags || [], global: true }]
  for (const group of rowGroups) {
    if (!group.flags.length) continue
    const tables = group.global
      ? flagTableRows([], group.flags.map(f => ({ ...f, type: f.type || '-', description: 'Description.' })))
      : flagTableRows(group.flags.map(rowContext), [])
    const table = tables[0]
    if (!table) continue
    const expected = group.flags.map(f => ({ name: f.shorthand ? `-${f.shorthand}, --${f.name}` : `--${f.name}`, type: f.type || '-' }))
    const perRow = checkFlagRows(table, expected)
    perRow.forEach((vs, i) => {
      const flag = group.flags[i]
      for (const v of vs) found.push({ item: { command: group.command, flag: `--${flag.name}`, scope: 'flag row', source: '', output: table.rows[i] }, v })
    })
  }

  const exceptions = overrides?.outputCheckExceptions || []
  const used = new Set()
  const violations = []
  const excepted = []
  const defaultScope = (flag) => (flag ? 'flag' : 'description')
  for (const { item, v } of found) {
    const entry = { command: item.command, flag: item.flag, scope: item.scope, ...v, source: item.source, output: item.output }
    const idx = exceptions.findIndex(e =>
      e.command === item.command && (e.flag || undefined) === item.flag &&
      (e.scope || defaultScope(e.flag)) === item.scope &&
      (!e.invariant || e.invariant === v.invariant))
    if (idx === -1) {
      violations.push(entry)
    } else {
      used.add(idx)
      excepted.push({ ...entry, exceptionReason: exceptions[idx].reason })
    }
  }
  const unusedExceptions = exceptions.filter((_, i) => !used.has(i))

  // A rule that never changes the text it runs on, or whose changes leave
  // every output the same (another rule or the generator does the same
  // thing), has no effect on this snapshot.
  const unusedRules = []
  rules.forEach((rule, index) => {
    const changed = firedBy.get(rule)
    if (!changed) {
      unusedRules.push({ index, rule, reason: 'changes no text in this snapshot' })
      return
    }
    const without = { ...textTransformations, replacements: rules.filter(r => r !== rule) }
    if (changed.every(item => item.renderFn(without) === item.output)) {
      unusedRules.push({ index, rule, reason: 'changes text, but every output is the same without it' })
    }
  })

  // How many texts of each kind were checked ("section" counts every
  // ALL-CAPS section), so coverage does not have to be read off violations.
  const scopes = {}
  for (const item of items) {
    const kind = item.scope.startsWith('section ') ? 'section' : item.scope
    scopes[kind] = (scopes[kind] || 0) + 1
  }

  return { checked: items.length, scopes, violations, excepted, unusedExceptions, unusedRules }
}

/**
 * Render every generated page and check the whole page: table, list, and
 * header problems only show up there.
 * @param {string|string[]} dirs - Directories holding generated .adoc pages
 * @returns {{checked: number, violations: Array}}
 */
function checkPages(dirs) {
  const files = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.name.endsWith('.adoc')) files.push({ root: dir, file: p })
    }
  }
  for (const dir of [].concat(dirs).filter(d => d && fs.existsSync(d))) {
    const before = files.length
    walk(dir)
    for (let i = before; i < files.length; i++) files[i].root = dir
  }

  const violations = []
  for (const { root, file } of files) {
    const page = path.relative(path.dirname(root), file)
    const adoc = fs.readFileSync(file, 'utf8')
    for (const v of checkPage(adoc)) violations.push({ page, ...v })
  }
  return { checked: files.length, violations }
}

/**
 * Check one rendered page.
 * @param {string} adoc - Page source
 * @returns {Array<{invariant: string, reason: string, line?: number}>}
 */
function checkPage(adoc) {
  const violations = []
  const { html, messages, doc } = renderLogged(adoc)
  for (const msg of messages) {
    violations.push({ invariant: 'render-log', line: msg.line, reason: `Asciidoctor ${msg.severity}: ${msg.text}` })
  }
  // A list Asciidoctor did not see as one renders as a paragraph that still
  // holds its markers.
  for (const p of html.match(/<p>[\s\S]*?<\/p>/g) || []) {
    const text = decodeAll(p.replace(/<[^>]+>/g, ''))
    const marker = text.match(/(?:^|\n)[ \t]*((?:[-*\u2022]|\d+[.)])[ \t]+\S.{0,40})/)
    if (marker) violations.push({ invariant: 'paragraph-list', reason: `paragraph holds a list marker: "${marker[1]}"` })
  }
  // A backtick outside code is a span Asciidoctor could not render.
  const prose = html
    .replace(/<pre\b[\s\S]*?<\/pre>/g, '')
    .replace(/<code>[\s\S]*?<\/code>/g, '')
    .replace(/<[^>]+>/g, '')
  for (const stray of prose.match(/\S*`\S*/g) || []) {
    violations.push({ invariant: 'stray-backtick', reason: `backtick outside code: "${decodeAll(stray)}"` })
  }
  // The description attribute becomes the page's meta description and the
  // search snippet: bold or a literal passthrough there prints its markup.
  const description = doc.getAttribute('description')
  if (description && /<strong>|<em>|<code>\+|\+<\/code>|`/.test(description)) {
    violations.push({ invariant: 'description-attribute', reason: `description attribute holds markup: "${description.slice(0, 120)}"` })
  }
  return violations
}

/**
 * Likely typos in the raw help text, for the PR summary. They are fixed in
 * the rpk source (redpanda-data/streaming-enterprise), not here, so they
 * never fail the check.
 * @param {Object} tree - Command tree (raw_tree)
 * @returns {Array<{command: string, flag?: string, kind: string, text: string}>}
 */
function findHelpTextTypos(tree) {
  const found = []
  const scan = (command, flag, text) => {
    // Command lines and column-aligned rows (tables, sample output) are not
    // prose. Other indented lines are list and paragraph continuations, so
    // they are scanned.
    const prose = (text || '').split('\n')
      .map(l => /^[ \t]+(?:rpk\s|\$\s|--)/.test(l) || /\S[ \t]{2,}\S/.test(l) ? '\u0006' : l)
      .join('\n')
    // "the the", "from from". An ALL-CAPS section header followed by its
    // first word ("TOPICS\nTopics can...") and a hyphenated name before a
    // word ("<server>-code Code MCP") are not doubled words.
    const doubled = /(?<![\w-])([A-Za-z]{2,})\s+\1\b/gi
    let m
    while ((m = doubled.exec(prose))) {
      if (m[1].length > 1 && m[1] === m[1].toUpperCase() && m[1] !== m[0].slice(-m[1].length)) continue
      found.push({ command, flag, kind: 'doubled word', text: excerpt(prose, m.index, m[0].length) })
    }
    // An en or em dash where a flag's "--" was meant ("run with –verbose").
    const dash = /(^|[\s(])[\u2013\u2014]([a-z][\w-]*)/g
    while ((m = dash.exec(prose))) {
      found.push({ command, flag, kind: 'dash before a flag name', text: excerpt(prose, m.index + m[1].length, m[0].length - m[1].length) })
    }
  }
  for (const { path: commandPath, command } of flattenCommands(tree)) {
    scan(commandPath, undefined, command.description)
    scan(commandPath, undefined, command.examples)
    for (const flag of command.flags || []) scan(commandPath, `--${flag.name}`, flag.description)
  }
  for (const flag of tree.global_flags || []) scan('rpk', `--${flag.name}`, flag.description)
  return found
}

function excerpt(text, index, length) {
  const from = Math.max(0, index - 30)
  return text.slice(from, index + length + 30).replace(/[\s\u0006]+/g, ' ').trim()
}

function where(v) {
  if (v.page) return v.page
  return [v.command, v.flag, v.scope && v.scope !== 'description' && v.scope !== 'flag' ? `[${v.scope}]` : null].filter(Boolean).join(' ')
}

/** One line per violation: where, invariant, reason, source, output. */
function formatViolation(v) {
  if (v.page) return `${v.page}${v.line ? `:${v.line}` : ''} | ${v.invariant} | ${v.reason}`
  return `${where(v)} | ${v.invariant} | ${v.reason} | source: ${JSON.stringify(v.source)} | output: ${JSON.stringify(v.output)}`
}

function formatUnusedException(e) {
  const at = [e.command, e.flag, e.scope ? `[${e.scope}]` : null].filter(Boolean).join(' ')
  return `${at} | unused-exception | outputCheckExceptions entry matches no violation, remove it (reason: ${e.reason})`
}

function formatUnusedRule(r) {
  return `textTransformations.replacements[${r.index}] | unused-rule | ${r.reason}: ${r.rule.description || r.rule.pattern}`
}

/** Report lines that fail the check, for a checkTree (and checkPages) result. */
function reportLines(result, pages) {
  return [
    ...result.violations.map(formatViolation),
    ...result.unusedExceptions.map(formatUnusedException),
    ...(pages ? pages.violations.map(formatViolation) : [])
  ]
}

/** Advisory lines that never fail the check. */
function advisoryLines(result) {
  return (result.unusedRules || []).map(formatUnusedRule)
}

/**
 * A stable key per violation, for a test that tracks the known ones: the
 * place and the invariant, not the reason text.
 */
function violationKey(v) {
  return `${where(v)} | ${v.invariant}`
}

/**
 * Check a tree as part of a generation run: print each violation, write
 * them to reportPath when one is given (an empty file when there are none,
 * so a CI step can test it with -s), and return whether the check passed.
 * @param {Object} tree - The command tree the run generated from
 * @param {Object} [overrides] - Parsed rpk-overrides.json
 * @param {string} [reportPath] - File to write the violation lines to
 * @param {Object} [options]
 * @param {string[]} [options.pageDirs] - Directories of generated pages to render and check
 * @returns {{passed: boolean, lines: string[], checked: number}}
 */
function runOutputCheck(tree, overrides, reportPath, options = {}) {
  const result = checkTree(tree, overrides)
  const pages = options.pageDirs ? checkPages(options.pageDirs) : null
  const lines = reportLines(result, pages)
  const advisories = advisoryLines(result)
  console.log(`\nOutput check: ${result.checked} texts, ${pages ? `${pages.checked} pages, ` : ''}${result.violations.length + (pages ? pages.violations.length : 0)} violation(s), ${result.excepted.length} excepted, ${result.unusedRules.length} rule(s) with no effect`)
  for (const line of lines) console.error(`  ${line}`)
  for (const line of advisories) console.log(`  ${line}`)
  if (reportPath) {
    fs.writeFileSync(reportPath, lines.length ? lines.join('\n') + '\n' : '', 'utf8')
  }
  return { passed: lines.length === 0, lines, advisories, checked: result.checked }
}

/**
 * Generate every page for a snapshot into a temporary directory, the way
 * the handler does, and return the page directories.
 */
async function generatePagesForCheck(snapshot, overrides) {
  const { generateRpkDocs } = require('./generate-rpk-docs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-check-output-'))
  const log = console.log
  const warn = console.warn
  console.log = () => {}
  console.warn = () => {}
  try {
    await generateRpkDocs({
      tree: snapshot.raw_tree || snapshot.tree,
      overrides,
      outputDir: path.join(dir, 'pages', 'rpk'),
      cloudSecretDir: path.join(dir, 'cloud'),
      envPartialDir: path.join(dir, 'partials'),
      rpkVersion: snapshot.rpk_version,
      pluginVersions: snapshot.plugin_versions || {}
    })
  } finally {
    console.log = log
    console.warn = warn
  }
  return { dir, pageDirs: [path.join(dir, 'pages', 'rpk'), path.join(dir, 'cloud')] }
}

async function main(argv) {
  const args = { pages: [] }
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--snapshot' || argv[i] === '--overrides') args[argv[i].slice(2)] = argv[++i]
    else if (argv[i] === '--pages') args.pages.push(argv[++i])
    else if (argv[i] === '--render-pages') args.renderPages = true
    else if (argv[i] === '--help' || argv[i] === '-h') args.help = true
    else throw new Error(`Unknown argument: ${argv[i]}`)
  }
  if (args.help || !args.snapshot) {
    console.log('Usage: check-output.js --snapshot <rpk-vX.json> [--overrides <rpk-overrides.json>] [--pages <dir>... | --render-pages]')
    console.log('  --pages <dir>     also render and check the .adoc pages under dir (repeatable)')
    console.log('  --render-pages    generate every page from the snapshot into a temporary directory and check them')
    return args.help ? 0 : 2
  }
  const snapshot = JSON.parse(fs.readFileSync(path.resolve(args.snapshot), 'utf8'))
  const overrides = args.overrides ? JSON.parse(fs.readFileSync(path.resolve(args.overrides), 'utf8')) : null
  const warn = console.warn
  console.warn = () => {}
  let result
  try {
    result = checkTree(snapshot.raw_tree || snapshot.tree, overrides)
  } finally {
    console.warn = warn
  }
  let pageDirs = args.pages.length ? args.pages : null
  let generated = null
  if (args.renderPages) {
    generated = await generatePagesForCheck(snapshot, overrides)
    pageDirs = generated.pageDirs
  }
  const pages = pageDirs ? checkPages(pageDirs) : null
  if (generated) fs.rmSync(generated.dir, { recursive: true, force: true })
  const lines = reportLines(result, pages)
  for (const line of lines) console.log(line)
  for (const line of advisoryLines(result)) console.log(`advisory: ${line}`)
  console.error(`rpk output check: ${result.checked} texts, ${pages ? `${pages.checked} pages, ` : ''}${result.violations.length} text violation(s), ${pages ? pages.violations.length : 0} page violation(s), ${result.excepted.length} excepted, ${result.unusedExceptions.length} unused exception(s), ${result.unusedRules.length} rule(s) with no effect (advisory)`)
  return lines.length > 0 ? 1 : 0
}

if (require.main === module) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code }, err => {
    console.error(`Error: ${err.message}`)
    process.exitCode = 2
  })
}

module.exports = {
  checkDescription,
  checkBlockLanguages,
  checkCellShape,
  checkFlagRows,
  checkTree,
  checkPage,
  checkPages,
  findHelpTextTypos,
  generatePagesForCheck,
  reportLines,
  advisoryLines,
  violationKey,
  formatViolation,
  runOutputCheck,
  renderedText,
  normalizeWords,
  main
}
