'use strict'

const fs = require('fs')
const path = require('path')
const handlebars = require('handlebars')
const helpers = require('./helpers')
const { formatInlineCode } = require('../../extension-utils/inline-code')

// Go's %q escapes for control characters
const GO_CONTROL_ESCAPES = { '\x07': '\\a', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\v': '\\v' }

/**
 * The default to print in a flag's row, or undefined to print none. Follows
 * cobra's --help: zero values ("", 0, false, [], 0s) are not shown. A
 * required flag's default is never used, a description that already
 * states its default is left alone, and a path under a home directory is
 * not shown.
 */
function flagDefaultToShow (flag) {
  if (!flag || flag.required === true) return undefined
  let value = flag.default
  // Plugin flags scraped from --help keep cobra's quotes ("ask").
  if (typeof value === 'string' && /^".*"$/.test(value)) value = value.slice(1, -1)
  if (value === undefined || value === null || value === '' || value === false || value === 0) return undefined
  if (Array.isArray(value) && value.length === 0) return undefined
  if (typeof value === 'string' && /^(0|0s|\[\]|false|<nil>)$/.test(value)) return undefined
  if (/\(default\b|\bdefault:|\bdefaults? (?:to|is)\b/i.test(flag.description || '')) return undefined
  // A path under a home directory comes from the machine that saved the
  // snapshot (rpk plugin install --dir gave /root/.local/bin), not from rpk.
  if (typeof value === 'string' && /^(?:~|\/root|\/home\/[^/]+|\/Users\/[^/]+|[A-Za-z]:\\Users\\[^\\]+)(?:[/\\]|$)/.test(value)) return undefined
  // A control character (the newline in rpk topic produce's "%v\n") would
  // break the Default code span. rpk --help prints defaults with Go's %q,
  // so show it escaped the same way.
  const escapeControl = v => typeof v === 'string' ? v.replace(/[\x00-\x1f\x7f]/g, c => GO_CONTROL_ESCAPES[c] || '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0')) : v
  value = Array.isArray(value) ? value.map(escapeControl) : escapeControl(value)
  return helpers.formatDefault(value, flag.type)
}

// Register Handlebars helpers
Object.entries(helpers).forEach(([name, fn]) => {
  if (typeof fn === 'function') {
    handlebars.registerHelper(name, fn)
  }
})
// The provenance marker command.hbs writes under the page header
handlebars.registerHelper('generatedMarker', require('../../cli-utils/generated-marker').generatedMarker)

// Template paths
const TEMPLATES_DIR = path.resolve(__dirname, './templates')

// Full command paths from the tree being generated (e.g. "rpk ai run codex").
// Registered by generateRpkDocs so formatDescription can wrap real multi-word
// command paths as a unit instead of heuristically wrapping `rpk` alone.
let knownCommandPaths = new Set()

/**
 * Register the set of real command paths for the current generation run.
 * @param {string[]} paths - Full command paths (e.g. "rpk ai run codex")
 */
function registerKnownCommandPaths(paths) {
  knownCommandPaths = new Set(paths)
}

/**
 * Register a Handlebars partial from file
 * @param {string} name - Partial name
 * @param {string} filePath - Path to template file
 */
function registerPartial(name, filePath) {
  const resolved = path.resolve(filePath)
  try {
    const source = fs.readFileSync(resolved, 'utf8')
    handlebars.registerPartial(name, source)
  } catch (err) {
    console.warn(`Warning: Could not load partial "${name}" from ${resolved}`)
  }
}

/**
 * Load and compile a Handlebars template
 * @param {string} templatePath - Path to template file
 * @returns {Function} Compiled template function
 */
function loadTemplate(templatePath) {
  const source = fs.readFileSync(templatePath, 'utf8')
  return handlebars.compile(source)
}

/**
 * Resolve $ref references in overrides object with cycle detection
 * @param {Object} obj - Object to resolve
 * @param {Object} root - Root object containing definitions
 * @param {string} [context] - Context for error messages (e.g., command path)
 * @param {Set} [visited] - Set of visited refs for cycle detection
 * @param {number} [depth] - Current recursion depth
 * @returns {Object} Resolved object
 */
function resolveReferences(obj, root, context = '', visited = new Set(), depth = 0) {
  // Prevent infinite recursion
  const MAX_DEPTH = 50
  if (depth > MAX_DEPTH) {
    console.error(`ERROR: Maximum reference resolution depth exceeded (${MAX_DEPTH})`)
    console.error(`  Context: ${context || 'root'}`)
    console.error(`  This may indicate circular references in your overrides.`)
    return obj
  }

  if (!obj || typeof obj !== 'object') return obj

  if (Array.isArray(obj)) {
    return obj.map((item, i) =>
      resolveReferences(item, root, `${context}[${i}]`, visited, depth + 1)
    )
  }

  // Handle $ref
  if (obj.$ref && typeof obj.$ref === 'string') {
    const ref = obj.$ref

    // Check for cycles
    if (visited.has(ref)) {
      console.error(`ERROR: Circular reference detected: ${ref}`)
      console.error(`  Context: ${context || 'root'}`)
      console.error(`  Reference chain would create infinite loop.`)
      const { $ref, ...rest } = obj
      return rest // Return without the reference to prevent infinite loop
    }

    // Validate ref format
    if (!ref.startsWith('#/')) {
      console.error(`ERROR: Invalid $ref format: "${ref}"`)
      console.error(`  Context: ${context || 'root'}`)
      console.error(`  References must start with #/ (e.g., #/definitions/my-flags)`)
      return obj
    }

    const refPath = ref.replace(/^#\//, '').split('/')
    let resolved = root
    for (const part of refPath) {
      if (resolved && typeof resolved === 'object') {
        resolved = resolved[part]
      } else {
        resolved = undefined
        break
      }
    }

    if (resolved !== undefined) {
      const newVisited = new Set(visited)
      newVisited.add(ref)
      const { $ref: _, ...rest } = obj
      return {
        ...resolveReferences(resolved, root, `${context}.$ref(${ref})`, newVisited, depth + 1),
        ...rest
      }
    }

    // Reference not found - provide helpful error
    console.error(`ERROR: Cannot resolve $ref: "${ref}"`)
    console.error(`  Context: ${context || 'root'}`)

    // Suggest similar paths
    const findPaths = (obj, prefix = '#') => {
      const paths = []
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const key of Object.keys(obj)) {
          const path = `${prefix}/${key}`
          paths.push(path)
          paths.push(...findPaths(obj[key], path))
        }
      }
      return paths
    }
    const availablePaths = findPaths(root)
    const refBase = ref.split('/').slice(0, -1).join('/')
    const similar = availablePaths
      .filter(p => p.startsWith(refBase) || p.includes(refPath[refPath.length - 1]))
      .slice(0, 3)

    if (similar.length > 0) {
      console.error(`  Did you mean: ${similar.join(', ')}?`)
    }

    // Return object without the unresolved $ref
    const { $ref: _, ...rest } = obj
    return rest
  }

  // A command-level `$refs` array is not supported: it never applied any
  // flag text (definitions merged at the top level of the command entry,
  // where nothing reads them). It passes through as inert data, and
  // validate-overrides reports it as an error so it gets deleted.

  // Recursively resolve nested objects
  const result = {}
  for (const [key, value] of Object.entries(obj)) {
    result[key] = resolveReferences(value, root, `${context}.${key}`, visited, depth + 1)
  }
  return result
}

/**
 * Check if a command should be excluded from documentation
 * @param {Object} overrides - Overrides object (resolved)
 * @param {string} commandPath - Full command path (e.g., "rpk topic create")
 * @returns {boolean} True if command should be excluded
 */
function shouldExcludeCommand(overrides, commandPath) {
  if (!overrides || !overrides.commands) return false
  const commandOverride = overrides.commands[commandPath]
  return commandOverride?.exclude === true
}

/**
 * Check if a command should be written to the partials directory (cloudSecretDir).
 * Walks up the command path so setting asPartial: true on "rpk ai" applies to all children.
 * @param {Object} overrides - Resolved overrides object
 * @param {string} commandPath - Full command path (e.g., "rpk ai agent list")
 * @returns {boolean}
 */
function shouldUsePartialDir(overrides, commandPath) {
  if (!overrides?.commands) return false
  const parts = commandPath.split(' ')
  for (let i = parts.length; i >= 1; i--) {
    const ancestor = parts.slice(0, i).join(' ')
    if (overrides.commands[ancestor]?.asPartial === true) return true
  }
  return false
}

/**
 * Check if a command belongs to the rpk cloud or rpk security secret families.
 * Their pages are routed to the cloud partials directory (cloudSecretDir) and
 * published by cloud-docs, so links to them from regular pages must cross to
 * the cloud component.
 * @param {string} commandPath - Full command path (e.g., "rpk cloud login")
 * @returns {boolean}
 */
function isCloudSecretCommand(commandPath) {
  return commandPath === 'rpk cloud' || commandPath.startsWith('rpk cloud ') ||
    commandPath === 'rpk security secret' || commandPath.startsWith('rpk security secret ')
}

/**
 * Antora component that publishes the rpk cloud and rpk security secret pages.
 */
const CLOUD_DOCS_COMPONENT = 'cloud-data-platform'

/**
 * Get command metadata from overrides
 * @param {Object} overrides - Overrides object (resolved)
 * @param {string} commandPath - Full command path (e.g., "rpk topic create")
 * @returns {Object} Command metadata
 */
function getCommandMetadata(overrides, commandPath) {
  if (!overrides || !overrides.commands) return {}
  return overrides.commands[commandPath] || {}
}

/**
 * Valid content positions
 */
const VALID_CONTENT_POSITIONS = new Set([
  'after_header',
  'after_description',
  'after_usage',
  'after_aliases',
  'after_flags',
  'after_modifiers',
  'after_examples',
  'before_see_also',
  'end'
])

/**
 * Check if admonition content needs block format (complex) vs simple format
 * @param {string} content - Admonition content
 * @returns {boolean} True if complex format needed
 */
function isComplexAdmonition(content) {
  if (!content) return false
  // Check for includes, multiple paragraphs, code blocks, tables
  return content.includes('\n\n') ||
         content.includes('include::') ||
         content.includes('[,') ||
         content.includes('----') ||
         content.includes('|===')
}

/**
 * Wrap admonition content in appropriate format
 * @param {string} type - Admonition type (note, warning, etc.)
 * @param {string} content - Content to wrap
 * @returns {string} Wrapped admonition
 */
function wrapAdmonition(type, content) {
  const upperType = type.toUpperCase()

  // Check if already manually wrapped (backward compatibility)
  if (content.trim().startsWith(`[${upperType}]`)) {
    return content
  }

  // Detect complexity and wrap accordingly
  if (isComplexAdmonition(content)) {
    // Block format for complex content
    return `[${upperType}]\n====\n${content}\n====`
  } else {
    // Simple format for single paragraph
    return `${upperType}: ${content}`
  }
}

/**
 * Process unified content array into position-grouped content
 * @param {Array} contentArray - Array of content items from overrides
 * @param {string} [context] - Context for error messages (e.g., command path)
 * @returns {Object} Content grouped by position, with rendered AsciiDoc
 */
function processContentArray(contentArray, context = '') {
  if (!contentArray || !Array.isArray(contentArray)) {
    return {
      sections: {},
      admonitions: {},
      cloudContent: {},
      selfHostedContent: {},
      includes: {}
    }
  }

  const result = {
    sections: {},      // position -> array of {id, title, content}
    admonitions: {},   // position -> rendered admonition string
    cloudContent: {},  // position -> content string
    selfHostedContent: {}, // position -> content string
    includes: {}       // position -> array of paths
  }

  // Initialize arrays/objects for each position
  for (const pos of VALID_CONTENT_POSITIONS) {
    result.sections[pos] = []
    result.admonitions[pos] = []
    result.cloudContent[pos] = []
    result.selfHostedContent[pos] = []
    result.includes[pos] = []
  }

  for (const item of contentArray) {
    const { type, position, content, id, title, path, paths, exclude } = item

    // Skip excluded items
    if (exclude === true) {
      continue
    }

    // Validate position
    if (!VALID_CONTENT_POSITIONS.has(position)) {
      console.warn(`WARNING: Invalid content position "${position}" for type "${type}"`)
      if (context) console.warn(`  Context: ${context}`)
      console.warn(`  Valid positions: ${[...VALID_CONTENT_POSITIONS].join(', ')}`)
      continue
    }

    switch (type) {
      case 'section': {
        // Escape {word} (no hyphens) in table cell lines — CLI format specifiers like {hex}
        // are not AsciiDoc attribute refs and must be escaped to prevent substitution.
        const escapedContent = typeof content === 'string'
          ? content.replace(/^\|(.*)$/gm, (m, cell) =>
              /\{[a-z_][a-z0-9_]*\}/.test(cell)
                ? '|' + cell.replace(/\{([a-z_][a-z0-9_]*)\}/g, '\\{$1}')
                : m)
          : content
        // Pass through all section properties (subsections, parent, headingLevel, exclude)
        result.sections[position].push({
          type: 'section',
          id,
          title,
          content: escapedContent,
          subsections: item.subsections,
          parent: item.parent,
          headingLevel: item.headingLevel,
          exclude
        })
        // Deprecation warning for manual "See also" sections
        if (content && content.includes('== See also')) {
          console.warn(`⚠️  Deprecated: Manual "See also" section in ${context || 'unknown'}`)
          console.warn(`   Use seeAlso key instead`)
        }
        break
      }

      case 'example':
        // Structured single example
        result.sections[position].push({
          type: 'example',
          description: item.description,
          code: item.code,
          language: item.language || 'bash',
          attributes: item.attributes
        })
        break

      case 'examples':
        // Structured multiple examples
        result.sections[position].push({
          type: 'examples',
          title: item.title || 'Examples',
          items: item.items
        })
        break

      case 'note':
        // Use wrapAdmonition for smart formatting
        result.admonitions[position].push(wrapAdmonition('note', content))
        break

      case 'warning':
        result.admonitions[position].push(wrapAdmonition('warning', content))
        break

      case 'tip':
        result.admonitions[position].push(wrapAdmonition('tip', content))
        break

      case 'caution':
        result.admonitions[position].push(wrapAdmonition('caution', content))
        break

      case 'important':
        result.admonitions[position].push(wrapAdmonition('important', content))
        break

      case 'cloud-only':
        result.cloudContent[position].push(content)
        break

      case 'self-hosted':
        result.selfHostedContent[position].push(content)
        break

      case 'include':
        if (path) {
          result.includes[position].push(path)
        }
        if (paths && Array.isArray(paths)) {
          result.includes[position].push(...paths)
        }
        break

      default:
        console.warn(`WARNING: Unknown content type "${type}"`)
        if (context) console.warn(`  Context: ${context}`)
    }
  }

  // Convert arrays to rendered strings where appropriate
  const rendered = {
    sections: result.sections,
    admonitions: {},
    cloudContent: {},
    selfHostedContent: {},
    includes: {}
  }

  for (const pos of VALID_CONTENT_POSITIONS) {
    // Join admonitions with double newlines
    rendered.admonitions[pos] = result.admonitions[pos].join('\n\n')

    // Join cloud content
    rendered.cloudContent[pos] = result.cloudContent[pos].join('\n\n')

    // Join self-hosted content
    rendered.selfHostedContent[pos] = result.selfHostedContent[pos].join('\n\n')

    // Keep includes as array
    rendered.includes[pos] = result.includes[pos]
  }

  return rendered
}

function normalizeSectionId(name) {
  return String(name).toLowerCase().replace(/[\s_-]+/g, '-')
}

/**
 * Find the source section a content item id refers to. Source section names
 * are ALL CAPS help headings ("SCHEMA CONTEXTS", "BARE-METAL"); override ids
 * are usually lowercase and hyphenated ("schema-contexts"). Case, spaces,
 * hyphens, and underscores are ignored.
 * @param {Object} sections - Map of section name to content
 * @param {string} id - Content item id
 * @returns {string|null} Matching section name, or null
 */
function findSourceSectionKey(sections, id) {
  if (!id || !sections) return null
  if (Object.prototype.hasOwnProperty.call(sections, id)) return id
  const wanted = normalizeSectionId(id)
  return Object.keys(sections).find(name => normalizeSectionId(name) === wanted) || null
}

/**
 * Merge overrides into command data
 * @param {Object} command - Command object
 * @param {Object} overrides - Overrides object (resolved)
 * @param {string} commandPath - Full command path (e.g., "rpk topic create")
 * @returns {Object} Merged command
 */
function mergeCommandOverrides(command, overrides, commandPath) {
  if (!overrides || !overrides.commands) return command

  const commandOverride = overrides.commands[commandPath]
  if (!commandOverride) return command

  const result = { ...command }

  // Override description while preserving sections from original
  if (commandOverride.description) {

    // Parse sections from original description
    const originalParsed = parseDescriptionSections(command.description || '')
    // Parse sections from override description (in case override includes sections)
    const overrideParsed = parseDescriptionSections(commandOverride.description)

    // If the override has only a main description (no sections), keep the
    // original sections. Dropping a source section is opt-in: a content item
    // whose id names the section replaces it (content) or removes it
    // (exclude: true). Any other source section still renders, so sections
    // rpk adds later reach the page instead of disappearing silently.
    const hasOverrideSections = Object.keys(overrideParsed.sections).length > 0
    if (!hasOverrideSections && Object.keys(originalParsed.sections).length > 0) {
      // Rebuild description with override main text + original sections
      let rebuiltDescription = overrideParsed.mainDescription
      for (const [sectionName, sectionContent] of Object.entries(originalParsed.sections)) {
        rebuiltDescription += `\n\n${sectionName}\n\n${sectionContent}`
      }
      result.description = rebuiltDescription
    } else {
      // Override has sections, content items, or original has none - use override as-is
      result.description = commandOverride.description
    }

  }

  // Append to description if specified
  if (commandOverride.appendToDescription) {
    result.description = (result.description || '') + '\n\n' + commandOverride.appendToDescription
  }

  // Copy description scope (for conditional rendering)
  if (commandOverride.descriptionScope) {
    result.descriptionScope = commandOverride.descriptionScope
  }

  // Override flags
  if (result.flags) {
    // First, filter out excluded flags
    if (commandOverride.excludeFlags) {
      const excludeSet = new Set(commandOverride.excludeFlags)
      result.flags = result.flags.filter(flag => !excludeSet.has(flag.name))
    }

    // Then apply flag overrides
    if (commandOverride.flags) {
      result.flags = result.flags.map(flag => {
        const flagOverride = commandOverride.flags[flag.name]
        if (flagOverride) {
          return { ...flag, ...flagOverride }
        }
        return flag
      })
    }
  }

  // Add introduced version if specified
  if (commandOverride.introducedInVersion) {
    result.introducedInVersion = commandOverride.introducedInVersion
  }

  // Copy deprecation info
  if (commandOverride.deprecated) {
    result.deprecated = true
    result.deprecatedMessage = commandOverride.deprecatedMessage
    result.deprecatedInVersion = commandOverride.deprecatedInVersion
    result.removedInVersion = commandOverride.removedInVersion
    result.replacement = commandOverride.replacement
  }

  // Copy minVersion
  if (commandOverride.minVersion) {
    result.minVersion = commandOverride.minVersion
  }

  // Copy platforms from override (explicit override takes precedence)
  if (commandOverride.platforms) {
    result.platforms = commandOverride.platforms
  }

  // Copy prerequisites
  if (commandOverride.prerequisites) {
    result.prerequisites = commandOverride.prerequisites
  }

  // Copy seeAlso
  if (commandOverride.seeAlso) {
    result.seeAlso = commandOverride.seeAlso
  }

  // Copy pageAliases
  if (commandOverride.pageAliases) {
    result.pageAliases = commandOverride.pageAliases
  }

  // Copy aliases override
  if (commandOverride.aliases) {
    result.aliases = commandOverride.aliases
  }

  // Merge unified content array
  if (command.content || commandOverride.content) {
    const baseContent = command.content || []
    const overrideContent = commandOverride.content || []

    // Build a map of override items by id for quick lookup
    const overrideById = new Map()
    for (const item of overrideContent) {
      if (item.id) {
        overrideById.set(item.id, item)
      }
    }

    // Merge: start with base content, applying overrides by id
    const mergedContent = []
    for (const item of baseContent) {
      if (item.id && overrideById.has(item.id)) {
        const override = overrideById.get(item.id)
        // If override has exclude: true, skip this item entirely
        if (override.exclude === true) {
          continue
        }
        // Otherwise, merge the override with the base item
        mergedContent.push({ ...item, ...override })
      } else {
        mergedContent.push(item)
      }
    }

    // Add any override items that don't have an id match in base content
    for (const item of overrideContent) {
      if (!item.id || !baseContent.some(baseItem => baseItem.id === item.id)) {
        // Include all items, even those with exclude: true
        // (exclude directives may be used to remove sections from description)
        mergedContent.push(item)
      }
    }

    result.content = mergedContent
  }

  // Copy cloud/self-hosted only flags
  if (commandOverride.cloudOnly) {
    result.cloudOnly = true
  }
  if (commandOverride.selfHostedOnly) {
    result.selfHostedOnly = true
  }

  // Copy excludeExamples
  if (commandOverride.excludeExamples) {
    result.excludeExamples = commandOverride.excludeExamples
  }

  return result
}

/**
 * Deep clone an object (simple JSON-safe clone)
 * @param {Object} obj - Object to clone
 * @returns {Object} Deep copy of the object
 */
