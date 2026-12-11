'use strict'

const Ajv2020 = require('ajv/dist/2020')
const fs = require('fs')
const path = require('path')
const { ValidationResult } = require('../../cli-utils/validation-result')

/**
 * Valid admonition locations for notes, warnings, tips, cautions, importants
 */
const VALID_ADMONITION_LOCATIONS = [
  'after_header',
  'after_description',
  'after_usage',
  'after_aliases',
  'after_flags',
  'after_examples',
  'before_see_also',
  'end'
]

/**
 * Valid platforms
 */
const VALID_PLATFORMS = ['linux', 'darwin', 'windows']

/**
 * Valid include/preservation locations
 */
const VALID_INCLUDE_LOCATIONS = [
  'after_header',
  'after_description',
  'after_usage',
  'after_aliases',
  'after_flags',
  'after_modifiers',
  'after_examples',
  'before_see_also',
  'end'
]

/**
 * Valid custom section positions
 */
const VALID_SECTION_POSITIONS = [
  'after_description',
  'after_usage',
  'after_flags',
  'after_examples',
  'before_see_also',
  'end'
]

/**
 * Normalize a command path (trim whitespace, collapse multiple spaces)
 * @param {string} cmdPath - Command path to normalize
 * @returns {string} Normalized command path
 */
function normalizeCommandPath(cmdPath) {
  if (!cmdPath || typeof cmdPath !== 'string') return ''
  return cmdPath.trim().replace(/\s+/g, ' ')
}

/**
 * Load and compile the JSON Schema for validation
 * @param {string} [overridesPath] - Path to the overrides file; the schema is
 *   looked up as a sibling (same directory) before falling back to the
 *   package-relative path.
 * @returns {Function} Compiled schema validator
 */
function loadSchemaValidator(overridesPath) {
  // Primary: look for the schema next to the overrides file (docs repo's docs-data/).
  if (overridesPath) {
    const siblingPath = path.join(path.dirname(path.resolve(overridesPath)), 'rpk-overrides.schema.json')
    if (fs.existsSync(siblingPath)) {
      const schema = JSON.parse(fs.readFileSync(siblingPath, 'utf8'))
      const ajv = new Ajv2020({ allErrors: true, verbose: true })
      return ajv.compile(schema)
    }
  }

  // Fallback: package-relative path (legacy / monorepo usage).
  const schemaPath = path.resolve(__dirname, '../../docs-data/rpk-overrides.schema.json')

  if (!fs.existsSync(schemaPath)) {
    throw new Error(`Schema file not found: ${schemaPath}`)
  }

  const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))
  const ajv = new Ajv2020({ allErrors: true, verbose: true })
  return ajv.compile(schema)
}

/**
 * Validate overrides against JSON Schema
 * @param {Object} overrides - Overrides object to validate
 * @param {string} [overridesPath] - Path to the overrides file (used to locate schema)
 * @returns {ValidationResult}
 */
function validateSchema(overrides, overridesPath) {
  const result = new ValidationResult()

  try {
    const validate = loadSchemaValidator(overridesPath)
    const valid = validate(overrides)

    if (!valid) {
      for (const error of validate.errors || []) {
        const path = error.instancePath || '/'
        const message = `${error.message}`
        result.addError(message, path)
      }
    }
  } catch (err) {
    result.addError(`Schema validation failed: ${err.message}`)
  }

  return result
}

/**
 * Validate command paths in overrides against actual command tree
 * @param {Object} overrides - Overrides object (resolved)
 * @param {Object} commandTree - rpk command tree
 * @returns {ValidationResult}
 */
