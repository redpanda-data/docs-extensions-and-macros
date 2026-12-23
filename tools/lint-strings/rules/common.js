'use strict'

const { STANDARD } = require('../standards')
// The code-token patterns and the prose mask are shared with the
// generators that format CLI help text (extension-utils/inline-code.js), so
// the lint rule and the formatter always agree on what a code token is.
const { CODE_TOKEN_PATTERNS, maskNonProse } = require('../../../extension-utils/inline-code')

/**
 * Rules that apply to every doc-string surface.
 *
 * Rule shape follows tools/rpk-docs/validate-output.js VALIDATION_RULES:
 * { name, description, severity, check(decl) -> issues[] }.
 * `decl` is the declaration object documented in ../engine.js.
 */

/**
 * Jargon that ships verbatim to docs.redpanda.com but means nothing to users
 * unless expanded. Matched on word boundaries (underscores count as word
 * characters, so `archival_meta_stm` does not trip the `stm` entry).
 */
const JARGON_TERMS = ['NTP', 'seastar', 'nullopt', 'stm', 'smp']

/**
 * Tokenize a name or description for tautology comparison: strip `_`/`-`,
 * case-fold, split on non-alphanumerics.
 */
function tokenize (text) {
  return String(text)
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
}

/**
 * Two tokens "match" when one is a prefix of the other (so `id` matches
 * `identifier`), with a 2-character minimum to avoid single-letter noise.
 */
function tokensMatch (a, b) {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a]
  return short.length >= 2 && long.startsWith(short)
}

/**
 * True when the normalized description is just the normalized name:
 * same token count, and every description token pairs with a distinct name
 * token (any order, prefix-tolerant).
 */
function isNameEcho (name, description) {
  const nameTokens = tokenize(name)
  const descTokens = tokenize(description.replace(/[.!?]\s*$/, ''))
  if (nameTokens.length === 0 || descTokens.length !== nameTokens.length) return false

  const used = new Array(nameTokens.length).fill(false)
  for (const descToken of descTokens) {
    const idx = nameTokens.findIndex((nameToken, i) => !used[i] && tokensMatch(descToken, nameToken))
    if (idx === -1) return false
    used[idx] = true
  }
  return true
}

/**
 * Code-ish tokens in a description that are not inside inline code.
 * Exported for tests and for the surfaces that scope the rule differently.
 */
function findBareCodeTokens (text, name = null) {
  return scanBareCodeTokens(text, name).map(({ token, kind }) => ({ token, kind }))
}

/**
 * findBareCodeTokens with the offset of every bare occurrence of each token
 * (`indices`), so diff mode can tell which occurrences a PR changed.
 */
function scanBareCodeTokens (text, name = null) {
  const masked = maskNonProse(String(text || ''))
  const found = []
  const byToken = new Map()
  for (const { id, re } of CODE_TOKEN_PATTERNS) {
    re.lastIndex = 0
    let match
    while ((match = re.exec(masked)) !== null) {
      const token = match[0]
      // The declaration's own name restating itself is name-echo's finding,
      // not a markup one.
      if (name && token === name) continue
      if (byToken.has(token)) {
        const entry = byToken.get(token)
        if (!entry.indices.includes(match.index)) entry.indices.push(match.index)
        continue
      }
      const entry = { token, kind: id, indices: [match.index] }
      byToken.set(token, entry)
      found.push(entry)
    }
  }
  return found
}

/**
 * Offsets of every match of a global regex in `text`, as issue.at entries
 * (see ../locate.js). `group` names a capture group to skip over, for
 * patterns that match a boundary character before the text itself.
 */
function offsetsOf (text, re, group = null) {
  const at = []
  re.lastIndex = 0
  let match
  while ((match = re.exec(text)) !== null) {
    const skip = group != null ? (match[group] || '').length : 0
    at.push({ index: match.index + skip, length: match[0].length - skip })
    if (match[0].length === 0) re.lastIndex++
  }
  return at
}

/**
 * Where a sentence that findLongSentences reported sits in the original
 * text. Its words are matched in order across any whitespace, line breaks
 * and indentation; a CODE or URL placeholder matches the span it replaced.
 * Null when the sentence cannot be found, which keeps the finding.
 */