function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj))
}

/**
 * Recursively apply overrides to an entire command tree
 * Creates an enhanced tree with all overrides merged in, suitable for saving as canonical JSON
 * IMPORTANT: This function deep clones the tree to avoid mutating the original
 * @param {Object} tree - The rpk command tree
 * @param {Object} overrides - Resolved overrides object
 * @param {string} [parentPath=''] - Parent command path for recursion
 * @param {boolean} [isRoot=true] - Whether this is the root call (triggers deep clone)
 * @returns {Object} Enhanced tree with overrides applied (new object, original unchanged)
 */
function applyOverridesToTree(tree, overrides, parentPath = '', isRoot = true) {
  if (!tree) return tree
  if (!overrides) return isRoot ? deepClone(tree) : tree

  // Deep clone at root level to avoid mutating the original tree
  const workingTree = isRoot ? deepClone(tree) : tree

  const commandPath = parentPath ? `${parentPath} ${workingTree.name}` : workingTree.name
  const enhanced = mergeCommandOverrides(workingTree, overrides, commandPath)

  // Recursively process subcommands (not root, already cloned)
  if (enhanced.commands && enhanced.commands.length > 0) {
    enhanced.commands = enhanced.commands.map(subCmd =>
      applyOverridesToTree(subCmd, overrides, commandPath, false)
    )
  }

  return enhanced
}

/**
 * Decode HTML entities in text
 * @param {string} text - Text with HTML entities
 * @returns {string} Decoded text
 */