function validateCommandPaths(overrides, commandTree) {
  const result = new ValidationResult()

  if (!overrides || !overrides.commands) return result
  if (!commandTree) {
    result.addWarning('No command tree provided, skipping command path validation')
    return result
  }

  // Flatten command tree to get all valid paths
  const validPaths = new Set()
  const flattenTree = (node, parentPath = '') => {
    const currentPath = parentPath ? `${parentPath} ${node.name}` : node.name
    validPaths.add(currentPath)
    if (node.commands && Array.isArray(node.commands)) {
      for (const child of node.commands) {
        flattenTree(child, currentPath)
      }
    }
  }
  flattenTree(commandTree)

  // Check each override command path
  for (const cmdPath of Object.keys(overrides.commands)) {
    const normalized = normalizeCommandPath(cmdPath)

    // Check for normalization issues
    if (normalized !== cmdPath) {
      result.addWarning(
        `Command path has irregular whitespace: "${cmdPath}"`,
        `commands["${cmdPath}"]`
      )
    }

    // Check if path exists in tree
    if (!validPaths.has(normalized)) {
      // Find similar paths for suggestion
      const similar = [...validPaths]
        .filter(p => {
          const parts = normalized.split(' ')
          const pParts = p.split(' ')
          return parts.some(part => pParts.includes(part))
        })
        .slice(0, 3)

      let message = `Unknown command path: "${cmdPath}"`
      if (similar.length > 0) {
        message += `\n    Did you mean one of: ${similar.join(', ')}?`
      }
      result.addError(message, `commands["${cmdPath}"]`)
    }
  }

  return result
}

/**
 * Map every command path in the tree to its node.
 * @param {Object} commandTree - rpk command tree (raw_tree)
 * @returns {Map<string, Object>}
 */
function indexCommandTree(commandTree) {
  const index = new Map()
  const walk = (node, parentPath = '') => {
    if (!node || !node.name) return
    const currentPath = parentPath ? `${parentPath} ${node.name}` : node.name
    index.set(currentPath, node)
    for (const child of node.commands || []) walk(child, currentPath)
  }
  walk(commandTree)
  return index
}

/**
 * Check every key under flags and excludeFlags against the flags the command
 * has in the tree. The generator matches flag overrides by name and drops any
 * that match nothing, so a stale or invented key never reaches a page.
 * The root command's flags are rendered from global_flags, which overrides
 * never touch, so a flag override on "rpk" itself never applies either.
 * @param {Object} overrides - Overrides object (resolved)
 * @param {Object} commandTree - rpk command tree (raw_tree, before overrides)
 * @returns {ValidationResult}
 */
function validateFlagNames(overrides, commandTree) {
  const result = new ValidationResult()
  if (!overrides || !overrides.commands || !commandTree) return result

  const index = indexCommandTree(commandTree)
  const rootName = commandTree.name

  for (const [cmdPath, cmdOverride] of Object.entries(overrides.commands)) {
    if (!cmdOverride || typeof cmdOverride !== 'object') continue
    const node = index.get(normalizeCommandPath(cmdPath))
    // Unknown command paths are reported by validateCommandPaths.
    if (!node) continue

    const known = new Set((node.flags || []).map(f => f.name))
    const isRoot = normalizeCommandPath(cmdPath) === rootName
    const unknown = (name) => {
      if (isRoot && (commandTree.global_flags || []).some(f => f.name === name)) {
        return `--${name} is a global flag. Global flags render from the rpk tree, and overrides never apply to them`
      }
      return `"${cmdPath}" has no --${name} flag in the rpk tree, so this override never applies`
    }

    for (const flagName of Object.keys(cmdOverride.flags || {})) {
      if (!known.has(flagName)) {
        result.addError(`Unknown flag override: ${unknown(flagName)}. Delete it.`, `commands["${cmdPath}"].flags["${flagName}"]`)
      }
    }
    for (const flagName of Array.isArray(cmdOverride.excludeFlags) ? cmdOverride.excludeFlags : []) {
      if (!known.has(flagName)) {
        result.addError(`Unknown excludeFlags entry: ${unknown(flagName)}. Delete it.`, `commands["${cmdPath}"].excludeFlags`)
      }
    }
  }

  return result
}