function locateSentence (text, sentence) {
  const parts = sentence.split(/\s+/).filter(Boolean).map((word) =>
    word.split(/(CODE|URL)/).map((piece) =>
      piece === 'CODE' ? '(?:`[^`]*`|CODE)'
        : piece === 'URL' ? '\\S*?'
          : piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(''))
  if (parts.length === 0) return null
  const match = new RegExp(parts.join('\\s+')).exec(String(text || ''))
  return match ? { index: match.index, length: match[0].length } : null
}

/**
 * A short window of `text` around offset `at`, for messages that name the
 * occurrence a diff kept rather than the first one.
 */
function excerptAt (text, at, width = 60) {
  const start = Math.max(0, at - Math.floor(width / 2))
  const slice = text.slice(start, start + width)
  return `${start > 0 ? '...' : ''}${slice}${start + width < text.length ? '...' : ''}`
}

/**
 * A short window of `text` around the first occurrence of `needle`, for use in
 * rule messages so the writer can see the offending phrase in context.
 */
function excerpt (text, needle, width = 60) {
  const at = text.toLowerCase().indexOf(needle.toLowerCase())
  if (at === -1) return text.slice(0, width)
  const start = Math.max(0, at - Math.floor(width / 2))
  const slice = text.slice(start, start + width)
  return `${start > 0 ? '...' : ''}${slice}${start + width < text.length ? '...' : ''}`
}

/**
 * Word count above which a sentence is a finding. The writing standard asks
 * for about 25 words, and the model review judges the borderline cases; this
 * ceiling is set higher so the deterministic rule fires only on sentences no
 * reader would call short.
 */
const MAX_SENTENCE_WORDS = 30

/**
 * Sentences in a description longer than `max` words, as { sentence, words }.
 *
 * Paragraphs split on blank lines, and source line wraps inside a paragraph
 * are joined, because rpk `Long` text and clang-format-wrapped literals break
 * lines mid-sentence. Indented lines and list items are not prose sentences
 * (rpk-docs turns indented lines into code blocks), so each list item counts
 * on its own and indented lines are skipped. A paragraph that opens with a
 * `$ ` prompt is a shell transcript (some rpk `Long` text shows command
 * output unindented), so it is skipped too, and so are AsciiDoc listing,
 * literal, and table blocks (`----`, `....`, `|===`) and block attribute
 * lines (`[source,yaml]`, `[%header]`, `[#anchor]`), which connector
 * descriptions carry unindented. A backticked span or a URL counts as one
 * word, however many tokens it holds.
 */
function findLongSentences (text, max = MAX_SENTENCE_WORDS) {
  const long = []
  const prose = String(text || '')
    .replace(/^(-{4,}|\.{4,}|\|={3,})[ \t]*$[\s\S]*?^\1[ \t]*$/gm, '')
    .replace(/^\[[^\]\n]*\][ \t]*$/gm, '')
  for (const paragraph of prose.split(/\n\s*\n/)) {
    if (/^\s*\$ /.test(paragraph)) continue
    const segments = []
    let current = []
    for (const line of paragraph.split('\n')) {
      if (/^(?:\t| {2,})/.test(line)) continue
      if (/^\s*(?:[-*]|\d+\.)\s/.test(line) && current.length) {
        segments.push(current.join(' '))
        current = []
      }
      current.push(line.trim())
    }
    if (current.length) segments.push(current.join(' '))
    for (const segment of segments) {
      const masked = segment
        .replace(/`[^`]*`/g, 'CODE')
        // Keep the punctuation after a URL, so "https://)." still ends a
        // sentence.
        .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*?([).,;:!?]*)(?=\s|$)/gi, 'URL$1')
      // A closing quote or bracket may follow the full stop: `."` and `.)`
      // still end the sentence.
      for (const sentence of masked.split(/(?<=[.!?]["'”’)\]]*)\s+/)) {
        const words = sentence.split(/\s+/).filter((w) => /[A-Za-z0-9]/.test(w)).length
        if (words > max) long.push({ sentence: sentence.trim(), words })
      }
    }
  }
  return long
}

/**
 * Declaration kinds that are CLI help text, per surface: printed in the
 * terminal by cobra/pflag (rpk, operator) or urfave/cli (connect), so they
 * hold no backticks (cli-backtick). rpk Long is a Go raw string and cannot
 * hold a backtick unless it is concatenated in; it is covered all the same.
 */
const CLI_HELP_KINDS = Object.freeze({
  rpk: ['short', 'long', 'flag'],
  operator: ['flag', 'deprecation'],
  connect: ['cli-flag', 'cli-usage', 'cli-usage-text', 'cli-description']
})

// Kinds whose first backtick span the CLI turns into a value placeholder.
const PLACEHOLDER_KINDS = new Set(['flag', 'cli-flag'])

const CLI_HELP_LABEL = {
  short: 'Short',
  long: 'Long',
  flag: 'Flag usage',
  deprecation: 'Deprecation message',
  'cli-flag': 'Flag usage',
  'cli-usage': 'Command Usage',
  'cli-usage-text': 'Command UsageText',
  'cli-description': 'Command Description'
}

/**
 * The prose of a CLI help string, with indented lines blanked. In multi-line
 * help (rpk Long, a command Description) an indented line is a code sample,
 * which the generator publishes as a code block, so a backtick there is
 * part of the code (a Go struct tag), not markup.
 */
function cliHelpProse (text, kind) {
  const source = String(text || '')
  if (PLACEHOLDER_KINDS.has(kind) || kind === 'short' || kind === 'deprecation') return source
  return source.replace(/^(?:\t| {2,}).*$/gm, (line) => ' '.repeat(line.length))
}

const COMMON_RULES = [
  {
    name: 'empty-description',
    description: 'Declaration ships with no doc string at all',
    why: 'A declaration with no string publishes as a blank entry, so readers get a name and nothing about what it does.',
    standard: STANDARD.reviewingADiff,
    severity: 'error',
    tier: 'unclear',
    check: (decl) => {
      if (decl.string == null || decl.string.trim() === '') {
        return [{ message: 'Description is empty or missing. This ships as a blank entry on docs.redpanda.com.' }]
      }
      return []
    }
  },
  {
    name: 'starts-lowercase',
    description: 'Description starts with a lowercase letter',
    why: 'Published strings are sentences in sentence case, so one that opens in lowercase reads as a fragment or a typo on the page.',
    standard: STANDARD.qualityBar,
    severity: 'warning',
    tier: 'style',
    check: (decl) => {
      const text = (decl.string || '').trim()
      if (!text) return []
      // A description may legitimately open with a backticked literal
      // (for example, "`true` means ..."); only flag bare prose.
      if (text.startsWith('`')) return []
      const firstAlpha = text.match(/[A-Za-z]/)
      if (firstAlpha && firstAlpha.index === 0 && /[a-z]/.test(firstAlpha[0])) {
        // Mixed-case product spellings (gRPC, iOS, jsonPath) are correct as
        // written; only all-lowercase first words are capitalization drift.
        const firstWord = text.split(/\s/, 1)[0]
        if (/[A-Z]/.test(firstWord)) return []
        const lead = (decl.string || '').length - (decl.string || '').trimStart().length
        return [{ message: `Description starts with a lowercase letter: "${text.slice(0, 60)}"`, at: [{ index: lead, length: firstWord.length }] }]
      }
      return []
    }
  },
  {
    name: 'name-echo',
    description: 'Description merely restates the declared name (tautology)',
    why: 'A description that only restates the name tells readers nothing they could not already read from the name.',
    standard: STANDARD.qualityBar,
    severity: 'warning',
    tier: 'unclear',
    check: (decl) => {
      const text = (decl.string || '').trim()
      if (!text || !decl.name) return []
      if (isNameEcho(decl.name, text)) {
        return [{ message: `Description just restates the name "${decl.name}": "${text}". Say what it does, why, or what happens when it changes.` }]
      }
      return []
    }
  },
  {
    name: 'too-short',
    description: 'Description is under 20 characters',
    why: 'A string this short cannot say what the setting does, its unit, or what changes when you set it, so readers are left guessing.',
    standard: STANDARD.qualityBar,
    severity: 'warning',
    tier: 'unclear',
    check: (decl) => {
      const text = (decl.string || '').trim()
      if (!text) return [] // empty-description owns the empty case
      if (text.length < 20) {
        return [{ message: `Description is only ${text.length} characters: "${text}". Too short to explain behavior, units, or impact.` }]
      }
      return []
    }
  },
  {
    name: 'unexpanded-jargon',
    description: 'Internal jargon that ships to users unexpanded',
    why: 'Internal terms such as NTP, seastar or nullopt mean nothing to the operators who read the reference page.',
    standard: STANDARD.qualityBar,
    severity: 'warning',
    tier: 'unclear',
    check: (decl) => {
      const text = decl.string || ''
      if (!text) return []
      const issues = []
      for (const term of JARGON_TERMS) {
        const pattern = new RegExp(`\\b${term}\\b`, 'i')
        if (pattern.test(text)) {
          issues.push({
            message: `Contains internal jargon "${term}". Expand or replace it; users do not know this term.`,
            at: offsetsOf(text, new RegExp(`\\b${term}\\b`, 'gi'))
          })
        }
      }
      return issues
    }
  },
  {
    name: 'em-dash',
    description: 'Em dash in prose that ships to docs.redpanda.com',
    why: 'The docs style avoids em dashes, and this string is published as written, so a fix made in the generated page is undone at the next regeneration.',
    standard: STANDARD.styleFormatting,
    severity: 'warning',
    tier: 'style',
    check: (decl) => {
      const text = decl.string || ''
      if (!text.includes('\u2014')) return []
      // The docs style guide takes commas, parentheses or a sentence break
      // instead of em dashes. Reference docs generated from these strings pass
      // prose through unchanged, so an em dash here is published verbatim, and
      // correcting it in the generated partial is undone by the next
      // regeneration.
      const count = (text.match(/\u2014/g) || []).length
      const say = (n, at) => `Contains ${n} em dash${n === 1 ? '' : 'es'}. Use a comma, parentheses, or a separate sentence: "${at}"`
      return [{
        message: say(count, excerpt(text, '\u2014')),
        at: offsetsOf(text, /\u2014/g),
        messageFor: (kept) => say(kept.length, excerptAt(text, kept[0].index))
      }]
    }
  },
  {
    name: 'latin-abbreviation',
    description: 'Latin abbreviation instead of plain English',
    why: 'The docs word list replaces e.g. and i.e. with plain English, and this string is published as written, so the abbreviation reaches the page.',
    standard: STANDARD.doNotUseWords,
    severity: 'warning',
    tier: 'style',
    check: (decl) => {
      const text = decl.string || ''
      if (!text) return []
      const issues = []
      // "e.g." and "i.e." are both ruled out by the style guide's terminology
      // list. Match the abbreviation only, so "e.g" inside a longer token such
      // as a URL or an identifier is left alone.
      for (const [abbr, replacement] of [['e.g.', '"for example"'], ['i.e.', '"that is"']]) {
        // Boundaries on both sides: the abbreviation must not be part of a
        // longer token, so a host or identifier that happens to contain it
        // (https://e.g.example/path) is left alone.
        const pattern = new RegExp(`(^|[^\\w.])${abbr.replace(/\./g, '\\.')}(?=$|[^\\w])`, 'i')
        if (pattern.test(text)) {
          const say = (at) => `Uses "${abbr}". Write ${replacement} instead: "${at}"`
          issues.push({
            message: say(excerpt(text, abbr)),
            at: offsetsOf(text, new RegExp(pattern.source, 'gi'), 1),
            messageFor: (kept) => say(excerptAt(text, kept[0].index))
          })
        }
      }
      return issues
    }
  },
  {
    name: 'long-sentence',
    description: `Sentence longer than ${MAX_SENTENCE_WORDS} words`,
    why: 'A sentence this long usually carries more than one idea, so readers have to read it twice to follow it.',
    standard: STANDARD.qualityBar,
    severity: 'warning',
    tier: 'style',
    check: (decl) => {
      // The standard asks for one idea per sentence. A sentence this long
      // usually chains clauses a reader has to parse twice.
      return findLongSentences(decl.string).map(({ sentence, words }) => {
        const where = locateSentence(decl.string, sentence)
        return {
          message: `Sentence has ${words} words. Split it into shorter sentences with one idea each: "${sentence.slice(0, 80)}${sentence.length > 80 ? '...' : ''}"`,
          ...(where ? { at: [where] } : {})
        }
      })
    }
  },
  {
    name: 'unbalanced-backticks',
    description: 'Odd number of backticks ships broken markup',
    why: 'An odd number of backticks leaves an inline code span open, so the rest of the string renders as broken monospace.',
    standard: STANDARD.qualityBar,
    severity: 'error',
    tier: 'unclear',
    check: (decl) => {
      const text = decl.string || ''
      const count = (text.match(/`/g) || []).length
      if (count % 2 !== 0) {
        return [{ message: `Unbalanced backticks (${count} found). The rendered page ships broken monospace markup.` }]
      }
      return []
    }
  },
  {
    name: 'missing-inline-code',
    description: 'Code value or field name in prose without inline code',
    why: 'Without inline code, a property name, flag or path reads as ordinary prose, so readers cannot tell it is a value to type exactly.',
    standard: STANDARD.qualityBar,
    severity: 'warning',
    tier: 'style',
    check: (decl) => {
      // A plain-text string (convention.plain_text), such as a connect
      // ShortDescription, cannot hold inline code: backticks show literally.
      if (decl.convention && decl.convention.plain_text) return []
      // A surface whose generator formats some code values itself declares
      // which (convention.auto_inline_code); those are not findings there.
      const auto = (decl.convention && decl.convention.auto_inline_code) || null
      const bare = scanBareCodeTokens(decl.string, decl.name).filter((b) => !auto ||
        !((auto.kinds || []).includes(b.kind) ||
          (b.kind === 'path' && (auto.path_prefixes || []).some((prefix) => b.token.startsWith(prefix)))))
      if (bare.length === 0) return []
      const say = (tokens) => `Code values and field names belong in inline code: ${tokens.map((t) => `\`${t}\``).join(', ')}. Wrap each in backticks, which render as inline code in both AsciiDoc and Markdown.`
      return [{
        message: say(bare.map((b) => b.token)),
        // Every bare occurrence, so diff mode names only the tokens on lines
        // the PR changed.
        at: bare.flatMap((b) => b.indices.map((index) => ({ index, length: b.token.length, label: b.token }))),
        messageFor: (kept) => say([...new Set(kept.map((k) => k.label))])
      }]
    }
  }
]

/**
 * CLI help text holds no backticks. Not in COMMON_RULES: the surfaces with
 * CLI help (rpk, operator, connect) add it to their own rules, and it checks
 * decl.meta.kind against CLI_HELP_KINDS.
 */
const CLI_BACKTICK_RULE = {
  name: 'cli-backtick',
  description: 'CLI help text contains no backticks',
  why: 'CLI help text is printed in the terminal, not rendered. pflag (rpk, the Redpanda Operator) and urfave/cli (Redpanda Connect) take the first backtick span of a flag usage string as the flag\'s value placeholder: --help prints that text after the flag name and drops the backticks, so a bool flag can show as "--metrics-secure false", a value the flag does not take. Command help prints backticks literally. Write code values bare: the docs generators put flags, snake_case names, paths and URLs in inline code.',
  standard: STANDARD.rpk,
  severity: 'error',
  tier: 'unclear',
  check: (decl) => {
    const kinds = CLI_HELP_KINDS[decl.surface]
    if (!kinds || !decl.meta || !kinds.includes(decl.meta.kind)) return []
    const text = cliHelpProse(decl.string, decl.meta.kind)
    const at = offsetsOf(text, /`[^`\n]*`?/g)
    if (at.length === 0) return []
    const first = text.slice(at[0].index, at[0].index + at[0].length)
    const what = CLI_HELP_LABEL[decl.meta.kind] || 'CLI help text'
    const placeholder = PLACEHOLDER_KINDS.has(decl.meta.kind)
      ? ' The CLI shows the first backtick span in --help as the flag\'s value placeholder.'
      : ' The CLI prints backticks literally.'
    return [{
      message: `${what} contains a backtick (${first}).${placeholder} Remove every backtick and write the value bare; the docs generator formats flags, snake_case names, paths and URLs as code.`,
      at
    }]
  }
}

module.exports = { COMMON_RULES, CLI_BACKTICK_RULE, CLI_HELP_KINDS, CODE_TOKEN_PATTERNS, JARGON_TERMS, MAX_SENTENCE_WORDS, isNameEcho, tokenize, findBareCodeTokens, scanBareCodeTokens, findLongSentences, locateSentence, maskNonProse }