function decodeHtmlEntities(text) {
  if (!text) return text
  return text
    .replace(/&#x3D;/g, '=')
    .replace(/&#x27;/g, "'")
    .replace(/&#x60;/g, '`')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (match, dec) => String.fromCharCode(dec))
    .replace(/&#x([0-9a-fA-F]+);/g, (match, hex) => String.fromCharCode(parseInt(hex, 16)))
}

/**
 * Whether lines[i] is a wrapped continuation of a list item: indented to
 * the item's text column, with only same-indent lines between it and the
 * item's bullet. Help text wraps bullets this way
 *
 *   * Without a scope flag, it fails over the whole Shadow Link. Besides
 *     command again resumes from that phase.
 *
 * so a continuation line can start with a word ("rpk", "command") that
 * would otherwise read as an indented command example.
 * @param {string[]} lines - All lines
 * @param {number} i - Index of the line to test
 * @returns {boolean}
 */
function isListItemContinuation(lines, i) {
  const indent = lines[i].search(/\S/)
  if (indent < 1) return false
  // A lead-in ending in a colon introduces an example, even inside a list item
  if (i > 0 && /:\s*$/.test(lines[i - 1])) return false
  for (let k = i - 1; k >= 0; k--) {
    const prev = lines[k]
    if (prev.trim() === '') return false
    const bullet = prev.match(/^\s*(?:[-*]|\d+[.)])\s+/)
    if (bullet) return bullet[0].length === indent
    if (prev.search(/\S/) !== indent) return false
  }
  return false
}

// The "$ " shell prompt the code-block conversion strips from a command
// line. check-output.js uses the same expression, so it accepts a dropped
// prompt only where this conversion would have dropped one.
const SHELL_PROMPT = /^\$\s+/

// An unindented sample after a lead-in ending in "Example:": two or more
// short lines with no sentence punctuation. check-output.js uses the same
// test, so it accepts unindented lines in a code block only where the
// code-block conversion would have put them there.
const EXAMPLE_LEAD_IN = /\bExample:\s*$/
function isUnindentedExampleRun(lead, run) {
  return Boolean(lead) && EXAMPLE_LEAD_IN.test(lead) && run.length >= 2 &&
    run.every(l => l.length <= 40 && !/[.!?:;,]\s*$/.test(l) && !/^[A-Z][a-z]/.test(l))
}

/**
 * Whether an indented block is paragraphs of prose rather than a sample:
 * every blank-separated chunk starts with a capitalized word, ends with a
 * period, and has no code punctuation (braces, angle brackets, semicolons
 * at a line end, assignments, or a prompt).
 * @param {string[]} blockLines - The block, with its indentation
 * @returns {boolean}
 */
function isIndentedProse(blockLines) {
  const chunks = blockLines.join('\n').split(/\n\s*\n/).map(c => c.trim()).filter(Boolean)
  if (chunks.length === 0) return false
  return chunks.every(chunk =>
    /^[A-Z][A-Za-z_]+[\s,:]/.test(chunk) &&
    /\.$/.test(chunk) &&
    chunk.split(/\s+/).length >= 5 &&
    !/[{}<>]|;\s*$|^\s*\$\s|\s=\s/m.test(chunk)
  )
}

/**
 * Convert indented code examples and YAML/config blocks to protected placeholders
 * Detects patterns like:
 *   --flag value --other "arg"    (command examples)
 *   - job_name: test              (YAML lists)
 *     key: value                  (YAML nested content)
 *
 * Returns placeholders that must be restored after other transformations.
 *
 * @param {string} text - Text potentially containing indented code
 * @param {Array} codeBlockStore - Array to store extracted code blocks
 * @returns {string} Text with code blocks replaced by placeholders
 */
function convertIndentedCodeBlocksToAsciiDoc(text, codeBlockStore = []) {
  if (!text) return text

  const lines = text.split('\n')
  const result = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Unindented shell example: "$ rpk ..." at column 0 followed by its
    // sample output on the contiguous lines below. Rendered as a command
    // block plus a no-copy output block so the output's =-underlined titles
    // and aligned columns are never parsed as prose or headings.
    if (/^\$\s/.test(line)) {
      const command = line.replace(SHELL_PROMPT, '')
      let j = i + 1
      const outputLines = []
      while (j < lines.length && lines[j].trim() !== '' && !/^\$\s/.test(lines[j])) {
        outputLines.push(lines[j])
        j++
      }
      let block = `\n[,bash]\n----\n${command}\n----\n`
      if (outputLines.length > 0) {
        block += `\n[.no-copy]\n----\n${outputLines.join('\n')}\n----\n`
      }
      const placeholder = `__EARLY_CODE_BLOCK_${codeBlockStore.length}__`
      codeBlockStore.push(block)
      result.push('')
      result.push(placeholder)
      result.push('')
      i = j
      continue
    }

    // Sample output with an underlined title and no "$ command" before it:
    // keep the title, underline, and rows as one no-copy block, or the
    // underline reads as a block delimiter and the rows as prose.
    if (isUnderlinedOutputTitle(lines, i)) {
      let j = i
      while (j < lines.length && lines[j].trim() !== '') j++
      const placeholder = `__EARLY_CODE_BLOCK_${codeBlockStore.length}__`
      const sample = lines.slice(i, j).map(l => l.trimEnd())
      // An underline of exactly four dashes would close a ---- listing, so
      // that sample goes in a literal block.
      const fence = sample.some(l => l.trim() === '----') ? '....' : '----'
      codeBlockStore.push(`\n[.no-copy]\n${fence}\n${sample.join('\n')}\n${fence}\n`)
      result.push('')
      result.push(placeholder)
      result.push('')
      i = j
      continue
    }

    // An unindented sample after a lead-in ending in "Example:" (rpk group
    // offset-delete's "topic_a 0" / "topic_a 1" file): two or more short
    // lines with no sentence punctuation. As prose they would join into one
    // line and get a closing period.
    if (/^\S/.test(line) && result.length > 0 && result[result.length - 1].trim() === '') {
      const lead = [...result].reverse().find(l => l.trim() !== '')
      if (lead && EXAMPLE_LEAD_IN.test(lead)) {
        let j = i
        while (j < lines.length && lines[j].trim() !== '') j++
        const run = lines.slice(i, j)
        if (isUnindentedExampleRun(lead, run)) {
          const placeholder = `__EARLY_CODE_BLOCK_${codeBlockStore.length}__`
          codeBlockStore.push(`\n[,text]\n----\n${run.map(l => l.trimEnd()).join('\n')}\n----\n`)
          result.push(placeholder)
          result.push('')
          i = j
          continue
        }
      }
    }

    // Colon-introduced code sample: prose ending with ":" followed by an
    // indented block that is not a list (Cedar policies, config snippets).
    // Deeply indented (4+ space) blocks are literals by help-text convention
    // even without a colon introducer (path templates like
    // "    kafka/{topic}/{partition}_{revision}/" would otherwise render as
    // prose whose braces Asciidoctor eats as attribute references).
    // Captured verbatim (dedented) so inline-code transforms never touch it.
    const prevNonBlank = [...result].reverse().find(l => l.trim() !== '')
    // Only a chunk that starts after a blank line is a standalone literal;
    // a deeply indented line mid-chunk is a wrapped continuation of a table
    // row or list item and belongs to the converters below.
    const atChunkStart = result.length === 0 || result[result.length - 1].trim() === ''

    // Commented commands: an indented run where every line ends in a shell
    // comment ("    analyze foo bar   # analyze topics foo and bar", rpk
    // topic analyze). The aligned comments are not a Value/Description
    // table: keep the commands and their comments as one shell block.
    const COMMENTED_COMMAND = /^[ \t]{2,}[^\s#].*?\S[ \t]{2,}#\s/
    if (atChunkStart && COMMENTED_COMMAND.test(line)) {
      let j = i
      while (j < lines.length && COMMENTED_COMMAND.test(lines[j])) j++
      if (j - i >= 2) {
        const run = lines.slice(i, j)
        const indent = Math.min(...run.map(l => l.search(/\S/)))
        const placeholder = `__EARLY_CODE_BLOCK_${codeBlockStore.length}__`
        codeBlockStore.push(`\n[,bash]\n----\n${run.map(l => l.slice(indent).trimEnd()).join('\n')}\n----\n`)
        result.push('')
        result.push(placeholder)
        result.push('')
        i = j
        continue
      }
    }

    if (
      (
        (prevNonBlank && /:\s*$/.test(prevNonBlank) && /^[ ]{2,}\S/.test(line)) ||
        (atChunkStart && /^[ ]{4,}\S/.test(line))
      ) &&
      // Lists stay lists, including AsciiDoc nested markers (** Throughput
      // test, rpk cluster self-test start)
      !/^[ ]{2,}(-|\*{1,5}|\.{1,5}|\d+[.)])\s/.test(line) &&
      !/^[ ]{2,}(--|rpk\s|\$\s)/.test(line)
    ) {
      const blockLines = []
      let j = i
      while (j < lines.length && (/^[ ]{2,}\S/.test(lines[j]) || lines[j].trim() === '')) {
        if (lines[j].trim() === '' && (j + 1 >= lines.length || !/^[ ]{2,}\S/.test(lines[j + 1]))) break
        blockLines.push(lines[j])
        j++
      }
      // Column-aligned layouts (two or more lines with a run of spaces
      // separating columns) are definition tables, not code: leave them for
      // the indented-table/YAML converters below.
      const alignedLines = blockLines.filter(l => /\S\s{2,}\S/.test(l.trim())).length
      // Source code is code however it is aligned: a Go struct's fields line
      // up in columns too (rpk plugin's pluginHelp), and the table converter
      // skips any text with a type declaration, so it would end up as prose.
      const goDecl = /^\s*(?:type\s+\w+\s+(?:struct|interface)|func\b.*)\s*\{\s*$/.test(blockLines[0])
      const indent = Math.min(...blockLines.filter(l => l.trim() !== '').map(l => l.search(/\S/)))
      // Indented paragraphs of sentences are prose that the help text sets
      // off by indenting (rpk redpanda start's environment variables), not
      // a sample: dedent them and let the prose passes format them.
      if (!goDecl && alignedLines < 2 && isIndentedProse(blockLines)) {
        result.push(...blockLines.map(l => l.slice(indent)))
        i = j
        continue
      }
      if (alignedLines < 2 || goDecl) {
        const dedented = blockLines.map(l => l.slice(indent)).join('\n')
        // A shell command (source ..., command -v ...) is bash, like the
        // rpk commands the branch below handles.
        const shell = blockLines.every(l => l.trim() === '' || INDENTED_COMMAND_RE.test(l))
        const language = goDecl ? 'go' : shell ? 'bash' : 'text'
        const codeBlock = `\n[,${language}]\n----\n${dedented}\n----\n`
        const placeholder = `__EARLY_CODE_BLOCK_${codeBlockStore.length}__`
        codeBlockStore.push(codeBlock)
        result.push('')
        result.push(placeholder)
        result.push('')
        i = j
        continue
      }
    }

    // Check for indented command example: 2+ spaces then --, rpk, or $ (shell prompt)
    // e.g. "  --job-name test --labels ..."
    // e.g. "  rpk cluster info"
    // e.g. "  $ echo 'command'"
    // A "$" is a prompt only when a command follows it: "    $    match the
    // end of the line" (rpk topic consume's unpack modifiers) is a table row
    // whose key is "$".
    // Rows of "<flag>  <lowercase explanation>" are a flag table, not a
    // command (rpk transform logs: "--since=-1h   reads logs within the last
    // hour"); leave them to the table converter.
    const FLAG_ROW = /^[ ]{2,}-\S*(?: \S+)*?[ ]{2,}[a-z(]/
    const flagTable = (() => {
      let j = i
      let rows = 0
      while (j < lines.length && /^[ ]{2,}\S/.test(lines[j])) {
        if (/\\\s*$/.test(lines[j])) return false
        if (FLAG_ROW.test(lines[j])) rows++
        j++
      }
      return rows >= 1 && rows * 2 >= j - i
    })()
    if (/^[ ]{2,}(--|rpk\s|\$ \S)/.test(line) && !flagTable && !isListItemContinuation(lines, i)) {
      // Collect all consecutive indented lines that look like command continuation
      // Strip trailing backslashes as we'll add them during join
      // Also strip leading "$ " shell prompt if present
      const codeLines = [line.trim().replace(SHELL_PROMPT, '').replace(/\s*\\$/, '')]
      // A line that starts with rpk or a prompt is the next command, unless
      // the line before it ends in a backslash. Joining it would publish two
      // examples as one broken command (rpk a \ rpk b).
      // A run that starts with a flag rather than a command lists separate
      // flag sets, one per line (rpk security acl's "--operation write,read
      // --topic [topics]" / "--operation describe,read --group [group.id]"),
      // so its lines are never joined unless the source continues them.
      // In a command, a continuation line is joined with a backslash only
      // when it is flags (it starts with -) or the source line ended in one.
      const flagSets = /^[ ]{2,}--/.test(line)
      const startsCommand = []
      let continued = /\\\s*$/.test(line)
      let j = i + 1
      while (j < lines.length && /^[ ]{2,}\S/.test(lines[j]) && !/^[ ]{2,}-\s+[A-Z]/.test(lines[j])) {
        // Continue if indented and not a markdown list item (dash followed by capital letter = prose)
        const newCommand = !continued && (flagSets || /^[ ]{2,}(rpk\s|\$\s)/.test(lines[j]) || !/^[ ]{2,}-/.test(lines[j]))
        startsCommand[codeLines.length] = newCommand
        const codeLine = lines[j].trim().replace(/\s*\\$/, '')
        codeLines.push(newCommand ? codeLine.replace(SHELL_PROMPT, '') : codeLine)
        continued = /\\\s*$/.test(lines[j])
        j++
      }

      // Create code block - join continuation lines with a backslash
      const joinedCode = codeLines
        .map((codeLine, k) => k === 0 ? codeLine : (startsCommand[k] ? '\n' : ' \\\n') + codeLine)
        .join('')
      const codeBlock = `\n[,bash]\n----\n${joinedCode}\n----\n`
      const placeholder = `__EARLY_CODE_BLOCK_${codeBlockStore.length}__`
      codeBlockStore.push(codeBlock)
      result.push('')
      result.push(placeholder)
      result.push('')
      i = j
      continue
    }

    // Check for indented YAML block: 2+ spaces, starts with "- key:" or "key:"
    // and is followed by more indented content with ":" patterns
    // IMPORTANT: Exclude prose definition lists like "  - Term: Long description text"
    // YAML has short values or values on next line, prose has long text after colon
    const isYamlStart = (
      // "  - key:" with no text or short value after colon (YAML style)
      /^[ ]{2,}-\s+\w+:(?:\s*$|\s+\S{1,20}\s*$)/.test(line) ||
      // "  key:" at end of line (YAML block start)
      /^[ ]{2,}\w+:\s*$/.test(line)
    )
    // Exclude if it looks like a prose definition list (colon followed by long text)
    const isProse = /^[ ]{2,}-\s+\w+:\s+\w+\s+\w+\s+\w+/.test(line)

    if (isYamlStart && !isProse) {
      // Look ahead to see if this is a YAML block (multiple lines with : patterns)
      let j = i
      const potentialYamlLines = []
      let hasMultipleYamlLines = false

      while (j < lines.length) {
        const currentLine = lines[j]
        // YAML patterns: indented with "- key:", "key:", or just indented continuation
        if (/^[ ]{2,}/.test(currentLine) && (
          /^[ ]*-?\s*\w+:/.test(currentLine) ||  // key: or - key:
          /^[ ]*-?\s*\[/.test(currentLine) ||    // - [array]
          /^[ ]{4,}\w+:/.test(currentLine) ||    // deeply indented key:
          (potentialYamlLines.length > 0 && /^[ ]{4,}\S/.test(currentLine))  // continuation
        )) {
          potentialYamlLines.push(currentLine)
          if (potentialYamlLines.length > 1) hasMultipleYamlLines = true
          j++
        } else if (/^[ ]*$/.test(currentLine) && potentialYamlLines.length > 0) {
          // Blank line - check if YAML continues after
          if (j + 1 < lines.length && /^[ ]{2,}-?\s*\w+:/.test(lines[j + 1])) {
            potentialYamlLines.push(currentLine)
            j++
          } else {
            break
          }
        } else {
          break
        }
      }

      // If we have a multi-line YAML block, convert to code block
      if (hasMultipleYamlLines && potentialYamlLines.length >= 2) {
        // Find minimum indentation to normalize
        const minIndent = Math.min(...potentialYamlLines
          .filter(l => l.trim())
          .map(l => l.match(/^([ ]*)/)[1].length))

        const yamlContent = potentialYamlLines.map(l => l.slice(minIndent)).join('\n')
        const codeBlock = `\n[,yaml]\n----\n${yamlContent}\n----\n`
        const placeholder = `__EARLY_CODE_BLOCK_${codeBlockStore.length}__`
        codeBlockStore.push(codeBlock)
        result.push('')
        result.push(placeholder)
        result.push('')
        i = j
        continue
      }
    }

    // Not a code block pattern, keep line as-is
    result.push(line)
    i++
  }

  return result.join('\n')
}

/**
 * Convert markdown-style lists to AsciiDoc format
 * Handles: "text:\n  - item1\n  - item2" -> "text:\n\n* item1\n* item2"
 * @param {string} text - Text with potential markdown lists
 * @returns {string} Text with AsciiDoc lists
 */
function convertMarkdownLists(text) {
  if (!text) return text

  // Help text writes bullets as "  - item" or "  * item", often straight
  // after a lead-in line with no blank line between them, and nests them by
  // indenting deeper ("* One or more jobs still running" /
  // "  * Returns the IDs..."). AsciiDoc reads a bullet line that follows a
  // paragraph line as more of the paragraph, and ignores indentation, so:
  // - a list gets a blank line before its first item and after its last;
  // - each item moves to column 0, with one more * per level of indent;
  // - an explicit nested marker (**, ***) keeps its level.
  // Wrapped continuation lines stay with their item.
  const lines = text.split('\n')
  const result = []
  const ITEM_RE = /^([ \t]*)(-|\*{1,5})[ \t]+(\S.*)$/
  // A "-" item must be indented: "- " at column 0 is left as written.
  const itemOf = line => {
    const m = line.match(ITEM_RE)
    if (!m || (m[1] === '' && m[2] === '-')) return null
    return { indent: m[1].replace(/\t/g, '    ').length, marker: m[2], text: m[3] }
  }

  let i = 0
  while (i < lines.length) {
    if (!itemOf(lines[i])) {
      result.push(lines[i])
      i++
      continue
    }
    // Collect the list: items, their wrapped continuation lines, and blank
    // lines between items.
    const entries = []
    while (i < lines.length) {
      const item = itemOf(lines[i])
      if (item) {
        entries.push({ ...item, rest: [] })
        i++
      } else if (lines[i].trim() === '') {
        let k = i
        while (k < lines.length && lines[k].trim() === '') k++
        if (k >= lines.length || !itemOf(lines[k])) break
        entries.push({ blank: true })
        i = k
      } else if (/^\s/.test(lines[i])) {
        entries[entries.length - 1].rest.push(lines[i])
        i++
      } else {
        break
      }
    }
    const items = entries.filter(e => !e.blank)
    // A first item at column 0 whose siblings all sit at one deeper indent
    // lost its indent in an earlier edit (an override copied from a page
    // where the first line was trimmed): they are one flat list. A real
    // parent has siblings of its own or ends in a colon.
    if (items.length > 1 && !/:\s*$/.test(items[0].text) && items[0].marker.length === 1) {
      const rest = items.slice(1)
      if (rest.every(it => it.marker.length === 1 && it.indent === rest[0].indent && it.indent > items[0].indent)) {
        items[0].indent = rest[0].indent
      }
    }
    const indents = []
    for (const it of items) {
      if (it.marker.length > 1) {
        it.depth = it.marker.length
        indents.length = it.depth - 1
        indents.push(it.indent)
      } else {
        while (indents.length && it.indent < indents[indents.length - 1]) indents.pop()
        if (!indents.length || it.indent > indents[indents.length - 1]) indents.push(it.indent)
        it.depth = indents.length
      }
    }
    if (result.length > 0 && result[result.length - 1].trim() !== '') result.push('')
    for (const e of entries) {
      if (e.blank) {
        result.push('')
        continue
      }
      result.push(`${'*'.repeat(e.depth)} ${e.text}`, ...e.rest)
    }
    // Unindented text after the last item starts a new paragraph
    if (i < lines.length && lines[i].trim() !== '') result.push('')
  }

  return result.join('\n')
}

/**
 * Convert numbered lists to AsciiDoc list format
 * Detects patterns like:
 *   1. First item
 *   2. Second item
 *   3. Third item
 * Converts to:
 * . First item
 * . Second item
 * . Third item
 *
 * @param {string} text - Text potentially containing numbered lists
 * @param {Object} [options] - Conversion options
 * @param {boolean} [options.skip] - If true, skip list conversion entirely
 * @returns {string} Text with lists converted to AsciiDoc format
 */
function convertNumberedListsToAsciiDoc(text, options = {}) {
  if (!text || options.skip) return text

  const lines = text.split('\n')
  const result = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Check if this line starts a numbered list (indented number followed by period and space)
    // Pattern: spaces, then 1-3 digits, period, space, content
    // An unindented list must start at 1 ("This command performs an
    // operation that:\n1. Rejects all writes...", rpk cluster storage
    // unmount), so a wrapped line that happens to start with a number is
    // not taken for one.
    const start = line.match(/^([ \t]*)(\d{1,3})\.\s+.+/)
    if (start && (start[1] !== '' || start[2] === '1')) {
      // Found potential list start - collect consecutive numbered items
      const listLines = [line]
      let j = i + 1
      let expectedNum = parseInt(start[2]) + 1

      while (j < lines.length) {
        const nextLine = lines[j]

        // Check if it's the next numbered item
        const nextMatch = nextLine.match(/^[ \t]*(\d{1,3})\.\s+.+/)
        if (nextMatch && parseInt(nextMatch[1]) === expectedNum) {
          listLines.push(nextLine)
          expectedNum++
          j++
        }
        // Allow blank lines within the list
        else if (/^[ \t]*$/.test(nextLine) && j + 1 < lines.length) {
          const afterBlank = lines[j + 1]
          const afterMatch = afterBlank.match(/^[ \t]*(\d{1,3})\.\s+.+/)
          if (afterMatch && parseInt(afterMatch[1]) === expectedNum) {
            listLines.push(nextLine) // Include blank line
            j++
            continue
          } else {
            break
          }
        } else {
          break
        }
      }

      // Convert to AsciiDoc list format if we have at least 2 items
      if (listLines.length >= 2) {
        // Add blank line before list if previous line isn't blank
        if (result.length > 0 && result[result.length - 1].trim() !== '') {
          result.push('')
        }

        // Convert each numbered item to AsciiDoc format (. instead of 1., 2., etc.)
        for (const listLine of listLines) {
          if (/^[ \t]*$/.test(listLine)) {
            result.push(listLine) // Keep blank lines
          } else {
            // Remove indentation and number, replace with '.'
            const content = listLine.replace(/^[ \t]*\d{1,3}\.\s+/, '')
            result.push(`. ${content}`)
          }
        }
        // Text straight after the last item starts a new paragraph
        if (j < lines.length && /^\S/.test(lines[j])) result.push('')

        i = j
        continue
      }
    }

    // Not a list, keep the line as-is
    result.push(line)
    i++
  }

  return result.join('\n')
}

/**
 * Convert indented bulleted definition lists to AsciiDoc-compliant format
 * Detects patterns like:
 *   * Term: description text that may
 *           continue on next line
 *   * Another: more description
 *
 * Converts to proper AsciiDoc bullet list with bold terms:
 *   * *Term*: description text
 *   * *Another*: more description
 *
 * @param {string} text - Text potentially containing definition lists
 * @param {Object} [options] - Conversion options
 * @param {boolean} [options.skip] - If true, skip conversion entirely
 * @returns {string} Text with definition lists formatted as AsciiDoc
 */
function convertBulletedDefinitionListsToAsciiDoc(text, options = {}) {
  if (!text || options.skip) return text

  const lines = text.split('\n')
  const result = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Check for indented bullet with term:description pattern
    // Pattern: spaces, bullet (* or -), optional space, word(s), colon, description
    const bulletMatch = line.match(/^(\s{2,})([*-])\s+([A-Za-z][A-Za-z0-9_]*(?:\s+[A-Za-z][A-Za-z0-9_]*)*):\s+(.*)$/)

    if (bulletMatch) {
      const indent = bulletMatch[1]
      const bullet = bulletMatch[2]
      // Collect all consecutive bullets at same level with term: pattern
      const definitionItems = []
      let j = i

      while (j < lines.length) {
        const currentLine = lines[j]
        const currentMatch = currentLine.match(/^(\s{2,})([*-])\s+([A-Za-z][A-Za-z0-9_]*(?:\s+[A-Za-z][A-Za-z0-9_]*)*):\s+(.*)$/)

        if (currentMatch && currentMatch[1] === indent && currentMatch[2] === bullet) {
          // Start new definition item
          definitionItems.push({
            term: currentMatch[3],
            description: currentMatch[4]
          })
          j++

          // Check for continuation lines (more indented than the bullet)
          while (j < lines.length) {
            const nextLine = lines[j]
            // Continuation: starts with more indentation than the bullet, no bullet char
            if (nextLine.match(/^\s+/) && !nextLine.match(/^\s*[*-]\s/) && nextLine.trim()) {
              const continuationIndent = nextLine.match(/^(\s*)/)[1].length
              if (continuationIndent > indent.length) {
                // Append to description
                definitionItems[definitionItems.length - 1].description += ' ' + nextLine.trim()
                j++
              } else {
                break
              }
            } else if (/^\s*$/.test(nextLine)) {
              // Blank line - might be between items, peek ahead
              if (j + 1 < lines.length && lines[j + 1].match(new RegExp(`^${indent.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[*-]\\s+[A-Za-z]`))) {
                j++ // Skip blank line between definition items
              } else {
                break
              }
            } else {
              break
            }
          }
        } else {
          break
        }
      }

      // Only convert if we have 2+ items (makes sense as a list)
      if (definitionItems.length >= 2) {
        result.push('')
        for (const item of definitionItems) {
          // Format as AsciiDoc bullet with backticked term
          result.push(`* \`${item.term}\`: ${item.description}`)
        }
        result.push('')
        i = j
        continue
      }
    }

    // Not a definition list, keep line as-is
    result.push(line)
    i++
  }

  return result.join('\n')
}

/**
 * Convert indented columnar text to AsciiDoc tables
 * Detects patterns like:
 *     value1    description of value1
 *     value2    description of value2
 *
 * @param {string} text - Text potentially containing indented tables
 * @param {Object} [options] - Conversion options
 * @param {boolean} [options.skip] - If true, skip table conversion entirely
 * @returns {string} Text with tables converted to AsciiDoc format
 */
function convertIndentedTablesToAsciiDoc(text, options = {}) {
  if (!text || options.skip) return text

  // Skip conversion if text contains code patterns (struct definitions, type declarations)
  if (/\b(type|struct|interface|class)\s+\w+\s*(struct\s*)?\{/.test(text)) {
    return text
  }

  const lines = text.split('\n')
  const result = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Check if this line starts a potential table (indented, has content)
    // Pattern: starts with spaces, has non-space content, then 2+ spaces, then more content
    if (/^[ \t]{2,}[^ \t].*  /.test(line)) {
      // Found potential table start - look ahead for consecutive similar lines
      const tableLines = [line]
      let j = i + 1

      while (j < lines.length) {
        const nextLine = lines[j]
        // Continue if line is indented and has columnar structure
        if (/^[ \t]{2,}[^ \t].*  /.test(nextLine)) {
          tableLines.push(nextLine)
          j++
        }
        // Or if it's a continuation line (indented more deeply, no column separator)
        else if (/^[ \t]{4,}[^ \t]/.test(nextLine) && !/  /.test(nextLine.trim())) {
          tableLines.push(nextLine)
          j++
        }
        // Or blank line followed by another table row
        else if (/^[ \t]*$/.test(nextLine) && j + 1 < lines.length && /^[ \t]{2,}[^ \t].*  /.test(lines[j + 1])) {
          tableLines.push(nextLine)
          j++
        } else {
          break
        }
      }

      // Only convert if we have 2+ rows (actual table)
      if (tableLines.length >= 2) {
        // Parse the table rows
        const parsedRows = []
        const columnStarts = []
        let currentRow = null

        for (const tableLine of tableLines) {
          if (/^[ \t]*$/.test(tableLine)) continue // Skip blank lines

          const trimmed = tableLine.trim()

          // Check if this is a continuation line (no column separator)
          if (currentRow && !/  /.test(trimmed)) {
            // Append to the last column of the current row
            const lastColIndex = currentRow.length - 1
            currentRow[lastColIndex] += ' ' + trimmed
          } else {
            // Extract columns: split on 2+ spaces
            const columns = trimmed.split(/  +/)

            if (columns.length >= 2) {
              currentRow = columns
              parsedRows.push(currentRow)
              // Where each column after the first starts in the source line
              const starts = []
              // Measured on the source text: a placeholder for inline code
              // is not as long as the code it stands for.
              const source = (options.expand ? options.expand(tableLine) : tableLine).trimEnd()
              const indent = source.search(/[^ \t]/)
              const re = / {2,}(?=[^ \t])/g
              let m
              while ((m = re.exec(source))) {
                if (m.index > indent) starts.push(m.index + m[0].length)
              }
              columnStarts.push(starts)
            }
          }
        }

        // Three or more columns (rpk ai run opencode's wire API, upstream,
        // package and path) do not fit a Value/Description table, and a
        // wrapped cell cannot be told from its neighbor reliably. Keep the
        // source alignment as a literal block instead.
        //
        // A table has three or more columns when at least two column
        // positions after the first are each shared by two or more rows and
        // by at least half of them, or when
        // a row's second column starts at a shared position other rows use
        // for a later column (an empty cell). Two spaces after a period
        // inside a description start at a different position on each row,
        // so a two-column value table stays one.
        const startCounts = new Map()
        for (const starts of columnStarts) for (const c of new Set(starts)) startCounts.set(c, (startCounts.get(c) || 0) + 1)
        // Half the rows: a few descriptions padded to line up a remark, such
        // as rpk topic consume's int16  ("half word"), are not a column.
        const alignedColumns = [...startCounts.values()].filter(n => n >= 2 && n * 2 >= columnStarts.length).length
        const secondStarts = new Set(columnStarts.map(starts => starts[0]))
        // A first row of three or more all-caps column names is the header
        // of sample output, however its rows line up (rpk cluster
        // maintenance status pads one column a space off).
        const headerRow = parsedRows.length > 0 && parsedRows[0].length >= 3 && OUTPUT_HEADER_ROW_RE.test(parsedRows[0].join('  '))
        const multiColumn = headerRow || alignedColumns >= 2 || (alignedColumns >= 1 && secondStarts.size > 1)
        if (parsedRows.length >= 2 && multiColumn) {
          const indents = tableLines.filter(l => l.trim()).map(l => l.match(/^[ \t]*/)[0].length)
          const strip = Math.min(...indents)
          result.push('')
          result.push('....')
          for (const tableLine of tableLines) result.push(tableLine.slice(strip).replace(/[ \t]+$/, ''))
          result.push('....')
          result.push('')
          i = j
          continue
        }

        if (parsedRows.length >= 2) {
          // Convert to AsciiDoc table
          // A command whose first column is not a value (for example the
          // coding agents rpk ai skill init lists) names its own columns
          // through the tableHeaders override, and its first column is not
          // set in monospace.
          const headers = Array.isArray(options.headers) && options.headers.length === 2 ? options.headers : null
          // Escape {word} (no hyphens) in table cells — CLI format specifiers like {hex}, {json}
          // are not AsciiDoc attribute refs and must be escaped to prevent substitution.
          // A | would start a new cell.
          const escapeCell = s => s.replace(/\{([a-z_][a-z0-9_]*)\}/g, '\\{$1}').replace(/\|/g, '\\|')
          result.push('')
          result.push(headers ? '[cols="1,2a"]' : '[cols="1m,1a"]')
          result.push('|===')
          result.push(headers ? `|${escapeCell(headers[0])} |${escapeCell(headers[1])}` : '|Value |Description')
          result.push('')
          for (const [value, ...descParts] of parsedRows) {
            // Remove trailing colon from value (e.g., "Organization:" -> "Organization")
            const cleanValue = value.replace(/:$/, '')
            const desc = descParts.join(' ')
            result.push(`|${escapeCell(cleanValue)} |${escapeCell(desc)}`)
          }
          result.push('|===')
          result.push('')

          i = j
          continue
        }
      }
    }

    // Not a table, keep the line as-is
    result.push(line)
    i++
  }

  return result.join('\n')
}

// Optional observer for textTransformations rules: check-output.js sets it to
// learn which replacement rules ever change the text they run on, so it can
// report rules with no effect on a snapshot. Null in normal runs.
let ruleObserver = null
function observeTextTransformationRules(observer) {
  ruleObserver = observer || null
}
function noteRule(rule, before, after) {
  if (ruleObserver && before !== after) ruleObserver(rule)
  return after
}

/**
 * Apply only the text replacements from textTransformations to a raw string.
 * Used for examples content where we want string substitutions (e.g. rpai → rpk ai)
 * but NOT AsciiDoc structural formatting or inlineCode wrapping.
 * @param {string} text
 * @param {Object|null} customTransformations
 * @returns {string}
 */
function applyTextTransformations(text, customTransformations, options = {}) {
  if (!text || !customTransformations?.replacements) return text
  let result = text
  for (const rule of customTransformations.replacements) {
    // Code blocks are verbatim: only rules explicitly marked applyToCode
    // (like the rpai -> rpk ai binary-name rewrite) may touch them.
    if (options.code && !rule.applyToCode) continue
    try {
      const flags = rule.flags || 'g'
      result = noteRule(rule, result, result.replace(new RegExp(rule.pattern, flags), rule.replacement))
    } catch (err) {
      console.warn(`⚠ Invalid replacement pattern: ${rule.pattern}`)
    }
  }
  return result
}

/**
 * Apply text transformations to examples content line by line. Indented
 * lines are verbatim commands: only rules flagged applyToCode may touch
 * them (a caption rule once rewrote '{"quotas":...}' inside a command to
 * '{`quotas`:...}'). Caption lines get the full rule set.
 * @param {string} text
 * @param {Object|null} customTransformations
 * @returns {string}
 */
// An indented example line: two or more spaces, or a tab (gofmt-style help
// text such as rpk cluster connections list indents with one tab).
const INDENTED_EXAMPLE_RE = /^(?:\t|\s{2,})\S/

function applyTextTransformationsToExamples(text, customTransformations) {
  if (!text || !customTransformations?.replacements) return text
  return text.split('\n').map(line =>
    INDENTED_EXAMPLE_RE.test(line)
      ? applyTextTransformations(line, customTransformations, { code: true })
      : applyTextTransformations(line, customTransformations)
  ).join('\n')
}

// A link to a docs site page (see the bare-URL pass in formatDescription).
const DOCS_SITE_URL_RX = /^https?:\/\/docs\.redpanda\.com(?:[/?#]|$)/

// Indented lines that read as a command to run (STEP 1c of formatDescription)
const INDENTED_COMMAND_RE = /^[ \t]+((?:rpk|source|command|echo|export|brew|curl|wget|cat|mkdir|chmod|sudo)\s+.+?)$/

/**
 * Wrap indented single-line commands in backticks, except lines that
 * continue a list item (see STEP 1c in formatDescription).
 * @param {string} text - Description text
 * @returns {string} Text with indented commands backticked
 */
function convertStandaloneIndentedCommands(text) {
  const lines = text.split('\n')
  return lines.map((line, i) => {
    const match = line.match(INDENTED_COMMAND_RE)
    if (!match || match[1].startsWith('__EARLY_CODE_BLOCK_')) return line
    if (isListItemContinuation(lines, i)) return line
    return `\`${match[1]}\``
  }).join('\n')
}

/**
 * Apply one replacement rule, skipping a match that would add backticks
 * inside a code span or across a span boundary. Rules run in sequence, so a
 * span one rule creates ('trace list -o json' -> `trace list -o json`) is
 * still bare text to the next rule, which would otherwise nest a span inside
 * it (`-o json`). Rules whose replacement adds no backticks (path or
 * whitespace fixes) apply anywhere. A match that starts on a span's closing
 * backtick counts as outside it, and a match that covers a whole span (like
 * "`rpk foo`") still applies.
 *
 * The replacement is expanded here rather than by String.replace on the
 * single match, because lookbehinds and anchors need the full text. Only
 * $$, $&, $1..$99 and $<name> are supported; $` and $' are not.
 * @param {string} text
 * @param {RegExp} regex
 * @param {string} replacement - Replacement string ($&, $1..$99, $<name>, $$)
 * @returns {string}
 */
function replaceOutsideCodeSpans(text, regex, replacement) {
  return text.replace(regex, (...args) => {
    const named = typeof args[args.length - 1] === 'object' ? args.pop() : undefined
    const whole = args.pop()
    const offset = args.pop()
    const [match, ...groups] = args
    const countTicks = (str) => (str.match(/`/g) || []).length
    let inSpan = countTicks(whole.slice(0, offset)) % 2 === 1
    let ticksIn = countTicks(match)
    if (inSpan && match.startsWith('`')) {
      inSpan = false
      ticksIn -= 1
    }
    const expanded = replacement.replace(/\$(\$|&|<([^>]*)>|(\d\d?))/g, (token, kind, name, num) => {
      if (kind === '$') return '$'
      if (kind === '&') return match
      if (name !== undefined) return named ? (named[name] ?? '') : token
      let n = parseInt(num, 10)
      if (n > groups.length && num.length === 2) {
        n = parseInt(num[0], 10)
        if (n >= 1 && n <= groups.length) return (groups[n - 1] ?? '') + num[1]
        return token
      }
      return n >= 1 && n <= groups.length ? (groups[n - 1] ?? '') : token
    })
    const addsTicks = countTicks(expanded) > countTicks(match)
    if (addsTicks && (inSpan || ticksIn % 2 === 1)) return match
    return expanded
  })
}

// One item of an enumeration: a code span, a protected inline-code
// placeholder, or a single lowercase word.
const ENUM_ITEM = '(?:`[^`\\s]+`|__INLINE_CODE_\\d+__|[a-z][a-z0-9_-]*)'
const ENUM_SEP = '(?:,[ \\t]+(?:(?:or|and)[ \\t]+)?|[ \\t]+(?:or|and)[ \\t]+)'
const ENUM_RUN_RE = new RegExp(`(?<![\\w\`.-])${ENUM_ITEM}(?:${ENUM_SEP}${ENUM_ITEM}){2,}(?![\\w\`-]|\\.\\w)`, 'g')
const ENUM_BULLET_RE = new RegExp(`^(\\*{1,5} )(${ENUM_ITEM})(\\.?)$`)

/**
 * Wrap every bare word of an enumeration when another of its items is a
 * code span that holds a snake_case name. An enumeration is three or more
 * single-word items joined by commas (with an optional "or" or "and"
 * before the last), or a run of three or more bullets that are one word
 * each. A list with no snake_case code item is left as written.
 * @param {string} text
 * @param {function(string): boolean} isIdentifierCode - Whether a code item
 *   (a span or a placeholder) holds a snake_case name
 * @returns {string}
 */
function wrapWholeEnumerations(text, isIdentifierCode) {
  const isCode = item => item.startsWith('`') || item.startsWith('__INLINE_CODE_')
  const wrap = items => items.some(it => isCode(it) && isIdentifierCode(it)) && items.some(it => !isCode(it))
  const out = text.replace(ENUM_RUN_RE, (run, offset, whole) => {
    let parts = run.split(new RegExp(`(${ENUM_SEP})`))
    // The item after "or" or "and" is the last: a word past it, as in
    // "such as outcome, resource_count or denied_resource_count, with an
    // optional suffix", starts the sentence again and is not a value.
    const last = parts.findIndex((part, k) => k % 2 === 1 && /\b(?:or|and)\b/.test(part))
    let rest = ''
    if (last !== -1 && last + 2 < parts.length) {
      rest = parts.slice(last + 2).join('')
      parts = parts.slice(0, last + 2)
      if (parts.length < 5) return run
    }
    const items = parts.filter((_, k) => k % 2 === 0)
    // "or" or "and" at a line end is a separator the next line completes
    if (items.some(it => it === 'or' || it === 'and')) return run
    // A capitalized word before the first item makes it part of a noun
    // phrase ("Display name, description, tags, `idle_timeout`").
    if (/[A-Z][a-z]*[ \t]+$/.test(whole.slice(Math.max(0, offset - 30), offset))) return run
    // An article or determiner before the first item makes it a noun in
    // a sentence ("updates the topic, `cleanup_policy`, and `retention_ms`
    // values"), not a value.
    if (/\b(?:the|a|an|this|that|these|those|its|your|each|every)[ \t]+$/i.test(whole.slice(Math.max(0, offset - 30), offset))) return run
    if (!wrap(items)) return run
    return parts.map((part, k) => (k % 2 === 0 && !isCode(part) ? `\`${part}\`` : part)).join('') + rest
  })
  const lines = out.split('\n')
  for (let i = 0; i < lines.length; i++) {
    let j = i
    while (j < lines.length && ENUM_BULLET_RE.test(lines[j])) j++
    if (j - i >= 3) {
      const matches = lines.slice(i, j).map(l => l.match(ENUM_BULLET_RE))
      if (wrap(matches.map(m => m[2]))) {
        for (let k = i; k < j; k++) {
          const [, marker, item, dot] = matches[k - i]
          if (!isCode(item)) lines[k] = `${marker}\`${item}\`${dot}`
        }
      }
    }
    if (j > i) i = j - 1
  }
  return lines.join('\n')
}

// AsciiDoc inline markup that a code span does not protect: * (bold) and
// __ (italics).
const INLINE_MARKUP_IN_CODE = /\*|__/

/**
 * Format description by adding backticks around flags and code
 * @param {string} desc - Description text
 * @param {Object} [customTransformations] - Optional custom text transformations from overrides
 * @param {Object} [options] - Formatting options
 * @param {boolean} [options.skipTableConversion] - If true, skip automatic table conversion
 * @param {string[]} [options.tableHeaders] - Column names for converted two-column tables instead of Value and Description
 * @param {boolean} [options.skipListConversion] - If true, skip automatic list conversion
 * @returns {string} Formatted description
 */
function formatDescription(desc, customTransformations = null, options = {}) {
  if (!desc) return ''
  if (typeof desc !== 'string') return String(desc)

  let preProcessed = desc

  // === STEP 1: Apply merge patterns for broken inline code spans ===
  // These must run BEFORE protecting inline code, so they can fix patterns like:
  // `rpk command `-flag` rest` -> `rpk command -flag rest`
  if (customTransformations?.replacements) {
    const mergePatterns = customTransformations.replacements.filter(rule =>
      rule.description && rule.description.toLowerCase().includes('merge') &&
      rule.description.toLowerCase().includes('inline code')
    )

    for (const rule of mergePatterns) {
      try {
        const flags = rule.flags || 'g'
        const regex = new RegExp(rule.pattern, flags)
        preProcessed = noteRule(rule, preProcessed, preProcessed.replace(regex, rule.replacement))
      } catch (err) {
        console.warn(`⚠ Invalid merge pattern: ${rule.pattern}`)
        if (rule.description) console.warn(`  Description: ${rule.description}`)
        console.warn(`  Error: ${err.message}`)
      }
    }
  }

  // === STEP 1b: Detect and protect multi-line code/YAML blocks VERY EARLY ===
  // This must happen BEFORE single-line rpk conversion (STEP 1c) so multi-line
  // command examples are detected as blocks, not broken into pieces
  const earlyCodeBlocks = []
  preProcessed = convertIndentedCodeBlocksToAsciiDoc(preProcessed, earlyCodeBlocks)

  // === STEP 1c: Convert SINGLE-LINE indented commands to backticked inline code ===
  // Only applies to commands NOT already in code blocks (protected by STEP 1b)
  // This must happen BEFORE text transformations so paths inside commands don't get
  // individually backticked, creating nested placeholders that fail to restore.
  // Source often uses indentation for example commands:
  //     rpk cluster partitions balancer-status
  //     rpk cluster license set --path /home/file.license
  // Convert to:
  // `rpk cluster partitions balancer-status`
  // `rpk cluster license set --path /home/file.license`
  //
  // Also converts indented non-rpk shell commands (starting with common
  // commands): these are shell snippets that should be code, not prose.
  //
  // An indented line that continues a list item is prose, even when its
  // first word is "rpk" or "command". Converting it turned the list
  // continuation "  command again resumes from that phase. 'rpk shadow
  // status' reports the link" into one code span (rpk shadow failover,
  // v26.3.1-rc2).
  preProcessed = convertStandaloneIndentedCommands(preProcessed)

  // === STEP 2: Protect code blocks, xrefs, and inline code ===
  // Protect code blocks FIRST (before any transformations)
  const codeBlocks = []
  preProcessed = preProcessed.replace(/(\[,?[a-z]*\]\n)?----\n[\s\S]*?\n----/g, (match) => {
    const placeholder = `__CODE_BLOCK_${codeBlocks.length}__`
    codeBlocks.push(match)
    return placeholder
  })

  // Protect xref paths BEFORE inline code (xrefs may contain backticked link text)
  // This ensures the entire xref including link text is protected as a unit
  const xrefs = []
  preProcessed = preProcessed.replace(/xref:[^\[]+\[[^\]]*\]/g, (match) => {
    const placeholder = `__XREF_${xrefs.length}__`
    xrefs.push(match)
    return placeholder
  })

  // Protect inline code (backticked content)
  // Escape {word} (no hyphens) inside backtick spans — these are CLI format specifiers or
  // path placeholders, not AsciiDoc attribute refs (which use hyphens like {full-version}).
  // AsciiDoc single-backtick spans still apply attribute substitution, so {hex}/{namespace}/etc.
  // would expand to empty string without this escaping.
  const inlineCode = []
  preProcessed = preProcessed.replace(/`[^`]+`/g, (match) => {
    const placeholder = `__INLINE_CODE_${inlineCode.length}__`
    // Skip `+...+` passthrough spans — they already prevent attribute substitution
    const escaped = (match.startsWith('`+') && match.endsWith('+`'))
      ? match
      : match.replace(/\{([a-z_][a-z0-9_]*)\}/g, '\\{$1}')
    inlineCode.push(escaped)
    return placeholder
  })

  // Single-quoted JSON arguments ('{"topic":"oncall"}') are one literal.
  // Protect each whole, as a passthrough span so AsciiDoc leaves its quotes
  // alone; otherwise double-quote rules in the overrides turn each key and
  // value into its own code span, and the result is no longer JSON.
  preProcessed = preProcessed.replace(/'(?:\{\s*"|\[\s*["{])[^'\n]*[}\]]'/g, (match) => {
    const placeholder = `__INLINE_CODE_${inlineCode.length}__`
    inlineCode.push(`\`+${match}+\``)
    return placeholder
  })

  // === STEP 3: Apply remaining text transformations ===
  // Apply text transformations from overrides (textTransformations.replacements)
  // These are applied AFTER protecting code blocks so they don't affect code content
  // Note: Merge patterns were already applied in STEP 1
  if (customTransformations?.replacements) {
    const nonMergePatterns = customTransformations.replacements.filter(rule =>
      !rule.description || !rule.description.toLowerCase().includes('merge') ||
      !rule.description.toLowerCase().includes('inline code')
    )

    for (const rule of nonMergePatterns) {
      try {
        const flags = rule.flags || 'g'
        const regex = new RegExp(rule.pattern, flags)
        preProcessed = noteRule(rule, preProcessed, replaceOutsideCodeSpans(preProcessed, regex, rule.replacement))
      } catch (err) {
        console.warn(`⚠ Invalid replacement pattern: ${rule.pattern}`)
        if (rule.description) console.warn(`  Description: ${rule.description}`)
        console.warn(`  Error: ${err.message}`)
      }
    }
  }

  // Re-protect inline code after text transformations
  // Some transformations (like converting "rpk ..." to `rpk ...`) create new inline code
  // that needs protection before subsequent patterns run
  preProcessed = preProcessed.replace(/`[^`]+`/g, (match) => {
    const placeholder = `__INLINE_CODE_${inlineCode.length}__`
    inlineCode.push(match)
    return placeholder
  })

  // Convert numbered lists to AsciiDoc list format
  // This must be done BEFORE table conversion (lists are simpler patterns)
  preProcessed = convertNumberedListsToAsciiDoc(preProcessed, { skip: options.skipListConversion })

  // Convert indented bulleted definition lists to AsciiDoc-compliant format
  // Pattern: "  * Term: description" becomes "* `Term`: description"
  preProcessed = convertBulletedDefinitionListsToAsciiDoc(preProcessed, { skip: options.skipListConversion })

  // Convert indented columnar text to AsciiDoc tables
  const expandPlaceholders = line => line
    .replace(/__INLINE_CODE_(\d+)__/g, (m, n) => inlineCode[n])
    .replace(/__XREF_(\d+)__/g, (m, n) => xrefs[n])
  preProcessed = convertIndentedTablesToAsciiDoc(preProcessed, { skip: options.skipTableConversion, headers: options.tableHeaders, expand: expandPlaceholders })

  // The table conversion can emit a literal block (....) for a table with
  // three or more columns. It runs after the code-block protection above, so
  // protect its literal blocks the same way: later prose passes would
  // otherwise escape {provider} to \{provider} and add inline code inside it.
  // Its rows were already through step 2, so put back the inline code and
  // xrefs they held, as the source wrote them: a literal block shows text
  // verbatim and never needs the \{word} escape.
  preProcessed = preProcessed.replace(/(^|\n)(\.\.\.\.\n[\s\S]*?\n\.\.\.\.)(?=\n|$)/g, (match, lead, block) => {
    const placeholder = `__CODE_BLOCK_${codeBlocks.length}__`
    const restored = block
      .replace(/__INLINE_CODE_(\d+)__/g, (m, n) => {
        const code = inlineCode[n]
        // The JSON passthrough wrapper was added above, not by the source
        if (code.startsWith('`+\'') && code.endsWith('\'+`')) return code.slice(2, -2)
        return code.replace(/\\\{/g, '{')
      })
      .replace(/__XREF_(\d+)__/g, (m, n) => xrefs[n])
    codeBlocks.push(restored)
    return lead + placeholder
  })

  let protectedDesc = preProcessed

  // Apply custom inline code patterns (from overrides textTransformations.inlineCode)
  // Applied AFTER protecting existing code blocks/inline code to avoid double-wrapping
  if (customTransformations?.inlineCode) {
    for (const rule of customTransformations.inlineCode) {
      try {
        // Handle both string and object format
        const pattern = typeof rule === 'string' ? rule : rule.pattern
        const replacement = rule.replacement || '`$&`' // $& = entire match
        const flags = (typeof rule === 'object' ? rule.flags : null) || 'g'
        const regex = new RegExp(pattern, flags)

        protectedDesc = protectedDesc.replace(regex, (match, ...args) => {
          // Skip if this is a placeholder (already protected content)
          if (match.startsWith('__INLINE_CODE_') || match.startsWith('__CODE_BLOCK_')) {
            return match
          }

          // Apply the transformation
          if (rule.replacement) {
            // Custom replacement with capture group support
            return rule.replacement
              .replace(/\$(\d+)/g, (_, n) => args[parseInt(n) - 1] || '')
              .replace(/\$&/g, match)
          } else {
            // Default: wrap in backticks
            return `\`${match}\``
          }
        })
      } catch (err) {
        const patternStr = typeof rule === 'string' ? rule : rule.pattern
        console.warn(`⚠ Invalid inline code pattern: ${patternStr}`)
        if (typeof rule === 'object' && rule.description) {
          console.warn(`  Description: ${rule.description}`)
        }
        console.warn(`  Error: ${err.message}`)
      }
    }
  }

  // Re-protect any new inline code created by inlineCode transformations
  // This ensures newly backticked content is preserved through subsequent transformations
  protectedDesc = protectedDesc.replace(/`[^`]+`/g, (match) => {
    const placeholder = `__INLINE_CODE_${inlineCode.length}__`
    inlineCode.push(match)
    return placeholder
  })

  // Bare URLs become inline code: endpoints (http://localhost:9644) and links
  // alike are code values, and an unformatted URL in help prose reads as
  // broken markup. Not trailing sentence punctuation, and not a URL that is
  // already an AsciiDoc link macro (url[text]), which backticks would break.
  //
  // Protected as a placeholder straight away, before any other pass runs.
  // Every later pass matches inside a URL it does not know is one: the path
  // passes backticked /tmp/file out of https://host/tmp/file, the short-flag
  // pass took -a out of /foo-a/, and the issue-reference pass rewrote #NNNN
  // anchors into link macros.
  //
  // A docs.redpanda.com URL is always a link to a docs page, never a code
  // value, so it is protected but left bare: generateRpkDocs converts it into
  // an xref when it matches a page of the loaded docs components, and the
  // url-to-xref extension converts it at build time otherwise. Backticks
  // would make it a code span, which neither converts and which renders as
  // text rather than a link.
  protectedDesc = protectedDesc.replace(/(?<![`\w/]|\]\()https?:\/\/[^\s`<>"'()[\]]+/g, (url, offset, whole) => {
    if (whole[offset + url.length] === '[') return url // AsciiDoc link macro
    const trail = url.match(/[.,;:!?]+$/)
    const core = trail ? url.slice(0, -trail[0].length) : url
    if (core.length <= 'https://'.length) return url
    const placeholder = `__INLINE_CODE_${inlineCode.length}__`
    const decoded = decodeHtmlEntities(core)
    inlineCode.push(DOCS_SITE_URL_RX.test(decoded) ? decoded : `\`${decoded}\``)
    return placeholder + (trail ? trail[0] : '')
  })

  // Known top-level rpk subcommands (for accurate command detection)
  const rpkSubcommands = new Set([
    'ai', 'check', 'cloud', 'cluster', 'connect', 'container', 'debug',
    'generate', 'group', 'help', 'iotune', 'oxla', 'plugin', 'profile',
    'redpanda', 'registry', 'security', 'shadow', 'topic', 'transform', 'version',
    ...KNOWN_PLUGINS
  ])

  // Common prose words that indicate "rpk X" is NOT a command
  const proseWords = new Set([
    'a', 'an', 'and', 'or', 'the', 'is', 'was', 'are', 'were', 'will',
    'can', 'could', 'may', 'might', 'should', 'would', 'has', 'have',
    'had', 'does', 'do', 'did', 'with', 'from', 'to', 'for', 'of', 'by',
    'that', 'this', 'these', 'those', 'it', 'its'
  ])

  let result = convertMarkdownLists(decodeHtmlEntities(protectedDesc))
    // === NORMALIZE SOURCE DATA ISSUES ===
    // Fix fragmented backticks like `rpk` `--version` → rpk --version
    .replace(/`rpk`\s*`(--?[a-z][-a-z0-9]*)`/gi, 'rpk $1')
    // Remove single quotes around flags: '--flag' → --flag (backticks added later)
    // Also handles '--flag=value', '--flag/-f', '--flag help', and similar patterns
    .replace(/'(--[a-z][-a-z0-9]*(?:=[^'\s]+)?(?:\/-[a-z])?(?:\s+\w+)?)'/gi, '$1')
    .replace(/'(-[a-z])'/gi, '$1')
    // Single-quoted constants are code: state and enum names such as
    // 'FAILED_OVER' or 'ACTIVE' (rpk shadow failover). Uppercase only, so
    // quoted prose words keep their quotes.
    .replace(/(?<![\w'`])'([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)'(?![\w'`])/g, (match, name) => name.length > 1 ? `\`${name}\`` : match)
    // A single-quoted literal that holds AsciiDoc markup is code: the
    // wildcard '*' (two in one paragraph render the text between them in
    // bold, rpk security acl) and names such as '__key_schema_id' (two in
    // one paragraph lose their underscores to italics, rpk topic consume).
    // The passthrough pass at the end keeps the markup literal.
    .replace(/(?<![\w'`])'([^\s'`]*(?:\*|__)[^\s'`]*)'(?![\w'`])/g, '`$1`')
    // Drop a dangling example lead-in with nothing after it (upstream help
    // strings sometimes end mid-example, which would render as "for example,.")
    .replace(/[,;]?\s*\be\.g\.[\s,]*$/i, '')
    // Stray space before a closing parenthesis (upstream help typo)
    .replace(/ +\)/g, ')')
    // === STYLE GUIDE COMPLIANCE ===
    // "e.g.:" introduces a block; keep the colon instead of rendering ", :".
    // Horizontal whitespace only: crossing a newline would glue the next
    // line (often a code-block placeholder) onto this sentence.
    .replace(/,?[^\S\n]*\be\.g\.:[^\S\n]*/gi, ', for example: ')
    .replace(/, for example: $/gm, ', for example:')
    .replace(/\be\.g\.[^\S\n]*/gi, 'for example, ')
    .replace(/\bi\.e\.[^\S\n]*/gi, 'that is, ')
    // === TYPO CORRECTIONS ===
    // Fix "an" before consonant sounds (common source typos)
    .replace(/\ban\s+(prod|dev|test|local|remote|new|cluster|config|file)\b/gi, 'a $1')
    // Note: File name backticking moved after file path processing
    // === CAPITALIZATION ===
    // Capitalize "redpanda" when clearly referring to the product (not YAML config sections or commands)
    // Match: "redpanda" followed by product-context words
    .replace(/(?<!rpk\s)(?<![`\w-])redpanda(?=\s+(?:requirements?|will|settings?|binar(?:y|ies)|process(?:es)?|nodes?|has|cluster|Console|data|is|installations?|starts?|reverts?|expects?|ID|deployment))/gi, 'Redpanda')
    // Special case: "redpanda config file" (but not "rpk redpanda config" which is a command)
    .replace(/(?<!rpk\s)(?<![`\w-])redpanda\s+config\s+file/gi, 'Redpanda config file')
    // Capitalize at start of sentence
    .replace(/(^|[.!?]\s+)redpanda\b(?!\.yaml|data\/|section|-)/gim, '$1Redpanda')
    // Fix product name: "Redpanda cloud" → "Redpanda Cloud" (product name)
    .replace(/Redpanda\s+cloud\b/g, 'Redpanda Cloud')

  // === RPK COMMAND FORMATTING (known paths first, ground truth) ===
  // Wrap full multi-word command paths that exist in the generated tree
  // (e.g. "rpk ai run codex" -> `rpk ai run codex`). The heuristic formatter
  // below only ever matches "rpk <word>", so without this pass it wraps
  // `rpk` alone and splits the command in half. Matching against the real
  // tree means prose that merely resembles a command is never wrapped.
  // A path may wrap onto the next line of help text ("with rpk shadow\n
  // config generate"); the wrapped path joins into one span on one line,
  // or only `rpk` would be wrapped.
  if (knownCommandPaths.size > 0) {
    result = result.replace(/(?<![`\w])rpk((?:(?: |\n[ \t]*)[a-z][-a-z0-9]*)+)/g, (match) => {
      // [rpk, sep, token, sep, token, ...]
      const parts = match.split(/( |\n[ \t]*)/)
      const tokens = parts.filter((_, idx) => idx % 2 === 0)
      for (let n = tokens.length - 1; n >= 2; n--) {
        const path = tokens.slice(0, n + 1).join(' ')
        if (knownCommandPaths.has(path)) {
          const consumed = parts.slice(0, 2 * n + 1).join('')
          return `\`${path}\`` + match.slice(consumed.length)
        }
      }
      return match
    })
  }

  // === RPK COMMAND FORMATTING (context-aware) ===
  // Process "rpk X" patterns based on what follows
  result = result.replace(/(?<![`\w])rpk(\s+)([a-z][-a-z0-9]*)(?:\s+|(?=[.,;:!?)'"}\]]|$))/gi, (match, space, word, offset, str) => {
    const lowerWord = word.toLowerCase()

    // Skip wrapping when "rpk profile" refers to config profile, not the command
    // e.g., "your rpk profile" or "an rpk profile"
    if (lowerWord === 'profile') {
      const before = str.slice(Math.max(0, offset - 10), offset)
      if (/\b(your|an|the)\s+$/i.test(before)) {
        return match // Don't wrap - it's referring to the config profile concept
      }
    }

    // If followed by a prose word, only wrap "rpk"
    if (proseWords.has(lowerWord)) {
      return '`rpk`' + space + word + (match.endsWith(word) ? '' : match.slice(match.lastIndexOf(word) + word.length))
    }

    // If it's a known rpk subcommand, check what follows to decide
    if (rpkSubcommands.has(lowerWord)) {
      // Look ahead to see if there's more text after this
      const remaining = str.slice(offset + match.length).trimStart()

      // If followed by a flag, wrap "rpk subcommand" together (will be handled by flag regex)
      if (/^--?[a-z]/i.test(remaining)) {
        return match // Let the rpk+flag regex handle it
      }

      // If followed by more words, check if they look like prose or commands
      const nextWordMatch = remaining.match(/^([a-z][-a-z0-9]*)/i)
      if (nextWordMatch) {
        const nextWord = nextWordMatch[1].toLowerCase()
        // Words ending in common noun suffixes are likely prose, not commands
        // e.g., "authentications", "clusters", "configurations", "settings"
        if (/(?:tions?|ments?|ings?|ers?|ors?|ies|s)$/i.test(nextWord) && !rpkSubcommands.has(nextWord)) {
          // A plugin is named as a noun, so "the rpk ai environment" and
          // "rpk ai points ..." name the plugin: wrapping rpk alone splits it
          // into `rpk` ai. A core subcommand before a noun can be an
          // adjective ("rpk cloud authentications"), so it keeps the rule below.
          if (KNOWN_PLUGINS.includes(lowerWord)) {
            return '`rpk ' + word + '`' + (match.endsWith(word) ? '' : match.slice(match.lastIndexOf(word) + word.length))
          }
          // It's prose like "rpk cloud authentications" - just wrap rpk
          return '`rpk`' + space + word + (match.endsWith(word) ? '' : match.slice(match.lastIndexOf(word) + word.length))
        }
      }

      // At end of phrase or followed by punctuation - wrap together
      if (!remaining || /^[.,;:!?)'"}\]]/.test(remaining)) {
        return '`rpk ' + word + '`' + (match.endsWith(word) ? '' : match.slice(match.lastIndexOf(word) + word.length))
      }

      // Default: just wrap rpk alone to be safe
      return '`rpk`' + space + word + (match.endsWith(word) ? '' : match.slice(match.lastIndexOf(word) + word.length))
    }

    // Unknown word - conservatively just wrap "rpk"
    return '`rpk`' + space + word + (match.endsWith(word) ? '' : match.slice(match.lastIndexOf(word) + word.length))
  })

  // Wrap rpk with flags: rpk --version, rpk -v
  result = result.replace(/(?<![`\w])rpk\s+(--?[a-z][-a-z0-9]*)/gi, '`rpk $1`')

  // Add backticks around standalone flags (with optional =value)
  // Don't wrap flags that are inside backticks OR immediately after "rpk "
  // Split by backticks to process only content outside of backticked sections
  const flagParts = result.split('`')
  result = flagParts.map((part, i) => {
    // Even indices are outside backticks, odd indices are inside
    if (i % 2 === 0) {
      // Outside backticks - apply flag wrapping
      // Include =value when present (e.g., --format=json, --var=KEY=VALUE),
      // and every segment of a dotted name (--local-config.a.b=false).
      // A flag family glob (--teams-*) is one span too, as a passthrough:
      // two plain spans holding * render the text between them in bold.
      // A quote never belongs to the value: it closes a quoted flag.
      return part.replace(/(?<!rpk\s)(--[a-z][-a-z0-9]*(?:\.[a-z][-a-z0-9]*)*(?:=[^\s,;.)\]']+)?)(?<=-)(\*)|(?<!rpk\s)(--[a-z][-a-z0-9]*(?:\.[a-z][-a-z0-9]*)*(?:=[^\s,;.)\]']+)?)/gi,
        (match, globFlag, star, flag) => globFlag ? `\`+${globFlag}*+\`` : `\`${flag}\``)
    } else {
      // Inside backticks - don't modify
      return part
    }
  }).join('`')
  // A short flag starts a token and ends it: the -v in guardrails-v2 is part
  // of a name, not a flag.
  result = result.replace(/(?<![\w`-])(-[a-zA-Z])(?![\w-])/g, '`$1`')

  // A bare command followed by its flags ("run rpk topic list -r") is one
  // command, but the passes above wrap the command path and each flag
  // separately. Merge flag spans into the command span before them:
  // `rpk topic list` `-r` -> `rpk topic list -r`. The quoted form never
  // splits, because its whole span is protected before flags are wrapped.
  let merged
  do {
    merged = result
    result = result.replace(/`(rpk(?: [a-z][-a-z0-9]*)+(?: -{1,2}[a-zA-Z][-a-zA-Z0-9]*)*)` `(-{1,2}[a-zA-Z][-a-zA-Z0-9]*)`/g, '`$1 $2`')
  } while (result !== merged)

  // Add backticks around environment variables
  result = result.replace(/(?<!`)(\$[A-Z_][A-Z0-9_]*)/g, '`$1`')

  // Merge backticked environment variables with adjacent paths
  // e.g., `$HOME`/.local/bin → `$HOME/.local/bin`
  // The continuation excludes a trailing ) . , ; : ! ? so sentence punctuation
  // immediately after the path (no space) lands outside the code span instead
  // of being swallowed into it, e.g. "...(defaults to `$HOME/.local/bin)`" or
  // "...saved in `$HOME/.local/bin.` This" -- both published on
  // rpk-plugin-install.adoc before this fix. The continuation past the slash
  // is optional, so a bare trailing slash ($HOME/, $PWD/ -- both real in the
  // rpk source) still merges into `$HOME/` instead of staying split as
  // `$HOME`/.
  result = result.replace(/`(\$[A-Z_][A-Z0-9_]*)`(\/(?:[^\s`]*[^\s`).,;:!?])?)/g, '`$1$2`')

  // Add backticks around file paths (but not if already backticked)
  // Must check both the slash and the path aren't already inside backticks.
  // Like the $HOME merge above, a path may not END in sentence punctuation,
  // so "...in ~/.config/rpk/rpk.yaml." puts the period outside the span
  // instead of publishing `~/.config/rpk/rpk.yaml.`.
  result = result.replace(/(?<![`/])(\/(?:etc|var|usr|home|tmp)\/(?:[^\s,)`]*[^\s,)`.;:!?])?)/g, '`$1`')
  result = result.replace(/(?<![`/])((?:etc|var|usr|home|tmp)\/(?:[^\s,)`]*[^\s,)`.;:!?])?)/g, '`$1`')

  // Add backticks around home directory paths (~/.bashrc, ~/.zshrc, ~/.config/...)
  result = result.replace(/(?<![`\w])(~\/\.(?:[^\s,;:)`]*[^\s,;:)`.!?])?)/g, '`$1`')

  // Add backticks around relative paths under a dot folder (.claude/skills,
  // .redpanda/skills.yaml). Bare, such a path at the start of a table cell
  // or line is an AsciiDoc block title, and Asciidoctor drops it (rpk ai
  // skill sync). Prose segments only, so paths already in a span are kept.
  // A path that follows a quote, < or = is left alone: the span would
  // swallow the closing quote or bracket, or start in the middle of a token.
  result = result.split(/(`[^`]*`)/).map((segment, idx) =>
    idx % 2 === 1 ? segment : segment.replace(/(?<![\w/~.$\\"'<=-])(\.[a-z][\w-]*\/(?:[^\s,;:)`]*[^\s,;:)`.!?])?)/gi, '`$1`')
  ).join('')

  // Add backticks around common package names
  result = result.replace(/(?<![`\w-])(bash-completion)(?![`\w-])/g, '`$1`')

  // Add backticks around standalone file names (not inside paths)
  result = result.replace(/(?<![`/])(redpanda\.yaml|rpk\.yaml)(?!`)/gi, '`$1`')

  // Add backticks around internal topic names (_redpanda.transform_logs,
  // _redpanda.audit_log, ...). The leading underscore is also an AsciiDoc
  // italics delimiter, so these must never render as bare prose.
  result = result.replace(/(?<![`\w/])(_redpanda(?:\.[a-z_]+)+)(?!`)/g, '`$1`')

  // snake_case names (default_topic_partitions, rpk.admin_api) and other
  // absolute paths (/v1/brokers) are code too. CLI help text holds no
  // backticks (pflag reads the first span of a flag usage as the --help
  // value placeholder), so the page adds them. The same patterns drive the
  // lint rule missing-inline-code, which is why the rpk and connect
  // surfaces declare these kinds in convention.auto_inline_code.
  result = formatInlineCode(result, { kinds: ['identifier', 'path'] })

  // The identifier pass wraps the snake_case items of an enumeration and
  // leaves the one-word items bare ("one of disabled, `write_only`,
  // `read_only`, full, `read_replica`"; rpk redpanda tune's "* clocksource"
  // between "* `aio_events`" and "* `disk_irq`"). Items of one list are one
  // kind of value: set all of them as code.
  result = wrapWholeEnumerations(result, code => /_/.test(code.replace(/__INLINE_CODE_(\d+)__/g, (m, n) => inlineCode[n] || '')))

  // Add backticks around standalone "rpk" (at end of phrase, before punctuation)
  // Also exclude rpk inside paths (preceded by /) and inside a dotted name
  // (preceded by .), like the .rpk.ac- plugin prefix. The punctuation must
  // end the token: rpk.admin_api is a config key, not the binary.
  result = result.replace(/(?<![`\w/.])rpk(?=\s*[.,;:!?)'"}\]]+(?:\s|$)|\s*$)/g, '`rpk`')

  // Convert GitHub issue/PR references to clickable links
  // Pattern: #NNNN (4+ digits) when not inside backticks or code
  // e.g., "(see #2904)" → "(see https://github.com/redpanda-data/redpanda/issues/2904[#2904])"
  result = result.replace(/(?<![`\w])#(\d{4,})(?![`\w])/g, 'https://github.com/redpanda-data/redpanda/issues/$1[#$1]')

  // Escape template placeholders like {name} in prose: Asciidoctor would
  // consume them as attribute references and drop them from the output.
  // Backtick spans can hold raw code at this stage, so only prose segments
  // between spans are touched. {vbar} stays: it is a real attribute used to
  // escape pipes in table cells.
  result = result.split(/(`[^`]*`)/).map((segment, idx) =>
    idx % 2 === 1 ? segment : segment.replace(/(?<![\\`\w{]){([a-z][\w-]{0,30})}/g, (match, token) =>
      token === 'vbar' ? match : `\\{${token}}`)
  ).join('')

  // Restore early code blocks FIRST (from indented command/YAML detection)
  // This must happen before inline code restoration so that placeholders
  // inside the early code blocks (like __INLINE_CODE_X__) get resolved
  // Use function replacements to prevent $ special-pattern interpretation (e.g. `$` → before-match)
  earlyCodeBlocks.forEach((block, i) => {
    const transformed = applyTextTransformations(block, customTransformations, { code: true })
    result = result.replace(`__EARLY_CODE_BLOCK_${i}__`, () => transformed)
  })

  // Restore inline code. Spans are verbatim, but rules flagged applyToCode
  // (like the rpai -> rpk ai binary-name rewrite) must reach them the same
  // way they reach code blocks, or the internal binary name survives in
  // published spans like `rpai auth token`.
  // Restore in descending order: a later span can contain an earlier one's
  // placeholder (a rule wrapped a span around it), and restoring the outer
  // span first brings the inner placeholder back before its turn.
  // An inner span restored inside an outer one is spliced in without its own
  // backticks, so one span survives: `a `+b+`` would otherwise leave three
  // backticks after the double-backtick cleanup below, and a stray literal
  // backtick in the published span.
  for (let i = inlineCode.length - 1; i >= 0; i--) {
    const transformed = applyTextTransformations(inlineCode[i], customTransformations, { code: true })
    result = result.replace(`__INLINE_CODE_${i}__`, (match, offset, whole) => {
      const insideSpan = ((whole.slice(0, offset).match(/`/g) || []).length % 2) === 1
      const delimited = transformed.length > 1 && transformed.startsWith('`') && transformed.endsWith('`')
      return insideSpan && delimited ? transformed.slice(1, -1) : transformed
    })
  }

  // Restore xrefs
  xrefs.forEach((xref, i) => {
    result = result.replace(`__XREF_${i}__`, () => xref)
  })

  // Restore code blocks
  codeBlocks.forEach((block, i) => {
    result = result.replace(`__CODE_BLOCK_${i}__`, () => block)
  })

  // Clean up double backticks (moved AFTER restoration to catch nested backticks)
  result = result.replace(/``+/g, '`')

  // A dotfile name is code as a whole: filename rules that match from the
  // first letter leave the leading dot outside the span (".`bootstrap.yaml`"
  // on rpk redpanda start). Only a dot that starts a word moves inside, so a
  // sentence-final period before a span is untouched, and only before a
  // file name (a span with an extension).
  result = result.replace(/(^|[\s(["'])\.`([^`\s]+\.[A-Za-z0-9]+)`/gm, '$1`.$2`')

  // Final pass: escape {word} (no hyphens) inside any backtick spans that were created
  // dynamically during processing (after the initial inline-code protection step).
  // Skip `+...+` passthrough spans — they already prevent attribute substitution.
  // Use negative lookbehind (?<!\\) to avoid double-escaping already-escaped \{word}.
  result = result.replace(/`[^`]+`/g, match => {
    if (match.startsWith('`+') && match.endsWith('+`')) return match
    return match.replace(/(?<!\\)\{([a-z_][a-z0-9_]*)\}/g, '\\{$1}')
  })

  // Escape {word} (no hyphens) in AsciiDoc table cell lines that come from pre-formatted
  // AsciiDoc in CLI descriptions (e.g. format specifier tables with {hex}, {json}).
  // These never pass through backtick-span protection, so they need a separate pass.
  result = result.replace(/^\|(.*)$/gm, (match, cellContent) => {
    if (!/(?<!\\)\{[a-z_][a-z0-9_]*\}/.test(cellContent)) return match
    return '|' + cellContent.replace(/(?<!\\)\{([a-z_][a-z0-9_]*)\}/g, '\\{$1}')
  })

  // A Value/Description table sets its value column in monospace (1m), so
  // code spans the flag and path passes added inside a value cell nest code
  // inside code ("|`-t` 2022-02-14:1h", rpk topic analyze). Drop them; the
  // cell already reads as code. A passthrough span (`+...+`) stays: it
  // keeps {word} from being read as an attribute.
  result = result.replace(/^\[cols="1m,1a"\]\n\|===\n[\s\S]*?\n\|===$/gm, table => table.replace(
    /^\|(.*?) \|(?=\S)/gm,
    (row, value) => `|${value.replace(/`(?!\+)([^`]+)`/g, '$1')} |`
  ))

  // A code span still gets AsciiDoc's inline formatting, so * and __ inside
  // one pair up with the next one in the paragraph: the text between them
  // renders in bold or italics and the characters are dropped. Write such a
  // span as a literal passthrough (`+...+`). A span that holds + (it would
  // end the passthrough early), an escaped or attribute brace (a
  // passthrough would print the backslash and leave {vbar} unresolved), or
  // that is a passthrough already, stays as it is.
  result = result.replace(/(?<!`)`([^`\n]+)`(?!`)/g, (match, code) =>
    INLINE_MARKUP_IN_CODE.test(code) && !/[+{\\]/.test(code) ? `\`+${code}+\`` : match)

  // Remove trailing period after backticked commands on their own line
  // e.g., "`rpk cluster status`." → "`rpk cluster status`"
  // Only consume trailing spaces, not newlines (to preserve paragraph breaks)
  result = result.replace(/^(`[^`]+`)\.[ \t]*$/gm, '$1')

  // A possessive straight after a code span ("`rpk ai`'s credentials file")
  // leaves a constrained span AsciiDoc does not close: the backtick is
  // followed by a word character, so the text renders as "`rpk ai’s". The
  // unconstrained form, double backticks, closes anywhere.
  result = result.replace(/(?<![`\w])`([^`\n]+)`(?=['\u2019]s\b)/g, '``$1``')

  // A placeholder left in the output means a span was captured inside
  // another one and never restored, and the text around it is lost. Fail
  // the generation instead of publishing it.
  const leaked = result.match(/__(?:EARLY_CODE_BLOCK|CODE_BLOCK|INLINE_CODE|XREF)_\d+__/)
  if (leaked) {
    throw new Error(`formatDescription left placeholder ${leaked[0]} unrestored in: ${JSON.stringify(desc)}`)
  }

  return result
}

/**
 * Format usage string - convert [PLACEHOLDER] to <placeholder>
 *
 * rpk's own commands write every positional argument as [UPPERCASE],
 * required or not, so those become <lowercase>. Plugin commands follow
 * cobra's convention instead: <name> is required and [NAME] is optional.
 * For them, [NAME] keeps its brackets and is lowercased, the way an
 * optional argument such as `rpk generate [template]` already renders.
 * @param {string} usage - Usage string from rpk
 * @param {Object} [options]
 * @param {boolean} [options.plugin] - The usage belongs to a plugin command
 * @returns {string} Formatted usage string
 */
function formatUsage(usage, { plugin = false } = {}) {
  if (!usage) return ''
  // Convert [UPPERCASE-PLACEHOLDER] to <lowercase-placeholder>
  // But keep [flags] as-is since that's the standard convention
  return usage.replace(/\[([A-Z][-A-Z0-9_]*(?:\.\.\.)?)\]/g, (match, placeholder) => {
    return plugin
      ? '[' + placeholder.toLowerCase() + ']'
      : '<' + placeholder.toLowerCase() + '>'
  })
}

/**
 * Format EXAMPLES section - convert indented commands and inline code to AsciiDoc code blocks.
 *
 * Handles the standard Go CLI example format where each group is separated by a blank line,
 * comment lines (# ...) describe the example, and command lines follow:
 *
 *   # Description of the example
 *   rpk some command --flag
 *
 *   # Another example
 *   rpk other command
 *   rpk other command --variant
 *
 * Comments become plain text descriptions; consecutive command lines share one code block.
 *
 * @param {string} text - Examples text with indented commands or inline code
 * @returns {string} Formatted examples with code blocks
 */
function formatExamples(text) {
  if (!text) return text

  const lines = text.split('\n')
  const result = []
  let i = 0
  // Language for the next code block. A comment that is only a file name, such as
  // "# github.yaml", introduces a manifest rather than a shell command.
  let blockLang = 'bash'

  while (i < lines.length) {
    const line = lines[i]
    const isIndented = INDENTED_EXAMPLE_RE.test(line)

    if (isIndented && line.trim().startsWith('#')) {
      // Comment line — render as a description paragraph outside the code block
      const comment = line.trim().replace(/^#\s*/, '')
      const fileMatch = comment.match(/^[\w.+/-]+\.(ya?ml|json)$/i)
      blockLang = fileMatch ? (fileMatch[1].toLowerCase() === 'json' ? 'json' : 'yaml') : 'bash'
      result.push(comment)
      i++
    } else if (isIndented) {
      // Command line — collect all consecutive command lines into one code block
      // (stops at a blank line or a comment line). Dedent by the run's minimum
      // indent rather than trimming each line, so multi-line commands with
      // backslash continuations keep their relative indentation.
      const run = []
      while (i < lines.length && INDENTED_EXAMPLE_RE.test(lines[i]) && !lines[i].trim().startsWith('#')) {
        run.push(lines[i])
        i++
      }
      const minIndent = Math.min(...run.map(l => l.match(/^\s*/)[0].length))
      result.push(`[,${blockLang}]`)
      blockLang = 'bash'
      result.push('----')
      run.forEach(l => result.push(l.slice(minIndent)))
      result.push('----')
    } else if (/^\s*`rpk .+`\s*$/.test(line)) {
      // Inline backticked command on its own line - convert to code block
      const command = line.trim().replace(/^`|`$/g, '')
      result.push('')
      result.push('[,bash]')
      result.push('----')
      result.push(command)
      result.push('----')
      blockLang = 'bash'
      i++
    } else if (i + 1 < lines.length && /^\s*`rpk .+`\s*$/.test(lines[i + 1])) {
      // Description followed by backticked command on next line
      // Remove trailing colon from description if present
      const description = line.replace(/:$/, '.')
      const command = lines[i + 1].trim().replace(/^`|`$/g, '')
      result.push(description)
      result.push('')
      result.push('[,bash]')
      result.push('----')
      result.push(command)
      result.push('----')
      blockLang = 'bash'
      i += 2
    } else {
      // Regular line (blank line, non-indented description text, etc.)
      result.push(line)
      i++
    }
  }

  return result.join('\n')
}

/**
 * Filter out specific examples from raw EXAMPLES section content
 * @param {string} text - Raw examples text (before formatting)
 * @param {string[]} excludePatterns - Array of regex patterns to exclude
 * @returns {string} Filtered examples text
 */
function filterExamples(text, excludePatterns) {
  if (!text || !excludePatterns || excludePatterns.length === 0) return text

  const patterns = excludePatterns.map(p => new RegExp(p, 'i'))
  const matches = s => patterns.some(pattern => pattern.test(s))
  const isCommand = l => INDENTED_EXAMPLE_RE.test(l) && !l.trim().startsWith('#')
  const lines = text.split('\n')
  const filteredLines = []
  let i = 0

  // Filter whole examples. An example is its caption (prose lines, or
  // indented "# comment" lines as rpk ai and rpk k8s write them) and the
  // indented commands after it. Each command is matched on its own, joined
  // across trailing backslashes, so excluding one command of a run keeps
  // the others. A caption that matches drops its whole example, and a
  // caption whose commands are all dropped goes with them.
  while (i < lines.length) {
    if (lines[i].trim() === '') {
      filteredLines.push(lines[i])
      i++
      continue
    }
    const caption = []
    while (i < lines.length && lines[i].trim() !== '' && !isCommand(lines[i])) caption.push(lines[i++])
    const commands = []
    while (i < lines.length && isCommand(lines[i])) {
      const command = [lines[i++]]
      while (/\\\s*$/.test(command[command.length - 1]) && i < lines.length && lines[i].trim() !== '') command.push(lines[i++])
      commands.push(command)
    }
    if (caption.some(l => matches(l.trim()))) continue
    // Match on the command as one line, without the continuation backslashes.
    const kept = commands.filter(command => !matches(command.map(l => l.trim().replace(/\s*\\$/, '')).join(' ')))
    if (commands.length > 0 && kept.length === 0) continue
    filteredLines.push(...caption, ...kept.flat())
  }

  // Clean up multiple consecutive blank lines. Trim blank lines only, so the
  // first example keeps its indentation.
  return trimBlankLines(filteredLines.join('\n').replace(/\n(?:[ \t]*\n){2,}/g, '\n\n'))
}

// A column header row of sample output: two or more all-caps tokens
// separated by runs of 2+ spaces ("PARTITION      MOVING-TO  COMPLETION-%").
const OUTPUT_HEADER_ROW_RE = /^[ \t]*[A-Z][A-Z0-9_%-]*(?:[ ]{2,}[A-Z][A-Z0-9_%-]*)+[ \t]*$/

/**
 * Whether lines[i] is the title of a sample output table: an all-caps line
 * underlined with = or -, followed by a column header row.
 * @param {string[]} lines
 * @param {number} i
 * @returns {boolean}
 */
function isUnderlinedOutputTitle(lines, i) {
  return /^[A-Z][A-Z0-9 &/-]*[A-Z0-9]$/.test(lines[i] || '') &&
    /^\s*(={3,}|-{3,})\s*$/.test(lines[i + 1] || '') &&
    OUTPUT_HEADER_ROW_RE.test(lines[i + 2] || '')
}

/**
 * Parse ALL CAPS sections from description
 * @param {string} desc - Description text
 * @returns {Object} { mainDescription, sections }
 */
function parseDescriptionSections(desc) {
  if (!desc) return { mainDescription: '', sections: {} }
  if (typeof desc !== 'string') {
    return { mainDescription: String(desc), sections: {} }
  }

  const lines = desc.split('\n')
  const sections = {}
  let currentSection = null
  let currentContent = []
  const mainLines = []

  let skipNext = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (skipNext) {
      skipNext = false
      continue
    }
    // Check for ALL CAPS header (at least 2 chars, possibly with spaces, hyphens, slashes, or ampersands)
    // Examples: "FIELDS", "BALANCER STATUS", "PRODUCER ID & EPOCH"
    // A line with runs of multiple spaces is a column-header row of aligned
    // sample output (for example "PARTITION      REASON"), not a section
    // header, so leave it in the content.
    let headerMatch = /  /.test(line) ? null : line.match(/^([A-Z][A-Z\s\-\/&]{0,}[A-Z])$/)
    // An all-caps line directly after a "$ command" invocation is the title
    // of that command's sample output (for example "DECOMMISSION PROGRESS"),
    // not a section header. Splitting there would strand the invocation in
    // one section and its output table in another.
    if (headerMatch) {
      for (let p = i - 1; p >= 0; p--) {
        if (lines[p].trim() === '') break
        if (/^\$\s/.test(lines[p])) { headerMatch = null; break }
      }
    }
    // So is an underlined all-caps title whose next line is a column header
    // row ("REALLOCATION FAILURE DETAILS" / "====" / "PARTITION    REASON",
    // rpk cluster brokers decommission-status): sample output, even with no
    // "$ command" before it.
    if (headerMatch && isUnderlinedOutputTitle(lines, i)) headerMatch = null
    if (headerMatch) {
      // Help text often underlines section titles with a run of = or -
      // characters. Consume the underline: left in the content, a line of
      // 4+ = or - is an AsciiDoc block delimiter and breaks the page
      // (unterminated example block).
      if (i + 1 < lines.length && /^\s*(={3,}|-{3,})\s*$/.test(lines[i + 1])) {
        skipNext = true
      }
      // Save previous section
      if (currentSection) {
        // Preserve indentation: only remove leading/trailing blank lines, not spaces
        sections[currentSection] = trimBlankLines(currentContent.join('\n'))
      }
      currentSection = headerMatch[1].trim()
      currentContent = []
    } else if (currentSection) {
      currentContent.push(line)
    } else {
      mainLines.push(line)
    }
  }

  // Save last section
  if (currentSection) {
    // Preserve indentation: only remove leading/trailing blank lines, not spaces
    sections[currentSection] = trimBlankLines(currentContent.join('\n'))
  }

  const delimiterRun = /^\s*(={4,}|-{4,})\s*$/
  for (const [name, body] of Object.entries(sections)) {
    if (body.split('\n').some(l => delimiterRun.test(l))) {
      console.warn(`Warning: section "${name}" contains a bare =/- delimiter run; it may break AsciiDoc rendering`)
    }
  }

  return {
    mainDescription: mainLines.join('\n').trim(),
    sections
  }
}

/**
 * Remove leading and trailing blank lines while preserving line indentation
 * @param {string} text - Input text
 * @returns {string} Text with blank lines removed from start/end
 */
function trimBlankLines(text) {
  if (!text) return ''
  // Split into lines
  const lines = text.split('\n')
  // Find first non-blank line
  let start = 0
  while (start < lines.length && /^\s*$/.test(lines[start])) {
    start++
  }
  // Find last non-blank line
  let end = lines.length - 1
  while (end >= start && /^\s*$/.test(lines[end])) {
    end--
  }
  // Return the slice, joined
  if (start > end) return ''
  return lines.slice(start, end + 1).join('\n')
}

/**
 * Ensure description ends with a period
 * @param {string} desc - Description text
 * @returns {string} Description ending with period
 */
function ensurePeriod(desc) {
  if (!desc) return ''
  const trimmed = desc.trim()
  if (!trimmed) return ''

  // Delimited blocks (----, ....) are verbatim and can hold blank lines, so
  // split them out before splitting the text into paragraphs. Splitting on
  // blank lines first added a period to, and dropped the indent of, a chunk
  // inside a listing.
  const parts = splitDelimitedBlocks(trimmed)
  // Each piece remembers whether a blank line came before it, so a line
  // that directly follows a block (endif::[] after a listing) stays there.
  const out = []
  parts.forEach((part, idx) => {
    if (part.block) {
      out.push({ text: part.text, tight: idx > 0 && !part.gapBefore })
      return
    }
    // A paragraph that runs straight into a block and resumes after it in
    // lowercase is one sentence ("...the returned root directory in" /
    // path / "where revision is..."). It needs no period before the block.
    const next = parts[idx + 1]
    const after = parts[idx + 2]
    const continuesAfterBlock = next && next.block && after && !after.block && /^[a-z]/.test(after.text.trim())
    const paragraphs = part.text.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)
    paragraphs.forEach((p, n) => {
      const last = n === paragraphs.length - 1
      out.push({ text: last && continuesAfterBlock ? p : ensureParagraphPeriod(p), tight: n === 0 && idx > 0 && !part.gapBefore })
    })
  })
  return out.map((o, i) => (i === 0 ? '' : o.tight ? '\n' : '\n\n') + o.text).join('')
}

// A bulleted list item line (-, *, **). A numbered list still gets a
// closing period on its last item, as it always has.
const BULLET_LINE_RE = /^\s*(?:-|\*{1,5})\s+\S/

/**
 * Add a closing period to one paragraph of prose, if it needs one.
 * @param {string} p - Paragraph, trimmed
 * @returns {string}
 */
function ensureParagraphPeriod(p) {
  // Don't modify lines that are clearly code or formatting (start with special chars)
  // Also skip list items (bullets and numbered lists)
  if (/^[|=\[\]*\-0-9]/.test(p)) return p
  // A preprocessor directive (endif::[]) is markup, not a sentence
  if (/^(?:ifn?def|ifeval|endif)::.*\]$/.test(p.split('\n').pop().trim())) return p
  // Only the end of the paragraph can need a period. A paragraph that holds
  // a list keeps its lines as written: a line before a list item, or a line
  // inside one, is usually a wrapped sentence ("...use 'tiered_v2', and" /
  // "updates the default..."), and a period there broke it in two.
  const lines = p.split('\n')
  if (lines.some((l, i) => i > 0 && BULLET_LINE_RE.test(l))) {
    const lastItem = lines.reduce((acc, l, i) => (i > 0 && BULLET_LINE_RE.test(l) ? i : acc), -1)
    // The paragraph ends inside the list (the last item, or a wrapped or
    // indented continuation of it): list items keep their own punctuation.
    const tail = lines.slice(lastItem + 1)
    if (tail.length === 0 || tail.every(l => /^\s/.test(l))) return p
  }
  // Colons introduce what follows and semicolons separate list items, so
  // neither gets a period.
  if (/[.!?:;]$/.test(p)) return p
  // A paragraph that is only a backticked command is a command reference,
  // not a sentence.
  if (/^`[^`]+`$/.test(p)) return p
  return p + '.'
}

/**
 * Split text into prose and delimited blocks. A block is a ---- or ....
 * delimited listing with an optional attribute line ([,bash], [.no-copy])
 * right before it, and runs to the matching closing delimiter.
 * @param {string} text
 * @returns {Array<{block: boolean, text: string}>}
 */
function splitDelimitedBlocks(text) {
  const lines = text.split('\n')
  const parts = []
  let prose = []
  let gapBefore = false
  const flush = () => {
    const leading = prose.length > 0 && prose[0].trim() === ''
    const t = prose.join('\n').trim()
    if (t) parts.push({ block: false, text: t, gapBefore: gapBefore || leading })
    if (t) gapBefore = prose[prose.length - 1].trim() === ''
    else if (prose.length) gapBefore = true
    prose = []
  }
  for (let i = 0; i < lines.length; i++) {
    const delim = lines[i].trim()
    if (delim === '----' || delim === '....') {
      let close = i + 1
      while (close < lines.length && lines[close].trim() !== delim) close++
      if (close < lines.length) {
        const block = []
        if (prose.length && /^\[[^\]]*\]$/.test(prose[prose.length - 1].trim())) block.push(prose.pop())
        flush()
        block.push(...lines.slice(i, close + 1))
        parts.push({ block: true, text: block.join('\n'), gapBefore })
        gapBefore = false
        i = close
        continue
      }
    }
    prose.push(lines[i])
  }
  flush()
  return parts
}

/**
 * Convert command path to dashified filename
 * @param {string} commandPath - Command path (e.g., "rpk topic create")
 * @returns {string} Dashified path (e.g., "rpk-topic-create")
 */
function dashify(commandPath) {
  return commandPath.replace(/\s+/g, '-')
}

/**
 * Cap description to first two sentences
 * @param {string} desc - Full description
 * @returns {string} Short description
 */
/**
 * Collapse runs of three or more newlines to a single blank line, except
 * inside AsciiDoc delimited blocks (----, ====, ...., |===, and -- open
 * blocks), where blank lines are content.
 * @param {string} text - Rendered page content
 * @returns {string}
 */
function collapseBlankLines(text) {
  const lines = text.split('\n')
  const out = []
  let inBlock = false
  let blockDelim = null
  let blankRun = 0

  for (const line of lines) {
    const trimmed = line.trimEnd()
    const isDelim = /^(-{4,}|={4,}|\.{4,}|\|===|--)$/.test(trimmed)
    if (isDelim) {
      if (!inBlock) {
        inBlock = true
        blockDelim = trimmed
      } else if (trimmed === blockDelim || (blockDelim === '|===' && trimmed === '|===')) {
        inBlock = false
        blockDelim = null
      }
    }

    if (!inBlock && trimmed === '') {
      blankRun++
      if (blankRun > 1) continue
    } else {
      blankRun = 0
    }
    out.push(line)
  }

  return out.join('\n')
}

function capToTwoSentences(desc) {
  if (!desc) return ''
  if (typeof desc !== 'string') return String(desc)

  // Remove section headers and content after them (for overrides that include full content)
  // Pattern: matches == Section Header and everything after it
  let cleaned = desc.replace(/\s*==\s+.+$/s, '')

  // Delimited code/output blocks never belong in a summary. Indented help
  // examples are converted to [,text]/[,bash]/[.no-copy] blocks before this
  // runs. A block introduced by a colon ends the summary there (the prose
  // after it would read as a non sequitur without the sample); otherwise
  // drop the block and keep the surrounding prose.
  const blockRe = /\n?\[[^\]\n]*\]\n----\n[\s\S]*?\n----|\n----\n[\s\S]*?\n----/
  const firstBlock = cleaned.match(blockRe)
  if (firstBlock && /:\s*$/.test(cleaned.slice(0, firstBlock.index))) {
    cleaned = cleaned.slice(0, firstBlock.index)
  } else {
    cleaned = cleaned.replace(new RegExp(blockRe.source, 'g'), '')
  }

  // Remove indented content (tables, lists, etc.) after colons before sentence detection
  // Pattern: text ending with colon, optionally followed by blank line, then indented content
  // Examples:
  //   "Retrieve license information:\n\n    Org:    description\n    Type:   description" (with blank line)
  //   "Loggers are discovered by, in order:\n  1. First\n  2. Second" (no blank line)
  // Should both become: "Text ending with colon:"
  // The pattern matches: colon, optional whitespace/newlines, then indented content
  cleaned = cleaned.replace(/:\s*\n+[ \t]+.+$/s, ':')
  // A list after a lead-in ends the summary too, at any indent: by this
  // point formatDescription has moved "  - x" to "* x" at column 0, and an
  // unindented "1. Rejects all writes" list never had an indent.
  cleaned = cleaned.replace(/:[ \t]*\n+[ \t]*(?:-|\*{1,5}|\.{1,5}|\d+[.)])[ \t]+[\s\S]*$/, ':')

  // An admonition paragraph (NOTE: ..., which override rules write from
  // "Note:") is an aside, and its label would print as the word "NOTE:" in
  // a table cell or the description attribute. Leave it out.
  cleaned = cleaned.replace(/(^|\n)(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION):[ \t]+\S[^\n]*(?:\n(?![ \t]*\n)[^\n]*)*/g, '$1')

  // A paragraph break is a sentence boundary even when the paragraph has no
  // terminal punctuation (cobra short descriptions often lack one: "Generate
  // a trial license\n\nThis command..."). Without this, flattening newlines
  // glues the paragraphs into one run-on "sentence".
  cleaned = cleaned.replace(/([^.!?:\s])[ \t]*\n[ \t]*\n/g, '$1.\n\n')

  // Normalize newlines to spaces for inline use (like :description: attribute)
  const singleLine = cleaned.replace(/\s*\n+\s*/g, ' ').trim()

  // Protect backticked content first (prevents periods inside backticks from breaking sentences)
  const backticks = []
  let normalized = singleLine.replace(/`[^`]+`/g, match => {
    const ph = `__BACKTICK${backticks.length}__`
    backticks.push({ ph, original: match })
    return ph
  })

  // Protect common abbreviations
  const abbrevs = ['e.g.', 'i.e.', 'etc.', 'vs.', 'v.']
  const placeholders = []

  for (const abbrev of abbrevs) {
    const regex = new RegExp(abbrev.replace(/\./g, '\\.'), 'gi')
    normalized = normalized.replace(regex, match => {
      const ph = `__ABBREV${placeholders.length}__`
      placeholders.push({ ph, original: match })
      return ph
    })
  }

  // Protect decimal points in version-like numbers (OAuth 2.0, HTTP 1.1) so
  // they neither split a sentence nor cause the leading fragment to be
  // dropped by the sentence matcher
  normalized = normalized.replace(/(\d)\.(\d)/g, '$1__DECIMAL__$2')

  // Protect ALL mid-token periods (no whitespace after): dotted names like
  // _redpanda.transform_logs or URLs like redpanda.com/contact are not
  // sentence boundaries. Without this the sentence matcher below cannot
  // match the sentence containing the token, silently drops everything up
  // to the mid-token period, and emits the tail fragment as a "sentence"
  // ("View logs for a transform. transform_logs.").
  normalized = normalized.replace(/\.(?=\S)/g, '__MIDDOT__')

  // Match sentences
  let sentences = normalized.match(/[^.!?]+[.!?]+(?:\s|$)/g)

  // Never drop a leading fragment: if the first matched sentence does not
  // start at the beginning of the text (an unterminated prefix was skipped),
  // glue the prefix back onto it
  if (sentences && sentences.length > 0) {
    const firstIdx = normalized.indexOf(sentences[0])
    if (firstIdx > 0) {
      sentences = [normalized.slice(0, firstIdx) + sentences[0], ...sentences.slice(1)]
    }
  }
  if (!sentences || sentences.length === 0) {
    // Restore and return
    let result = normalized.replace(/__DECIMAL__/g, '.')
    result = result.replace(/__MIDDOT__/g, '.')
    placeholders.forEach(({ ph, original }) => {
      result = result.replace(ph, original)
    })
    backticks.forEach(({ ph, original }) => {
      result = result.replace(ph, original)
    })
    // A lone lead-in ("Retrieve license information:") ends as a sentence
    return result.replace(/:\s*$/, '.')
  }

  let result = sentences.slice(0, 2).join('')
  // A summary that ends on a lead-in ("This command performs an operation
  // that:") promises content the summary does not have. Keep the sentence
  // before it, or end the lead-in itself as a sentence.
  if (/:\s*$/.test(result)) {
    const first = sentences[0]
    result = sentences.length > 1 && /[.!?]\s*$/.test(first) && !/:\s*$/.test(first)
      ? first
      : result.replace(/:\s*$/, '.')
  }

  // Restore decimal points
  result = result.replace(/__DECIMAL__/g, '.')
  result = result.replace(/__MIDDOT__/g, '.')

  // Restore abbreviations
  placeholders.forEach(({ ph, original }) => {
    result = result.replace(ph, original)
  })

  // Restore backticked content
  backticks.forEach(({ ph, original }) => {
    result = result.replace(ph, original)
  })

  return result.trim()
}

/**
 * Flatten command tree into array of commands with full paths
 * @param {Object} node - Tree node
 * @param {string} parentPath - Parent command path
 * @returns {Array} Array of { path, command } objects
 */
function flattenCommands(node, parentPath = '') {
  const results = []

  const currentPath = parentPath ? `${parentPath} ${node.name}` : node.name

  results.push({
    path: currentPath,
    command: node
  })

  if (node.commands && Array.isArray(node.commands)) {
    for (const child of node.commands) {
      results.push(...flattenCommands(child, currentPath))
    }
  }

  return results
}

/**
 * Determine output path for a command based on directory structure rules:
 * - Top-level commands with subcommands go in subdirectories (e.g., rpk-topic/rpk-topic.adoc)
 * - Descendants of those commands go in the same subdirectory (e.g., rpk-topic/rpk-topic-create.adoc)
 * - Top-level commands without subcommands go at root (e.g., rpk-help.adoc)
 *
 * @param {string} commandPath - Full command path (e.g., "rpk topic create")
 * @param {Set<string>} topLevelWithSubcommands - Set of top-level command names that have subcommands
 * @returns {Object} { subdir: string|null, fileName: string }
 */
function getOutputPath(commandPath, topLevelWithSubcommands) {
  const parts = commandPath.split(' ')
  const fileName = `${dashify(commandPath)}.adoc`

  // Root command (rpk itself)
  if (parts.length === 1) {
    return { subdir: null, fileName }
  }

  // Get the top-level command name (first part after 'rpk')
  const topLevelName = parts[1]

  // If this top-level command has subcommands, use subdirectory
  if (topLevelWithSubcommands.has(topLevelName)) {
    const subdir = `rpk-${topLevelName}`
    return { subdir, fileName }
  }

  // Otherwise, file goes at root
  return { subdir: null, fileName }
}

/**
 * Identify top-level commands (direct children of rpk) that have subcommands
 * @param {Object} tree - The rpk command tree
 * @returns {Set<string>} Set of command names that have subcommands
 */
function findTopLevelWithSubcommands(tree) {
  const result = new Set()

  if (tree.commands && Array.isArray(tree.commands)) {
    for (const child of tree.commands) {
      if (child.commands && child.commands.length > 0) {
        result.add(child.name)
      }
    }
  }

  return result
}

// KNOWN_PLUGINS and PLUGIN_SHIM_COMMANDS: see known-plugins.js.
const { KNOWN_PLUGINS, PLUGIN_SHIM_COMMANDS, isRpkOwnedPluginPath } = require('./known-plugins')

/**
 * Managed plugins that run from their root command and have no subcommands:
 * rpk check runs every check from `rpk check` itself, so its subtree is
 * only ever the shim, installed or not. rpk marks the flags such a plugin
 * reports with from_plugin, which is what shows it installed.
 */
const ROOT_ONLY_PLUGINS = new Set(['check'])

/**
 * Check whether a command path belongs to a protected plugin's subtree
 * (including the plugin's own top-level command).
 * @param {string} commandPath - Full command path, e.g. 'rpk k8s multicluster'
 * @param {Array<string>} protectedPlugins - Plugin names, e.g. ['k8s']
 * @returns {boolean}
 */
function isProtectedCommandPath(commandPath, protectedPlugins) {
  return protectedPlugins.some(pl => commandPath === `rpk ${pl}` || commandPath.startsWith(`rpk ${pl} `))
}

/**
 * Determine which managed plugins must be protected for this run.
 *
 * Auto-detects plugins whose commands are missing from this run's tree:
 * rpk core ships only a shim (install/uninstall/upgrade) for managed
 * plugins; the real commands appear only when the plugin binary is
 * installed in the generation environment. If a known plugin's subtree is
 * absent or shim-only, its existing pages reflect the plugin, not stale
 * commands, so they must be preserved. Pre-GA windows hit this every time:
 * the plugin publisher only promotes stable X.Y.Z releases, so `rpk <plugin>
 * install` finds nothing until GA (see redpanda-data/docs#1831).
 *
 * @param {Array} commands - Flat command list from flattenCommands()
 * @param {Array<string>} explicitProtected - Plugins the caller already knows
 *   failed to install this run (merged with auto-detection)
 * @returns {Array<string>} Deduplicated protected plugin names
 */
function detectProtectedPlugins(commands, explicitProtected = []) {
  const autoProtected = KNOWN_PLUGINS.filter(pl => {
    const subNames = commands
      .filter(c => c.path.startsWith(`rpk ${pl} `))
      .map(c => c.path.split(' ')[2])
    const top = commands.find(c => c.path === `rpk ${pl}`)
    if (!top) return true
    if (ROOT_ONLY_PLUGINS.has(pl)) {
      return !((top.command && top.command.flags) || []).some(f => f.from_plugin === true)
    }
    return subNames.length === 0 || subNames.every(n => PLUGIN_SHIM_COMMANDS.has(n))
  })
  return [...new Set([...explicitProtected, ...autoProtected])]
}

/**
 * Static entries that always appear at the top of the rpk nav section,
 * before the auto-generated command entries. These are hand-written pages
 * that are not part of the CLI command tree. The root `rpk` command is not
 * listed here: it is represented by the section's hand-written index.adoc
 * landing page (the section header), so it is skipped during generation.
 */
const STATIC_RPK_NAV_ENTRIES = [
  // The root rpk command page is generated but skipped by the entry loop
  // (its path has no group segment), so it is listed here to keep it in
  // the nav ahead of the hand-written pages.
  '*** xref:reference:rpk/rpk.adoc[]',
  '*** xref:reference:rpk/rpk-commands.adoc[]',
  '*** xref:reference:rpk/rpk-x-options.adoc[rpk -X]',
]

/**
 * Update the rpk section of nav.adoc with the current command tree.
 * Replaces auto-generated entries while preserving the section header and
 * the static hand-written entries defined in STATIC_RPK_NAV_ENTRIES.
 * @param {string} navFile - Absolute path to nav.adoc
 * @param {Array} commands - Flat command list from flattenCommands()
 * @param {Object} resolvedOverrides - Resolved overrides
 * @param {Set} topLevelWithSubcommands - Set of top-level command names with subcommands
 * @returns {Object} { navUpdated, navEntriesGenerated }
 */
function updateNavFile(navFile, commands, resolvedOverrides, topLevelWithSubcommands, protectedPlugins = []) {
  if (!fs.existsSync(navFile)) {
    console.warn(`Warning: nav file not found, skipping nav update: ${navFile}`)
    return { navUpdated: false }
  }

  const content = fs.readFileSync(navFile, 'utf8')
  const lines = content.split('\n')

  // Locate the rpk section header
  const sectionStart = lines.findIndex(l => /xref:reference:rpk\/index\.adoc/.test(l))
  if (sectionStart === -1) {
    console.warn('Warning: rpk section not found in nav file, skipping nav update')
    return { navUpdated: false }
  }

  // Find where the section ends — next line with the same or fewer asterisks as the header
  const headerStars = (lines[sectionStart].match(/^\*+/) || [''])[0].length
  let sectionEnd = lines.length
  for (let i = sectionStart + 1; i < lines.length; i++) {
    const m = lines[i].match(/^\*+/)
    if (m && m[0].length <= headerStars && lines[i].trim() !== '') {
      sectionEnd = i
      break
    }
  }

  // Generate nav entries from the command tree (DFS order from flattenCommands)
  const newEntries = []
  for (const { path: commandPath } of commands) {
    if (commandPath === 'rpk') continue
    // Protected plugins get no generated entries: this run's tree has at
    // most the shim (install/uninstall/upgrade) for them, so their previous
    // nav block is preserved in place instead (below).
    if (isProtectedCommandPath(commandPath, protectedPlugins)) continue
    if (shouldExcludeCommand(resolvedOverrides, commandPath)) continue
    if (shouldUsePartialDir(resolvedOverrides, commandPath)) continue
    if (isCloudSecretCommand(commandPath)) continue

    const parts = commandPath.split(' ')
    const stars = '*'.repeat(parts.length + 1)
    const { subdir, fileName } = getOutputPath(commandPath, topLevelWithSubcommands)
    const xrefPath = subdir
      ? `reference:rpk/${subdir}/${fileName}`
      : `reference:rpk/${fileName}`

    newEntries.push(`${stars} xref:${xrefPath}[]`)
  }

  // Preserve existing entries for protected plugins. Their commands are
  // absent (or shim-only) in this run's tree, so nothing was generated for
  // them above. Each plugin's previous nav block (parent entry plus nested
  // children) is kept together and spliced back in at its original position,
  // anchored to the nearest preceding entry that survives regeneration —
  // never appended at the end, where the children would render under the
  // wrong parent.
  const stripStars = (line) => line.replace(/^\*+ /, '')
  const emittedTargets = new Set([...STATIC_RPK_NAV_ENTRIES, ...newEntries].map(stripStars))
  // Map of anchor target (or null for "before all surviving entries") to the
  // preserved lines that follow that anchor, in original order.
  const preservedBlocks = new Map()
  let preservedCount = 0
  const preservedPlugins = new Set()
  if (protectedPlugins.length > 0) {
    const patternsFor = (pl) => [`reference:rpk/rpk-${pl}/`, `reference:rpk/rpk-${pl}.adoc`]
    const pluginFor = (line) => protectedPlugins.find(pl => patternsFor(pl).some(pat => line.includes(pat)))
    let lastAnchor = null
    for (const line of lines.slice(sectionStart + 1, sectionEnd)) {
      const plugin = pluginFor(line)
      if (plugin) {
        // Never duplicate an entry that regeneration already emits.
        if (emittedTargets.has(stripStars(line))) continue
        if (!preservedBlocks.has(lastAnchor)) preservedBlocks.set(lastAnchor, [])
        preservedBlocks.get(lastAnchor).push(line)
        preservedCount++
        preservedPlugins.add(plugin)
      } else if (emittedTargets.has(stripStars(line))) {
        lastAnchor = stripStars(line)
      }
    }
    if (preservedCount > 0) {
      console.log(`  Preserving ${preservedCount} nav entries for plugins: ${[...preservedPlugins].join(', ')}`)
    }
  }

  // Rebuild: header + static entries + generated entries, splicing each
  // preserved block back in directly after its anchor entry.
  const newSection = [lines[sectionStart]]
  const pushEntry = (line) => {
    newSection.push(line)
    const target = stripStars(line)
    if (preservedBlocks.has(target)) {
      newSection.push(...preservedBlocks.get(target))
      preservedBlocks.delete(target)
    }
  }
  // Blocks that preceded every surviving entry in the old nav go right after
  // the section header, before the static entries.
  if (preservedBlocks.has(null)) {
    newSection.push(...preservedBlocks.get(null))
    preservedBlocks.delete(null)
  }
  for (const line of STATIC_RPK_NAV_ENTRIES) pushEntry(line)
  for (const line of newEntries) pushEntry(line)
  // Safety net: if an anchor vanished between collection and rebuild (it
  // cannot with the logic above, but never silently drop preserved entries),
  // append any remaining blocks at the end.
  for (const block of preservedBlocks.values()) newSection.push(...block)

  const newLines = [
    ...lines.slice(0, sectionStart),
    ...newSection,
    ...lines.slice(sectionEnd),
  ]

  fs.writeFileSync(navFile, newLines.join('\n'), 'utf8')
  return { navUpdated: true, navEntriesGenerated: newEntries.length }
}

/**
 * Generate AsciiDoc documentation for all rpk commands
 * @param {Object} options - Generation options
 * @returns {Object} Generation result
 */
/**
 * rpk parses its own global flags (--verbose/-v, --config, -X, ...) out of a
 * plugin command line before it runs the plugin (cobraext.StripFlagset in
 * the plugin hooks), so a plugin flag with the same long name or shorthand
 * never reaches the plugin. Returns a sentence that says so, or null.
 * The plugin's install/uninstall/upgrade shim is rpk code and is skipped.
 * @param {string} commandPath - e.g. 'rpk connect lint'
 * @param {Object} flag - Flag from the tree ({ name, shorthand })
 * @param {Array<Object>} globalFlags - rpk's global flags (tree.global_flags)
 * @returns {string|null}
 */
function rpkInterceptNote (commandPath, flag, globalFlags = []) {
  const parts = commandPath.split(' ')
  if (!KNOWN_PLUGINS.includes(parts[1])) return null
  if (parts.length === 3 && PLUGIN_SHIM_COMMANDS.has(parts[2])) return null
  const longHit = (globalFlags || []).some(g => g.name === flag.name)
  const shortHit = Boolean(flag.shorthand) && (globalFlags || []).some(g => g.shorthand === flag.shorthand)
  if (longHit && shortHit) {
    return `rpk reads \`-${flag.shorthand}\` and \`--${flag.name}\` as its own global flags and does not pass them to the plugin.`
  }
  if (longHit) return `rpk reads \`--${flag.name}\` as its own global flag and does not pass it to the plugin.`
  if (shortHit) {
    return `rpk reads \`-${flag.shorthand}\` as its own global flag and does not pass it to the plugin. Use \`--${flag.name}\` instead.`
  }
  return null
}

function appendSentence (text, sentence) {
  if (!sentence) return text
  return text ? `${text} ${sentence}` : sentence
}

/**
 * Find the standalone binary name a plugin's help text uses for itself:
 * the word that starts indented command lines in front of the plugin's own
 * subcommands ("  rpai policy create ...", "  redpanda-connect run ..."),
 * where a reader runs rpk <plugin>. Derived from the help text, so a new
 * plugin needs no entry anywhere. Returns null when no word clearly
 * dominates (fewer than three uses, or not more than twice the next one).
 * @param {Object} pluginNode - Top-level plugin node of the command tree
 * @returns {string|null}
 */
function derivePluginBinaryName(pluginNode) {
  const subcommands = new Set((pluginNode.commands || []).map(c => c.name))
  if (subcommands.size === 0) return null
  const counts = new Map()
  const visit = node => {
    const text = `${node.description || ''}\n${node.examples || ''}`
    for (const m of text.matchAll(/^[ \t]+(?:\$[ \t]+)?([a-z][\w.-]*)[ \t]+([a-z][\w-]*)/gm)) {
      if (m[1] !== 'rpk' && subcommands.has(m[2])) counts.set(m[1], (counts.get(m[1]) || 0) + 1)
    }
    for (const child of node.commands || []) visit(child)
  }
  visit(pluginNode)
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1])
  if (ranked.length === 0 || ranked[0][1] < 3) return null
  if (ranked.length > 1 && ranked[0][1] <= 2 * ranked[1][1]) return null
  return ranked[0][0]
}

/**
 * Rewrite each managed plugin's standalone binary name to its rpk command
 * (rpai -> rpk ai, redpanda-connect -> rpk connect) in the descriptions,
 * examples, and flag descriptions of that plugin's subtree. A name inside a
 * path, a dotted or hyphenated name, or a file name is left alone
 * (~/.rpai, .rpai-skill-*, --rpai-verbose, redpanda-connect.yaml).
 * @param {Object} tree - Raw command tree (not modified)
 * @returns {Object} The tree, with rewritten copies of plugin subtrees
 */
function rewritePluginBinaryNames(tree) {
  if (!tree || !Array.isArray(tree.commands)) return tree
  const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const commands = tree.commands.map(pluginNode => {
    if (!KNOWN_PLUGINS.includes(pluginNode.name)) return pluginNode
    const binary = derivePluginBinaryName(pluginNode)
    if (!binary) return pluginNode
    const re = new RegExp(`(?<![\\w.~/-])${escape(binary)}(?![\\w-]|\\.\\w)`, 'g')
    const replacement = `rpk ${pluginNode.name}`
    const rewrite = text => (typeof text === 'string' ? text.replace(re, replacement) : text)
    const visit = node => ({
      ...node,
      description: rewrite(node.description),
      ...(node.examples !== undefined && { examples: rewrite(node.examples) }),
      ...(Array.isArray(node.flags) && { flags: node.flags.map(f => ({ ...f, description: rewrite(f.description) })) }),
      ...(Array.isArray(node.commands) && { commands: node.commands.map(visit) })
    })
    return visit(pluginNode)
  })
  return { ...tree, commands }
}

async function generateRpkDocs(options = {}) {
  const {
    tree: sourceTree,
    overrides,
    outputDir,
    cloudSecretDir, // Directory for rpk cloud and rpk security secret commands
    // Directory for the shared -X -> RPK_* env vars partial. The handler passes
    // the partials dir it already derived; when absent (direct callers, tests)
    // it is derived from outputDir the same way.
    envPartialDir,
    rpkVersion,
    pluginVersions = {},
    draftMissing = false,
    flatOutput = false, // If true, output all files flat (legacy behavior)
    navFile, // Optional: path to nav.adoc for automatic nav updates
    // Plugins that exist but could not be installed for this run (for example,
    // rpk k8s before its GA plugin publishes). Their pages and nav entries are
    // preserved instead of treated as stale, because their absence from the
    // command tree reflects the generation environment, not the product.
    // Also main-only plugins (rpk ai) on a version-branch run.
    protectedPlugins = [],
    // Optional resolver context from cli-utils/docs-links-to-xrefs.js
    // (buildDocsResolverContext). When given, docs.redpanda.com URLs in each
    // rendered page are rewritten as xrefs before the page is written, so the
    // committed pages keep one link form across regenerations.
    docsLinkContext = null
  } = options

  // Plugin help text names the plugin's own binary (rpai, redpanda-connect)
  // where a reader runs rpk ai or rpk connect. Rewrite it before any
  // formatting, so block detection sees an rpk command.
  const tree = rewritePluginBinaryNames(sourceTree)

  // Register partials
  const partialsDir = path.join(TEMPLATES_DIR)
  const partialFiles = fs.readdirSync(partialsDir).filter(f => f.endsWith('.hbs') && f !== 'command.hbs')
  for (const file of partialFiles) {
    const name = file.replace('.hbs', '')
    registerPartial(name, path.join(partialsDir, file))
  }

  // Load main template
  const templatePath = path.join(TEMPLATES_DIR, 'command.hbs')
  const template = loadTemplate(templatePath)

  // Resolve references in overrides
  const resolvedOverrides = overrides ? resolveReferences(overrides, overrides) : null

  // Extract text transformations from overrides (applied globally to all descriptions)
  const textTransformations = resolvedOverrides?.textTransformations || null
  if (textTransformations) {
    const replacementCount = textTransformations.replacements?.length || 0
    const inlineCodeCount = textTransformations.inlineCode?.length || 0
    if (replacementCount > 0 || inlineCodeCount > 0) {
      console.log(`Loaded text transformations: ${replacementCount} replacement(s), ${inlineCodeCount} inline code pattern(s)`)
    }
  }

  // Create output directory
  try {
    fs.mkdirSync(outputDir, { recursive: true })
  } catch (err) {
    throw new Error(`Failed to create output directory "${outputDir}": ${err.message}`)
  }

  // Flatten command tree
  const commands = flattenCommands(tree)

  // Let formatDescription wrap real multi-word command paths as a unit
  registerKnownCommandPaths(commands.map(c => c.path))

  // Determine which managed plugins are protected this run: explicitly
  // passed by the caller (failed installs) merged with auto-detection of
  // absent or shim-only plugin subtrees. Protection covers the whole
  // pipeline — page writes, the stale-file sweep, and nav updates — so a
  // run without the plugin binary leaves the plugin's docs fully untouched.
  const effectiveProtectedPlugins = detectProtectedPlugins(commands, protectedPlugins)
  if (effectiveProtectedPlugins.length > 0) {
    console.log(`  Protected plugins this run (pages and nav preserved, not regenerated): ${effectiveProtectedPlugins.join(', ')}`)
  }

  // Find top-level commands with subcommands (for directory structure)
  const topLevelWithSubcommands = findTopLevelWithSubcommands(tree)

  // Track created subdirectories
  const createdSubdirs = new Set()

  let filesGenerated = 0
  let filesSkipped = 0
  let filesFailed = 0
  let filesDeleted = 0
  const writtenFiles = new Set()
  const docsLinkResults = []
  const docsLinks = docsLinkContext ? require('../../cli-utils/docs-links-to-xrefs') : null

  const formatDescriptionRaw = formatDescription
  for (const { path: commandPath, command } of commands) {
    // Name the command in a formatDescription error so CI logs show which one failed
    const formatDescription = (...args) => {
      try {
        return formatDescriptionRaw(...args)
      } catch (err) {
        err.message = `${commandPath}: ${err.message}`
        throw err
      }
    }
    // Skip the root `rpk` command: its reference is the section's hand-written
    // index.adoc landing page, which generation must not overwrite. The nav
    // builder skips it for the same reason (see updateNavFile).
    if (commandPath === 'rpk') {
      filesSkipped++
      continue
    }

    // Protected plugins: skip generating the whole subtree, parent page
    // included. This run's tree has at most the shim
    // (install/uninstall/upgrade) for these plugins, so regenerating would
    // overwrite full-plugin pages from an earlier successful run — for
    // example, rewriting rpk-k8s.adoc with a Subcommands table reduced to
    // the shim and orphaning the preserved child pages. Existing pages stay
    // untouched, exactly as in the fully-absent-plugin case.
    if (isProtectedCommandPath(commandPath, effectiveProtectedPlugins)) {
      filesSkipped++
      continue
    }

    // Check if command should be excluded
    if (shouldExcludeCommand(resolvedOverrides, commandPath)) {
      filesSkipped++
      continue
    }

    // Merge overrides
    const mergedCommand = mergeCommandOverrides(command, resolvedOverrides, commandPath)

    // Get preserved content for this command
    const commandOverride = resolvedOverrides?.commands?.[commandPath] || {}
    // Parse description sections
    const { mainDescription, sections: rawSections } = parseDescriptionSections(mergedCommand.description || '')

    // Format description with backticks and ensure it ends with period
    // A command whose two-column list is not a value table (for example
    // rpk ai skill init's list of coding agents) names its columns with
    // tableHeaders.
    const formatOptions = { tableHeaders: commandOverride.tableHeaders }
    const formattedDescription = ensurePeriod(formatDescription(mainDescription, textTransformations, formatOptions))

    // Format section content with same formatting rules
    // BUT: Handle EXAMPLES sections specially to convert indented commands to code blocks
    const sections = {}
    for (const [sectionName, sectionContent] of Object.entries(rawSections)) {
      if (sectionName === 'EXAMPLES') {
        // Apply excludeExamples filter BEFORE formatting
        let examplesContent = sectionContent
        if (mergedCommand.excludeExamples && mergedCommand.excludeExamples.length > 0) {
          examplesContent = filterExamples(sectionContent, mergedCommand.excludeExamples)
        }
        // Apply text transformations (e.g. rpai → rpk ai) then format.
        // Command lines only get code-safe rules.
        examplesContent = applyTextTransformationsToExamples(examplesContent, textTransformations)
        sections[sectionName] = formatExamples(examplesContent)
      } else {
        sections[sectionName] = formatDescription(sectionContent, textTransformations)
      }
    }

    // Add examples from rpk source if not already in sections
    // rpk --print-tree provides examples in a separate field
    if (command.examples && !sections.EXAMPLES) {
      // Strip surrounding blank lines only — preserve per-line indentation so formatExamples
      // can detect indented command lines vs plain description text
      let examplesContent = command.examples.replace(/^\n+/, '').replace(/\n+$/, '')
      // Apply excludeExamples filter BEFORE formatting
      if (mergedCommand.excludeExamples && mergedCommand.excludeExamples.length > 0) {
        examplesContent = filterExamples(examplesContent, mergedCommand.excludeExamples)
      }
      // Apply text transformations (e.g. rpai → rpk ai) then format.
      // Command lines only get code-safe rules.
      examplesContent = applyTextTransformationsToExamples(examplesContent, textTransformations)
      sections.EXAMPLES = formatExamples(examplesContent)
    }

    // Process unified content array from overrides
    const processedContent = processContentArray(mergedCommand.content, commandPath)

    // Process section overrides: exclude or replace content
    // Check content array for section items that modify source sections
    if (mergedCommand.content && Array.isArray(mergedCommand.content)) {
      for (const item of mergedCommand.content) {
        if (item.type === 'section' && item.id) {
          const matchingKey = findSourceSectionKey(sections, item.id)

          if (matchingKey) {
            if (item.exclude === true) {
              // Exclude: remove the section entirely
              delete sections[matchingKey]
            } else if (VALID_CONTENT_POSITIONS.has(item.position)) {
              // A positioned item renders at its own position (see
              // processContentArray), so it takes the place of the source
              // section. Keeping both would print the section twice.
              delete sections[matchingKey]
            } else if (item.content !== undefined) {
              // Replace: use override content instead of source content
              sections[matchingKey] = item.content
            }
          }
        }
      }
    }

    // If there's a section with id='examples' OR type='examples'/'example' in content array, suppress sections.EXAMPLES
    // to avoid duplicate Examples sections in the output
    const hasExamplesSection = processedContent.sections &&
      Object.values(processedContent.sections).some(arr =>
        arr.some(s => s.id === 'examples' || s.type === 'examples' || s.type === 'example')
      )

    if (hasExamplesSection) {
      delete sections.EXAMPLES
    }

    // Compute unknown sections (sections not explicitly handled by template)
    // These will be rendered in a generic loop at the end
    const knownSections = new Set([
      'COMMON FILES', 'BARE-METAL', 'KUBERNETES', 'EXTRA REQUESTS FOR PARTITIONS',
      'FORMAT', 'COLORS', 'MODIFIERS', 'RAW MODE',
      'PRINCIPALS', 'ROLES', 'HOSTS', 'RESOURCES', 'OPERATIONS', 'PERMISSIONS', 'MANAGEMENT',
      'NUMBERS', 'TEXT', 'HEADERS', 'ATTRIBUTES', 'OFFSETS', 'VALUES',
      'SCHEMA-REGISTRY', 'TOMBSTONES', 'EXAMPLES', 'MISC', 'NOTES'
    ])
    const unknownSections = Object.entries(sections)
      .filter(([name]) => !knownSections.has(name))
      .map(([name, content]) => ({ name, content }))

    // Determine plugin info
    const pathParts = commandPath.split(' ')
    let pluginName = null
    let pluginVersion = null
    // The plugin root and its install/uninstall/upgrade shim are rpk code,
    // so their "introduced in" note names no plugin
    if (pathParts.length >= 2 && pluginVersions[pathParts[1]] && !isRpkOwnedPluginPath(commandPath)) {
      pluginName = pathParts[1]
      pluginVersion = pluginVersions[pathParts[1]]
    }

    // Build subcommands with correct xref paths
    // Filter out excluded and asPartial subcommands — excluded have no file,
    // asPartial ones live in the partials directory with no linkable xref.
    // The exception is a parent that is itself asPartial: its partial is
    // included by a stub in the component that publishes the whole subtree
    // (rpk sql in cloud-docs, rpk ai in adp-docs), so relative xrefs to its
    // children resolve there, the same way rpk cloud partials link.
    // rpk cloud and rpk security secret rows stay in the table: their pages
    // are routed to the cloud partials directory and published by
    // cloud-docs, so the xref below links across to the cloud component
    // instead of dropping the row (which hid the subcommand entirely).
    const parentIsPartial = shouldUsePartialDir(resolvedOverrides, commandPath)
    const subcommands = (command.commands || [])
      .filter(sub => {
        const subPath = `${commandPath} ${sub.name}`
        return !shouldExcludeCommand(resolvedOverrides, subPath) &&
          (parentIsPartial || !shouldUsePartialDir(resolvedOverrides, subPath))
      })
      .map(sub => {
        const subPath = `${commandPath} ${sub.name}`
        const dashifiedSubPath = dashify(subPath)

        // Determine xref path based on directory structure
        let xrefPath
        if (flatOutput) {
          xrefPath = `reference:rpk/${dashifiedSubPath}.adoc`
        } else {
          // For structured output, figure out the correct path
          const subParts = subPath.split(' ')
          const subTopLevel = subParts.length >= 2 ? subParts[1] : null
          if (subTopLevel && topLevelWithSubcommands.has(subTopLevel)) {
            xrefPath = `reference:rpk/rpk-${subTopLevel}/${dashifiedSubPath}.adoc`
          } else {
            xrefPath = `reference:rpk/${dashifiedSubPath}.adoc`
          }
        }

        // rpk cloud and rpk security secret pages are routed to the cloud
        // partials directory and published by cloud-docs, so rows in regular
        // pages must link across to the cloud component.
        if (cloudSecretDir && isCloudSecretCommand(subPath) && !isCloudSecretCommand(commandPath)) {
          xrefPath = `${CLOUD_DOCS_COMPONENT}:${xrefPath}`
        }

        // Use overridden description if available
        const subOverride = resolvedOverrides?.commands?.[subPath]
        const subDescription = subOverride?.description || sub.description || ''

        return {
          ...sub,
          fullPath: subPath,
          dashifiedPath: dashifiedSubPath,
          xrefPath,
          cloudOnly: subOverride?.cloudOnly === true,
          selfHostedOnly: subOverride?.selfHostedOnly === true,
          shortDesc: ensurePeriod(capToTwoSentences(formatDescription(subDescription, textTransformations, { skipTableConversion: true, skipListConversion: true })))
        }
      })

    // Determine platform-specific info
    // Only show platform info if the tree was actually merged from multiple platforms
    const platforms = command.platforms || []
    const platformsMerged = tree.platforms_merged || []
    const hasPlatformData = platformsMerged.length >= 2 // Only meaningful if we have data from 2+ platforms
    const isLinuxOnly = hasPlatformData && platforms.length === 1 && platforms.includes('linux')
    const isDarwinOnly = hasPlatformData && platforms.length === 1 && platforms.includes('darwin')
    const pagePlatforms = isLinuxOnly ? 'linux' : isDarwinOnly ? 'darwin' : null

    // Content is now processed via processedContent from the unified content array
    // customSectionsByPosition comes from processedContent.sections

    // Build template context
    const context = {
      commandPath,
      dashifiedPath: dashify(commandPath),
      name: command.name,
      description: formattedDescription,
      shortDesc: ensurePeriod(capToTwoSentences(formatDescription(mainDescription, textTransformations, { skipTableConversion: true, skipListConversion: true }))),
      usage: formatUsage(command.usage, { plugin: pathParts.length >= 3 && KNOWN_PLUGINS.includes(pathParts[1]) }),
      aliases: (mergedCommand.aliases || command.aliases || [])
        .filter(alias => !commandOverride.excludeAliases?.includes(alias))
        .map(alias => {
          // Prepend parent command path to alias
          // e.g., "rpk cluster partitions list" with alias "ls" → "rpk cluster partitions ls"
          const parentPath = commandPath.split(' ').slice(0, -1).join(' ')
          return `${parentPath} ${alias}`
        }),
      aliasNotes: commandOverride.aliasNotes,
      // A curated override section titled "Flags" wins over the extracted
      // flag table: rendering both produced duplicate == Flags headings and
      // conflicting content (rpk connect run). Curation is authoritative;
      // the warning tells maintainers the override can be dropped to adopt
      // the extracted table.
      flags: (() => {
        const hasCuratedFlagsSection = Object.values(processedContent.sections || {})
          .some(items => (items || []).some(item => /^flags$/i.test(item.title || '')))
        if (hasCuratedFlagsSection && (mergedCommand.flags || []).length > 0) {
          console.warn(
            `Warning: ${commandPath} has a curated "Flags" override section; ` +
            `skipping the extracted flag table (${mergedCommand.flags.length} flags). ` +
            'Remove the override section to adopt the extracted table.'
          )
          return []
        }
        return mergedCommand.flags || []
      })().map(flag => ({
        ...flag,
        name: flag.shorthand ? `-${flag.shorthand}, --${flag.name}` : `--${flag.name}`,
        type: flag.type || '-',
        description: appendSentence(
          ensurePeriod(formatDescription(flag.description || '', textTransformations)),
          rpkInterceptNote(commandPath, flag, tree.global_flags)
        ),
        // rpk --help prints these, so the reference does too.
        required: flag.required === true,
        defaultValue: flagDefaultToShow(flag),
        // --print-tree gives pflag's deprecation message as the deprecated
        // value itself; overrides give deprecated: true plus a message
        deprecated: Boolean(flag.deprecated),
        deprecatedMessage: flag.deprecatedMessage ||
          (typeof flag.deprecated === 'string' ? flag.deprecated : undefined),
        cloudOnly: flag.cloudOnly,
        selfHostedOnly: flag.selfHostedOnly,
        validValues: flag.validValues,
        introducedInVersion: flag.introducedInVersion
      })),
      // Global flags come from root tree, not individual commands
      // Keep raw name/shorthand - template handles formatting
      globalFlags: (tree.global_flags || []).map(flag => ({
        ...flag,
        type: flag.type || '-',
        description: ensurePeriod(formatDescription(flag.description || '', textTransformations))
      })),
      subcommands,
      hasSubcommands: subcommands.length > 0,
      sections,
      rpkVersion,
      pluginName,
      pluginVersion,
      introducedInVersion: mergedCommand.introducedInVersion,
      platforms: mergedCommand.platforms || platforms,
      pagePlatforms: mergedCommand.platforms ? mergedCommand.platforms.join(',') : pagePlatforms,
      // Custom page attributes (e.g., page-topic-type, learning-objective-*)
      pageAttributes: commandOverride.pageAttributes || {},
      // Page aliases for backwards compatibility
      pageAliases: commandOverride.pageAliases,
      isLinuxOnly: mergedCommand.platforms
        ? mergedCommand.platforms.length === 1 && mergedCommand.platforms[0] === 'linux'
        : isLinuxOnly,
      isDarwinOnly: mergedCommand.platforms
        ? mergedCommand.platforms.length === 1 && mergedCommand.platforms[0] === 'darwin'
        : isDarwinOnly,
      // Deprecation info
      deprecated: mergedCommand.deprecated,
      deprecatedMessage: mergedCommand.deprecatedMessage,
      deprecatedInVersion: mergedCommand.deprecatedInVersion,
      removedInVersion: mergedCommand.removedInVersion,
      minVersion: mergedCommand.minVersion,
      // Cloud/self-hosted only
      cloudOnly: mergedCommand.cloudOnly,
      selfHostedOnly: mergedCommand.selfHostedOnly,
      // Description scope (for conditional description rendering)
      descriptionScope: mergedCommand.descriptionScope,
      // Prerequisites
      prerequisites: mergedCommand.prerequisites,
      hasPrerequisites: mergedCommand.prerequisites && mergedCommand.prerequisites.length > 0,
      // See also (additional links beyond subcommands) - pass through without transformations
      // (seeAlso items are already properly formatted by writers)
      seeAlso: mergedCommand.seeAlso,
      hasSeeAlso: mergedCommand.seeAlso && mergedCommand.seeAlso.length > 0,
      // Custom sections from unified content array
      customSectionsByPosition: processedContent.sections,
      // Admonitions from unified content array
      admonitions: {
        afterHeader: processedContent.admonitions.after_header,
        afterDescription: processedContent.admonitions.after_description,
        afterUsage: processedContent.admonitions.after_usage,
        afterAliases: processedContent.admonitions.after_aliases,
        afterFlags: processedContent.admonitions.after_flags,
        afterModifiers: processedContent.admonitions.after_modifiers,
        afterExamples: processedContent.admonitions.after_examples,
        beforeSeeAlso: processedContent.admonitions.before_see_also,
        end: processedContent.admonitions.end
      },
      // Cloud-only content from unified content array
      cloudContent: {
        afterHeader: processedContent.cloudContent.after_header,
        afterDescription: processedContent.cloudContent.after_description,
        afterUsage: processedContent.cloudContent.after_usage,
        afterAliases: processedContent.cloudContent.after_aliases,
        afterFlags: processedContent.cloudContent.after_flags,
        afterModifiers: processedContent.cloudContent.after_modifiers,
        afterExamples: processedContent.cloudContent.after_examples,
        beforeSeeAlso: processedContent.cloudContent.before_see_also,
        end: processedContent.cloudContent.end
      },
      // Self-hosted content from unified content array
      selfHostedContent: {
        afterHeader: processedContent.selfHostedContent.after_header,
        afterDescription: processedContent.selfHostedContent.after_description,
        afterUsage: processedContent.selfHostedContent.after_usage,
        afterAliases: processedContent.selfHostedContent.after_aliases,
        afterFlags: processedContent.selfHostedContent.after_flags,
        afterModifiers: processedContent.selfHostedContent.after_modifiers,
        afterExamples: processedContent.selfHostedContent.after_examples,
        beforeSeeAlso: processedContent.selfHostedContent.before_see_also,
        end: processedContent.selfHostedContent.end
      },
      // Includes from unified content array
      includes: {
        afterHeader: processedContent.includes.after_header,
        afterDescription: processedContent.includes.after_description,
        afterUsage: processedContent.includes.after_usage,
        afterAliases: processedContent.includes.after_aliases,
        afterFlags: processedContent.includes.after_flags,
        afterModifiers: processedContent.includes.after_modifiers,
        afterExamples: processedContent.includes.after_examples,
        beforeSeeAlso: processedContent.includes.before_see_also,
        end: processedContent.includes.end
      },
      // Unknown sections from rpk source not explicitly handled by template
      unknownSections,
      hasUnknownSections: unknownSections.length > 0
    }

    // Render template, then collapse runs of blank lines left behind by
    // absent optional sections (plugin commands have no aliases or flags, so
    // the separators between skipped blocks stack up). Blank lines inside
    // delimited blocks are preserved: they are content there.
    let content = collapseBlankLines(template(context))

    // rpk help text can only carry absolute docs URLs. Convert those that
    // match a page of the loaded components into xrefs, as the CRD
    // generator does; the rest stay as written and are reported.
    if (docsLinks) {
      const linkResult = docsLinks.convertDocsLinks(content, docsLinkContext)
      content = linkResult.content
      docsLinkResults.push(linkResult)
    }

    // Duplicate top-level headings almost always mean an override adds a
    // section the page already renders (or embeds its own heading in raw
    // content). The page still builds, but anchors collide and readers see
    // the same section twice.
    const h2Counts = new Map()
    for (const line of content.split('\n')) {
      const h2 = line.match(/^== (\S.*)$/)
      if (h2) h2Counts.set(h2[1], (h2Counts.get(h2[1]) || 0) + 1)
    }
    for (const [heading, count] of h2Counts) {
      if (count > 1) {
        console.warn(`⚠️  ${commandPath}: heading "== ${heading}" appears ${count} times. Check the override content for this command.`)
      }
    }

    // Determine output path
    // Check if this command should go to cloudSecretDir
    const useCloudSecretDir = cloudSecretDir && (
      isCloudSecretCommand(commandPath) || shouldUsePartialDir(resolvedOverrides, commandPath)
    )
    const effectiveOutputDir = useCloudSecretDir ? cloudSecretDir : outputDir

    let filePath
    if (flatOutput) {
      // Legacy flat output: all files in one directory
      const fileName = `${dashify(commandPath)}.adoc`
      filePath = path.join(effectiveOutputDir, fileName)
    } else {
      // Structured output: subdirectories for commands with subcommands
      const { subdir, fileName } = getOutputPath(commandPath, topLevelWithSubcommands)

      if (subdir) {
        const subdirPath = path.join(effectiveOutputDir, subdir)
        // Track full path to handle multiple output directories
        if (!createdSubdirs.has(subdirPath)) {
          fs.mkdirSync(subdirPath, { recursive: true })
          createdSubdirs.add(subdirPath)
        }
        filePath = path.join(subdirPath, fileName)
      } else {
        filePath = path.join(effectiveOutputDir, fileName)
      }
    }

    try {
      // A page that HAD a Flags section and loses it in this render is the
      // signature of missing flag data (a snapshot without extraction, or a
      // curated table removed before the extracted one exists). Nothing else
      // catches this class: the run exits 0 with a clean log while the
      // published page silently drops its flag documentation (seen on
      // rpk connect run).
      if (fs.existsSync(filePath)) {
        const previous = fs.readFileSync(filePath, 'utf8')
        if (/^== Flags$/m.test(previous) && !/^== Flags$/m.test(content)) {
          console.warn(
            `⚠️  ${commandPath}: the previously rendered page had a Flags section and this render has none. ` +
            'The command likely lost its flag data (snapshot without extraction, or a curated Flags override removed too early).'
          )
        }
      }
      fs.writeFileSync(filePath, content, 'utf8')
      writtenFiles.add(filePath)
      filesGenerated++

      if (filesGenerated % 50 === 0) {
        console.log(`  Generated ${filesGenerated} files...`)
      }
    } catch (err) {
      console.error(`ERROR: Failed to write "${filePath}": ${err.message}`)
      filesFailed++
    }
  }

  // Delete stale .adoc files from removed/excluded commands, including whole
  // subtrees that no longer receive any writes this run.
  //
  // We only clean the "rpk-*" subdirectories (e.g. rpk-topic/, rpk-cluster/),
  // which are created and owned exclusively by generation. We deliberately do
  // NOT touch the root output directory: it holds hand-written pages alongside
  // generated ones (e.g. index.adoc, rpk-commands.adoc, rpk-x-options.adoc), and
  // those hand-written pages share the "rpk-*.adoc" naming, so there is no safe
  // way to distinguish a stale generated root page from a hand-written one. A
  // rare stale root page is preferable to deleting hand-written content.
  //
  // Deletions are further restricted to the generated "rpk.adoc"/"rpk-*.adoc"
  // pattern so a stray non-rpk file inside a subdir is never removed. This also
  // lets us clean the rpk-* subdirs of the shared partials directory
  // (cloudSecretDir) without touching hand-written partials at its root.
  const generatedFilePattern = /^rpk(-[^/\\]*)?\.adoc$/

  const rpkSubdirs = (baseDir) => {
    if (!baseDir || !fs.existsSync(baseDir)) return []
    return fs.readdirSync(baseDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && entry.name.startsWith('rpk-'))
      .map(entry => path.join(baseDir, entry.name))
  }

  // Protected plugins (computed before the write loop, see
  // detectProtectedPlugins): their existing pages reflect the plugin, not
  // stale commands, so their directories are excluded from the sweep.
  const protectedDirNames = new Set(effectiveProtectedPlugins.map(pl => `rpk-${pl}`))
  const scanDirs = new Set()
  for (const dir of rpkSubdirs(outputDir)) scanDirs.add(dir)
  for (const dir of rpkSubdirs(cloudSecretDir)) scanDirs.add(dir)
  for (const dir of [...scanDirs]) {
    if (protectedDirNames.has(path.basename(dir))) {
      console.log(`  Preserving ${path.basename(dir)}/ (protected plugin, not regenerated this run)`)
      scanDirs.delete(dir)
    }
  }

  for (const dir of scanDirs) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !generatedFilePattern.test(entry.name)) continue
      const full = path.join(dir, entry.name)
      if (!writtenFiles.has(full)) {
        try {
          fs.unlinkSync(full)
          filesDeleted++
        } catch (err) {
          console.warn(`Warning: Failed to delete stale file "${full}": ${err.message}`)
        }
      }
    }
    // Remove the rpk-* subdirectory itself if it is now empty (removed subtree).
    if (fs.readdirSync(dir).length === 0) {
      try {
        fs.rmdirSync(dir)
      } catch (err) {
        console.warn(`Warning: Failed to remove empty directory "${dir}": ${err.message}`)
      }
    }
  }

  // Update nav.adoc if a path was provided
  let navResult = { navUpdated: false }
  if (navFile) {
    navResult = updateNavFile(navFile, commands, resolvedOverrides, topLevelWithSubcommands, effectiveProtectedPlugins)
  }

  // Regenerate the shared -X -> RPK_* env vars partial from the same tree,
  // so it always matches the rpk build the command pages came from. Trees
  // from rpk versions that predate x_options (redpanda#31520) skip with a
  // note; `doc-tools generate rpk-env-partial` covers those via its
  // -X list fallback.
  const envPartialResult = writeEnvVarsPartial(
    tree,
    envPartialDir || derivePartialsDir(outputDir)
  )
  if (envPartialResult.written) {
    console.log(`  Regenerated env vars partial (${envPartialResult.keyCount} -X options): ${envPartialResult.output}`)
  } else {
    console.log('  Env vars partial not regenerated: tree has no x_options (rpk predates redpanda#31520)')
  }

  return {
    commandCount: commands.length,
    filesGenerated,
    filesSkipped,
    filesFailed,
    filesDeleted,
    subdirectoriesCreated: createdSubdirs.size,
    envPartial: envPartialResult,
    docsLinks: docsLinks ? docsLinks.mergeDocsLinkResults(docsLinkResults) : null,
    ...navResult
  }
}

/**
 * Resolve the partials directory of the Antora module that owns the rpk pages.
 *
 * For the docs layout (`.../modules/reference/pages/rpk`) this is the sibling
 * of `pages`, so `.../modules/reference/partials`. For an arbitrary
 * `--output-dir` there is no `pages` segment to anchor on, so fall back to a
 * `partials` directory beside the output. Walking a fixed number of levels up
 * from outputDir is wrong for arbitrary paths: it escapes the output tree and
 * can land on an unrelated directory.
 *
 * @param {string} outputDir - The rpk pages output directory
 * @returns {string} Absolute or relative path to the partials directory
 */
function derivePartialsDir (outputDir) {
  const normalized = String(outputDir).replace(/\\/g, '/')
  const pagesIndex = normalized.lastIndexOf('/pages/')
  if (pagesIndex !== -1) {
    return path.join(normalized.substring(0, pagesIndex), 'partials')
  }
  return path.join(path.dirname(normalized), 'partials')
}

/**
 * Write the -X -> RPK_* env vars partial from a command tree's x_options.
 * @param {Object} tree - Parsed rpk command tree
 * @param {string} partialsDir - Directory the partial is written into
 * @returns {{written: boolean, keyCount?: number, output?: string}}
 */
function writeEnvVarsPartial (tree, partialsDir) {
  if (!Array.isArray(tree.x_options) || tree.x_options.length === 0) {
    return { written: false }
  }
  const { renderPartial, keyToEnvVar } = require('./generate-x-env-partial.js')
  const options = tree.x_options.map(o => ({
    name: o.name,
    env: o.env || keyToEnvVar(o.name),
    groupTitle: o.group_title || null
  }))
  const output = path.join(partialsDir, 'rpk-env-vars.adoc')
  fs.mkdirSync(path.dirname(output), { recursive: true })
  fs.writeFileSync(output, renderPartial(options))
  return { written: true, keyCount: options.length, output }
}

module.exports = {
  rpkInterceptNote,
  generateRpkDocs,
  writeEnvVarsPartial,
  derivePartialsDir,
  mergeCommandOverrides,
  applyOverridesToTree,
  resolveReferences,
  formatDescription,
  convertNumberedListsToAsciiDoc,
  convertIndentedTablesToAsciiDoc,
  convertIndentedCodeBlocksToAsciiDoc,
  isListItemContinuation,
  decodeHtmlEntities,
  parseDescriptionSections,
  findSourceSectionKey,
  ensurePeriod,
  flagDefaultToShow,
  dashify,
  capToTwoSentences,
  flattenCommands,
  getOutputPath,
  findTopLevelWithSubcommands,
  loadTemplate,
  registerPartial,
  shouldExcludeCommand,
  shouldUsePartialDir,
  updateNavFile,
  KNOWN_PLUGINS,
  derivePluginBinaryName,
  rewritePluginBinaryNames,
  ROOT_ONLY_PLUGINS,
  PLUGIN_SHIM_COMMANDS,
  detectProtectedPlugins,
  getCommandMetadata,
  processContentArray,
  // Exported for testing
  filterExamples,
  formatExamples,
  applyTextTransformationsToExamples,
  registerKnownCommandPaths,
  observeTextTransformationRules,
  SHELL_PROMPT,
  isUnderlinedOutputTitle,
  isUnindentedExampleRun,
  VALID_CONTENT_POSITIONS
}