// Words and 6-grams for the duplicate-content check. Markup, punctuation, and
// case are ignored so AsciiDoc content compares with plain help text.
function contentWords(text) {
  return String(text || '').toLowerCase().replace(/[`*_]/g, '').replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(Boolean)
}

function sixGrams(words) {
  const grams = new Set()
  for (let i = 0; i + 6 <= words.length; i++) grams.add(words.slice(i, i + 6).join(' '))
  return grams
}

// Overlap above this share of an item's 6-grams means the item repeats help
// text that still renders on the page.
const DUPLICATE_CONTENT_THRESHOLD = 0.5
// Items shorter than this many 6-grams are too short to judge.
const MIN_GRAMS_FOR_DUPLICATE_CHECK = 5

/**
 * Pull enumerated values out of help text: parenthesized lists such as
 * "(json,yaml,text,wide,help)" or "(text, json)", and pipe lists such as
 * "table|wide|json". Every item must be a single token.
 * @param {string} text - Help text
 * @returns {string[]} Values, in order, without duplicates
 */
function extractEnumeratedValues(text) {
  const values = []
  const token = /^[A-Za-z0-9][\w.-]*$/
  const add = (items) => {
    const cleaned = items.map(v => v.trim().replace(/^`|`$/g, '')).filter(Boolean)
    if (cleaned.length >= 2 && cleaned.every(v => token.test(v))) {
      for (const v of cleaned) if (!values.includes(v)) values.push(v)
    }
  }
  const str = String(text || '')
  for (const m of str.matchAll(/\(([^()]+)\)/g)) {
    const inner = m[1].replace(/^(?:one of|values?|options?|supported values?)\s*:?\s*/i, '')
    if (/[,|]/.test(inner)) add(inner.split(/\s*[,|]\s*|\s+or\s+/))
  }
  for (const m of str.matchAll(/(?:^|[\s:])((?:[\w.-]+\|)+[\w.-]+)(?=$|[\s,.;)])/g)) {
    add(m[1].split('|'))
  }
  return values
}

/**
 * Checks that compare override content with the help text it sits on top of.
 * Each finding names an override that freezes, hides, or repeats help text:
 * - a flag or command description that renders exactly like the raw help
 *   (the upstream fix shipped; the override now only blocks future changes)
 * - a flag description that drops enumerated values the raw help lists
 * - a content section that repeats more than half of the help text still
 *   rendered on the same page
 * - an exclude item that names no section in the help text
 * - a _note that describes a description override the entry does not have
 * @param {Object} overrides - Overrides object (resolved)
 * @param {Object} commandTree - rpk command tree (raw_tree, before overrides)
 * @returns {ValidationResult}
 */
function validateOverrideContent(overrides, commandTree) {
  const result = new ValidationResult()
  if (!overrides || !overrides.commands || !commandTree) return result

  // Lazy: the generator is large and only these checks need its formatter.
  const gen = require('./generate-rpk-docs')
  const tt = overrides.textTransformations || null
  const index = indexCommandTree(commandTree)
  gen.registerKnownCommandPaths([...index.keys()])
  const render = (text, options) => gen.ensurePeriod(gen.formatDescription(text || '', tt, options))

  for (const [cmdPath, entry] of Object.entries(overrides.commands)) {
    if (!entry || typeof entry !== 'object') continue
    const context = `commands["${cmdPath}"]`
    const node = index.get(normalizeCommandPath(cmdPath))

    if (typeof entry._note === 'string' && /\bdescription override\b/i.test(entry._note) && !entry.description) {
      result.addError('_note describes a description override, but the entry has no description key. Fix the note or add the override.', `${context}._note`)
    }

    if (!node) continue

    // Flag descriptions.
    for (const [flagName, flagOverride] of Object.entries(entry.flags || {})) {
      const raw = (node.flags || []).find(f => f.name === flagName)
      if (!raw || !flagOverride || typeof flagOverride.description !== 'string') continue
      const where = `${context}.flags["${flagName}"].description`
      if (raw.description && render(flagOverride.description) === render(raw.description)) {
        result.addError(
          `Redundant flag override: --${flagName} renders exactly like the rpk help. Delete the description${flagOverride.upstream_ref ? ' and its upstream_ref' : ''} so the page follows the help text.`,
          where
        )
        continue
      }
      const said = flagOverride.description.toLowerCase()
      const escape = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const missing = extractEnumeratedValues(raw.description)
        .filter(v => !new RegExp(`(^|[^\\w.-])${escape(v.toLowerCase())}($|[^\\w-])`).test(said))
      if (missing.length > 0) {
        result.addError(
          `Flag override for --${flagName} leaves out values the rpk help lists: ${missing.join(', ')}. Add them, or delete the override.`,
          where
        )
      }
    }

    // Command description.
    const rawParsed = gen.parseDescriptionSections(node.description || '')
    if (typeof entry.description === 'string' && !entry.appendToDescription) {
      const overrideParsed = gen.parseDescriptionSections(entry.description)
      const options = { tableHeaders: entry.tableHeaders }
      if (Object.keys(overrideParsed.sections).length === 0 && rawParsed.mainDescription &&
          render(overrideParsed.mainDescription, options) === render(rawParsed.mainDescription, options)) {
        result.addError(
          `Redundant description override: it renders exactly like the rpk help. Delete the description${entry.upstream_ref ? ' and its upstream_ref' : ''} so the page follows the help text.`,
          `${context}.description`
        )
      }
    }

    // Content items against the help text that still renders on the page.
    const content = Array.isArray(entry.content) ? entry.content : []
    if (content.length === 0) continue
    const sourceSections = { ...rawParsed.sections }
    if (node.examples && !sourceSections.EXAMPLES) sourceSections.EXAMPLES = node.examples
    const claimed = new Set()
    content.forEach((item, i) => {
      if (!item || item.type !== 'section' || !item.id) return
      const key = gen.findSourceSectionKey(sourceSections, item.id)
      if (key) claimed.add(key)
      else if (item.exclude === true) {
        result.addError(
          `Content item excludes section "${item.id}", but the rpk help has no such section. Delete the item.`,
          `${context}.content[${i}]`
        )
      }
    })
    const rendered = []
    if (typeof entry.description !== 'string') rendered.push(rawParsed.mainDescription)
    for (const [name, body] of Object.entries(sourceSections)) {
      if (!claimed.has(name)) rendered.push(body)
    }
    const sourceGrams = sixGrams(contentWords(rendered.join('\n')))
    if (sourceGrams.size === 0) continue
    content.forEach((item, i) => {
      if (!item || item.exclude === true || typeof item.content !== 'string') return
      const grams = sixGrams(contentWords(item.content))
      if (grams.size < MIN_GRAMS_FOR_DUPLICATE_CHECK) return
      let shared = 0
      for (const g of grams) if (sourceGrams.has(g)) shared++
      const share = shared / grams.size
      if (share > DUPLICATE_CONTENT_THRESHOLD) {
        result.addError(
          `Content item "${item.id || item.title || item.type}" repeats help text that also renders on the page (${Math.round(share * 100)}% of its 6-word runs). ` +
          'Delete the item, or give it the id of the source section it replaces (or add {"type": "section", "id": "<SECTION>", "exclude": true}).',
          `${context}.content[${i}]`
        )
      }
    })
  }

  return result
}

/**
 * Unescape RFC 6901 JSON Pointer encoding
 * @param {string} segment - Path segment to unescape
 * @returns {string} Unescaped segment
 */
function unescapeRfc6901(segment) {
  // RFC 6901: ~1 → /, ~0 → ~ (order matters: ~1 first)
  return segment.replace(/~1/g, '/').replace(/~0/g, '~')
}

/**
 * Validate $ref and $refs references in overrides
 * @param {Object} overrides - Raw overrides object (before resolution)
 * @returns {ValidationResult}
 */
function validateReferences(overrides) {
  const result = new ValidationResult()

  if (!overrides) return result

  // Track visited refs for cycle detection
  const checkRef = (ref, context, visited = new Set()) => {
    if (!ref || typeof ref !== 'string') {
      result.addError(`Invalid $ref value: ${ref}`, context)
      return
    }

    // Validate ref format
    if (!ref.startsWith('#/')) {
      result.addError(
        `Invalid $ref format: "${ref}" (must start with #/)`,
        context
      )
      return
    }

    // Check for cycles
    if (visited.has(ref)) {
      result.addError(
        `Circular reference detected: "${ref}"`,
        context
      )
      return
    }

    // Resolve the reference with RFC 6901 unescaping
    const refPath = ref.replace(/^#\//, '').split('/').map(unescapeRfc6901)
    let resolved = overrides
    for (const part of refPath) {
      if (resolved && typeof resolved === 'object') {
        resolved = resolved[part]
      } else {
        resolved = undefined
        break
      }
    }

    if (resolved === undefined) {
      result.addError(
        `Cannot resolve $ref: "${ref}" - path does not exist`,
        context
      )
      return
    }

    // Check for nested references (cycle detection)
    const newVisited = new Set(visited)
    newVisited.add(ref)
    checkObjectForRefs(resolved, `${context} -> ${ref}`, newVisited)
  }

  // Check object for $ref/$refs with cycle tracking
  const checkObjectForRefs = (obj, context = '', visited = new Set()) => {
    if (!obj || typeof obj !== 'object') return
    if (Array.isArray(obj)) {
      obj.forEach((item, i) => checkObjectForRefs(item, `${context}[${i}]`, visited))
      return
    }

    if (obj.$ref) {
      checkRef(obj.$ref, context, visited)
    }
    if (obj.$refs) {
      // A command-level $refs never applied anything: the generator merged
      // the definitions at the top level of the command entry, where
      // nothing reads them. The generator no longer merges it at all.
      result.addError(
        '$refs is not supported and applies nothing. Delete it, and delete any definition that only $refs pointed to.',
        context ? `${context}.$refs` : '$refs'
      )
    }

    for (const [key, value] of Object.entries(obj)) {
      if (key !== '$ref' && key !== '$refs') {
        checkObjectForRefs(value, context ? `${context}.${key}` : key, visited)
      }
    }
  }

  checkObjectForRefs(overrides)

  // A definition nothing points at with $ref is dead text.
  if (overrides.definitions && typeof overrides.definitions === 'object') {
    const json = JSON.stringify(overrides)
    for (const name of Object.keys(overrides.definitions)) {
      const pointer = `#/definitions/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`
      const reached = json.includes(`"$ref":${JSON.stringify(pointer)}`) ||
        json.includes(`"$ref":"${pointer}/`)
      if (!reached) {
        result.addError(
          `Definition "${name}" is not reached by any $ref, so it applies nothing. Delete it.`,
          `definitions["${name}"]`
        )
      }
    }
  }

  return result
}

/**
 * Validate admonition locations
 * @param {Object} commandOverride - Single command override object
 * @param {string} context - Context for error messages
 * @returns {ValidationResult}
 */
function validateAdmonitionLocations(commandOverride, context) {
  const result = new ValidationResult()

  const admonitionTypes = ['notes', 'warnings', 'tips', 'cautions', 'importants']

  for (const type of admonitionTypes) {
    if (commandOverride[type]) {
      for (const location of Object.keys(commandOverride[type])) {
        if (!VALID_ADMONITION_LOCATIONS.includes(location)) {
          result.addError(
            `Invalid ${type} location: "${location}"`,
            `${context}.${type}.${location}`
          )
          result.addWarning(
            `Valid locations are: ${VALID_ADMONITION_LOCATIONS.join(', ')}`
          )
        }
      }
    }
  }

  return result
}

/**
 * Validate include locations
 * @param {Object} commandOverride - Single command override object
 * @param {string} context - Context for error messages
 * @returns {ValidationResult}
 */
function validateIncludeLocations(commandOverride, context) {
  const result = new ValidationResult()

  if (commandOverride.includes) {
    for (const location of Object.keys(commandOverride.includes)) {
      if (!VALID_INCLUDE_LOCATIONS.includes(location)) {
        result.addError(
          `Invalid include location: "${location}"`,
          `${context}.includes.${location}`
        )
        result.addWarning(
          `Valid locations are: ${VALID_INCLUDE_LOCATIONS.join(', ')}`
        )
      }
    }
  }

  // Check cloudContent and selfHostedContent
  for (const contentType of ['cloudContent', 'selfHostedContent']) {
    if (commandOverride[contentType]) {
      for (const location of Object.keys(commandOverride[contentType])) {
        if (!VALID_INCLUDE_LOCATIONS.includes(location)) {
          result.addError(
            `Invalid ${contentType} location: "${location}"`,
            `${context}.${contentType}.${location}`
          )
        }
      }
    }
  }

  return result
}

/**
 * Validate custom section positions
 * @param {Object} commandOverride - Single command override object
 * @param {string} context - Context for error messages
 * @returns {ValidationResult}
 */
function validateCustomSectionPositions(commandOverride, context) {
  const result = new ValidationResult()

  if (commandOverride.customSections) {
    for (const [name, section] of Object.entries(commandOverride.customSections)) {
      if (section.position && !VALID_SECTION_POSITIONS.includes(section.position)) {
        result.addError(
          `Invalid custom section position: "${section.position}"`,
          `${context}.customSections.${name}.position`
        )
        result.addWarning(
          `Valid positions are: ${VALID_SECTION_POSITIONS.join(', ')}`
        )
      }
    }
  }

  return result
}

/**
 * Validate platform values
 * @param {Object} commandOverride - Single command override object
 * @param {string} context - Context for error messages
 * @returns {ValidationResult}
 */
function validatePlatforms(commandOverride, context) {
  const result = new ValidationResult()

  if (commandOverride.platforms) {
    for (const platform of commandOverride.platforms) {
      if (!VALID_PLATFORMS.includes(platform)) {
        result.addError(
          `Invalid platform: "${platform}"`,
          `${context}.platforms`
        )
        result.addWarning(
          `Valid platforms are: ${VALID_PLATFORMS.join(', ')}`
        )
      }
    }
  }

  return result
}

/**
 * Validate flag overrides
 * @param {Object} commandOverride - Single command override object
 * @param {string} context - Context for error messages
 * @returns {ValidationResult}
 */
function validateFlags(commandOverride, context) {
  const result = new ValidationResult()

  // cloudOnly and selfHostedOnly are mutually exclusive: setting both wraps
  // the row in an ifdef::env-cloud + ifndef::env-cloud pair that no build
  // can satisfy, so the row silently vanishes from BOTH sites.
  if (commandOverride.cloudOnly && commandOverride.selfHostedOnly) {
    result.addError(
      'cloudOnly and selfHostedOnly are both set: the command row is unsatisfiable and disappears from every build. Set at most one.',
      context
    )
  }

  if (commandOverride.flags) {
    for (const [flagName, flagOverride] of Object.entries(commandOverride.flags)) {
      if (flagOverride.cloudOnly && flagOverride.selfHostedOnly) {
        result.addError(
          `cloudOnly and selfHostedOnly are both set on flag "${flagName}": the flag row is unsatisfiable and disappears from every build. Set at most one.`,
          `${context}.flags.${flagName}`
        )
      }
      // Validate flag name format
      // Plugin flags can be dotted (openai-config.api-key-ref) or use
      // underscores; whether the flag exists is checked against the tree.
      if (!flagName.match(/^[a-zA-Z][-a-zA-Z0-9._]*$/)) {
        result.addWarning(
          `Unusual flag name format: "${flagName}"`,
          `${context}.flags.${flagName}`
        )
      }

      // Validate type if specified
      if (flagOverride.type) {
        const validTypes = ['bool', 'string', 'int', 'int32', 'int64', 'uint', 'uint32',
                           'uint64', 'float', 'float32', 'float64', 'duration',
                           'stringSlice', 'stringArray', 'intSlice', '-']
        if (!validTypes.includes(flagOverride.type)) {
          result.addWarning(
            `Unusual flag type: "${flagOverride.type}" for flag "${flagName}"`,
            `${context}.flags.${flagName}.type`
          )
        }
      }
    }
  }

  return result
}

/**
 * Validate description content (check for common issues)
 * @param {Object} commandOverride - Single command override object
 * @param {string} context - Context for error messages
 * @returns {ValidationResult}
 */
function validateDescriptions(commandOverride, context) {
  const result = new ValidationResult()

  const checkDescription = (desc, descContext) => {
    if (!desc || typeof desc !== 'string') return

    // Check for HTML entities that should have been decoded
    if (desc.match(/&#x[0-9a-fA-F]+;|&#\d+;|&[a-z]+;/)) {
      result.addWarning(
        `Description may contain unescaped HTML entities`,
        descContext
      )
    }

    // Check for common AsciiDoc syntax issues
    if (desc.includes('[') && !desc.includes(']')) {
      result.addWarning(
        `Possible unclosed bracket in description`,
        descContext
      )
    }

    // Check for very long single-line descriptions (might need wrapping)
    if (desc.length > 500 && !desc.includes('\n')) {
      result.addWarning(
        `Very long description (${desc.length} chars) without line breaks`,
        descContext
      )
    }
  }

  if (commandOverride.description) {
    checkDescription(commandOverride.description, `${context}.description`)
  }
  if (commandOverride.appendToDescription) {
    checkDescription(commandOverride.appendToDescription, `${context}.appendToDescription`)
  }

  return result
}

/**
 * Run all validations on an overrides object
 * @param {Object} overrides - Overrides object to validate
 * @param {Object} [commandTree] - Optional command tree for path validation
 * @returns {ValidationResult}
 */
function validateOverrides(overrides, commandTree = null, overridesPath = null) {
  const result = new ValidationResult()

  if (!overrides || typeof overrides !== 'object') {
    result.addError('Overrides must be a non-null object')
    return result
  }

  // 1. Schema validation
  result.merge(validateSchema(overrides, overridesPath))

  // 2. Reference validation
  result.merge(validateReferences(overrides))

  // 3. Checks against the tree (if provided): command paths, flag names,
  // and override content compared with the help text it sits on
  if (commandTree) {
    result.merge(validateCommandPaths(overrides, commandTree))
    const { resolveReferences } = require('./generate-rpk-docs')
    const resolved = resolveReferences(overrides, overrides)
    result.merge(validateFlagNames(resolved, commandTree))
    result.merge(validateOverrideContent(resolved, commandTree))
  }

  // 4. Per-command validations
  if (overrides.commands) {
    for (const [cmdPath, cmdOverride] of Object.entries(overrides.commands)) {
      const context = `commands["${cmdPath}"]`

      result.merge(validateAdmonitionLocations(cmdOverride, context))
      result.merge(validateIncludeLocations(cmdOverride, context))
      result.merge(validateCustomSectionPositions(cmdOverride, context))
      result.merge(validatePlatforms(cmdOverride, context))
      result.merge(validateFlags(cmdOverride, context))
      result.merge(validateDescriptions(cmdOverride, context))
    }
  }

  return result
}

/**
 * Load and validate overrides file
 * @param {string} overridesPath - Path to overrides JSON file
 * @param {Object} [commandTree] - Optional command tree for path validation
 * @returns {{ overrides: Object|null, validation: ValidationResult }}
 */
function loadAndValidateOverrides(overridesPath, commandTree = null) {
  const validation = new ValidationResult()

  if (!overridesPath) {
    return { overrides: null, validation }
  }

  if (!fs.existsSync(overridesPath)) {
    validation.addWarning(`Overrides file not found: ${overridesPath}`)
    return { overrides: null, validation }
  }

  // Parse JSON
  let overrides
  try {
    const content = fs.readFileSync(overridesPath, 'utf8')
    overrides = JSON.parse(content)
  } catch (err) {
    validation.addError(`Failed to parse overrides JSON: ${err.message}`, overridesPath)
    return { overrides: null, validation }
  }

  // Run validations
  validation.merge(validateOverrides(overrides, commandTree, overridesPath))

  return { overrides, validation }
}

module.exports = {
  ValidationResult,
  normalizeCommandPath,
  loadSchemaValidator,
  validateSchema,
  validateCommandPaths,
  validateFlagNames,
  validateOverrideContent,
  extractEnumeratedValues,
  validateReferences,
  validateAdmonitionLocations,
  validateIncludeLocations,
  validateCustomSectionPositions,
  validatePlatforms,
  validateFlags,
  validateDescriptions,
  validateOverrides,
  loadAndValidateOverrides,
  unescapeRfc6901,
  VALID_ADMONITION_LOCATIONS,
  VALID_PLATFORMS,
  VALID_INCLUDE_LOCATIONS,
  VALID_SECTION_POSITIONS
}
