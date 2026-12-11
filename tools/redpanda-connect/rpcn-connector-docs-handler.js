'use strict'

const { spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const { findRepoRoot } = require('../../cli-utils/doc-tools-utils')
const { getAntoraValue, setAntoraValue } = require('../../cli-utils/antora-utils')
const fetchFromGithub = require('../fetch-from-github.js')
const { generateRpcnConnectorDocs } = require('./generate-rpcn-connector-docs.js')
const { getRpkConnectVersion, printDeltaReport } = require('./report-delta')
const { discoverIntermediateReleases, findCloudVersionForDate } = require('./github-release-utils')
const { analyzeAllBinaries } = require('./connector-binary-analyzer.js')
const releaseAttachment = require('./release-attachment.js')
const parseCSVConnectors = require('./parse-csv-connectors.js')
const { resolvePageTypeDir } = require('./metadata-utils.js')
const semver = require('semver')

/**
 * Cap description to two sentences
 * @param {string} description - Full description text
 * @returns {string} Description capped to two sentences
 */
function capToTwoSentences (description) {
  if (!description) return ''

  const hasProblematicContent = (text) => {
    return /```[\s\S]*?```/.test(text) ||
           /`[^`]+`/.test(text) ||
           /^[=#]+\s+.+$/m.test(text) ||
           /\n/.test(text)
  }

  const abbreviations = [
    // A period inside a token (a URL, an xref target, a filename, a version
    // or a decimal) has no whitespace after it, so it never ends a sentence.
    // Only abbreviations that are followed by a space need protecting.
    /\be\.g\./gi,
    /\bi\.e\./gi,
    /\betc\./gi,
    /\bvs\./gi,
    /\bDr\./gi,
    /\bMr\./gi,
    /\bMs\./gi,
    /\bMrs\./gi,
    /\bSt\./gi,
    /\bNo\./gi
  ]

  // A table cell takes one paragraph of plain text. Keep only the text before
  // the first blank line or list item, so a description such as
  // "Controls how X is sized:\n\n- `a`: ...\n- `b`: ..." does not leak half a
  // list into the cell. A lead-in that ends with a colon is left unterminated
  // so the sentence match below drops it whenever a complete sentence comes
  // before it ("Configure TCP settings. These controls are useful for:" keeps
  // only the first sentence). Only a lead-in with nothing before it is kept,
  // with the colon turned into a period.
  let colonLeadIn = false
  const firstBlock = description.split(/\n\s*\n|\n(?=\s*(?:[-*]|\d+\.)\s)/)[0].trim()
  if (firstBlock && firstBlock !== description.trim() && !/^(?:[=#]|```|----)/.test(firstBlock)) {
    description = firstBlock
    colonLeadIn = firstBlock.endsWith(':')
  }

  let normalized = description
  const placeholders = []

  abbreviations.forEach((abbrevRegex, idx) => {
    normalized = normalized.replace(abbrevRegex, (match) => {
      const placeholder = `__ABBREV${idx}_${placeholders.length}__`
      placeholders.push({ placeholder, original: match })
      return placeholder
    })
  })

  normalized = normalized.replace(/\.{3,}/g, (match) => {
    const placeholder = `__ELLIPSIS_${placeholders.length}__`
    placeholders.push({ placeholder, original: match })
    return placeholder
  })

  // A sentence ends at punctuation, optionally followed by a closing quote,
  // parenthesis or bracket, then whitespace or the end of the text. Matching
  // lazily up to that boundary keeps a period inside a token, such as the
  // dotted name partition.assignment.strategy, in its sentence. Text after the
  // last match (an unterminated colon lead-in, for example) is dropped.
  const sentences = normalized.match(/[\s\S]+?[.!?]+["')\]`]*(?:\s|$)/g)

  if (!sentences || sentences.length === 0) {
    let result = normalized
    placeholders.forEach(({ placeholder, original }) => {
      result = result.replace(placeholder, original)
    })
    return colonLeadIn ? result.replace(/:$/, '.') : result
  }

  let maxSentences = 2

  if (sentences.length >= 2) {
    let secondSentence = sentences[1]
    placeholders.forEach(({ placeholder, original }) => {
      secondSentence = secondSentence.replace(new RegExp(placeholder, 'g'), original)
    })

    if (hasProblematicContent(secondSentence)) {
      maxSentences = 1
    }
  }

  let result = sentences.slice(0, maxSentences).join('')

  placeholders.forEach(({ placeholder, original }) => {
    result = result.replace(new RegExp(placeholder, 'g'), original)
  })

  return result.trim()
}

// Component families in a connector index, in the spelling the Connect binary
// emits. Rate limits are 'rate-limits' there; 'rate_limits' is the docs page
// directory spelling, which older snapshots also carry as an (always empty)
// data key, so it is walked when present but never created. Every copy of this
// list used to be the underscore form only, which meant rate-limit components
// were never given cloudSupported or requiresCgo flags and any cgo-only or
// cloud-only rate limit was dropped from the published snapshot.
const COMPONENT_TYPE_KEYS = ['inputs', 'outputs', 'processors', 'caches', 'rate-limits',
  'rate_limits', 'buffers', 'metrics', 'scanners', 'tracers']

// 'config' components live in the same index but have no config/fields wrapper.
const COMPONENT_TYPE_KEYS_WITH_CONFIG = [...COMPONENT_TYPE_KEYS, 'config']

// Keys kept only for snapshots written before the spelling was fixed. Walked
// if a snapshot has them, never added to one.
const LEGACY_COMPONENT_TYPE_KEYS = new Set(['rate_limits'])

/**
 * Remove platform metadata fields from connectors
 * @param {Array} connectors - Array of connector objects
 */
function stripPlatformMetadata (connectors) {
  if (!Array.isArray(connectors)) return
  connectors.forEach(c => {
    delete c.cloudSupported
    delete c.requiresCgo
    delete c.cloudOnly
  })
}

/**
 * Augment connector data with platform metadata from binary analysis.
 * This adds cloudSupported/requiresCgo flags and includes CGO-only and cloud-only connectors.
 *
 * @param {Object} connectorData - Connector index object with arrays for each component type
 * @param {Object} binaryAnalysis - Binary analysis results from analyzeAllBinaries()
 * @returns {Object} Object with augmentedData, augmentedCount, addedCgoCount, addedCloudOnlyCount
 */
function augmentConnectorData (connectorData, binaryAnalysis) {
  if (!binaryAnalysis) {
    return { augmentedData: connectorData, augmentedCount: 0, addedCgoCount: 0, addedCloudOnlyCount: 0 }
  }

  // Deep clone to avoid mutating original
  const augmentedData = JSON.parse(JSON.stringify(connectorData))

  const cloudSet = new Set(
    (binaryAnalysis.comparison?.inCloud || []).map(c => `${c.type}:${c.name}`)
  )
  const cgoOnlySet = new Set(
    (binaryAnalysis.cgoOnly || []).map(c => `${c.type}:${c.name}`)
  )

  let augmentedCount = 0
  let addedCgoCount = 0
  let addedCloudOnlyCount = 0

  for (const type of COMPONENT_TYPE_KEYS_WITH_CONFIG) {
    if (!Array.isArray(augmentedData[type])) {
      if (LEGACY_COMPONENT_TYPE_KEYS.has(type)) continue
      augmentedData[type] = []
    }

    // Add cloudSupported and requiresCgo flags to existing connectors
    for (const connector of augmentedData[type]) {
      const key = `${type}:${connector.name}`
      connector.cloudSupported = cloudSet.has(key)
      connector.requiresCgo = cgoOnlySet.has(key)
      augmentedCount++
    }

    // Add CGO-only connectors that aren't in the OSS list
    if (binaryAnalysis.cgoOnly) {
      for (const cgoConn of binaryAnalysis.cgoOnly) {
        if (cgoConn.type === type) {
          const exists = augmentedData[type].some(c => c.name === cgoConn.name)
          if (!exists) {
            // Singularize type for consistency with stored data (except "metrics" which stays plural)
            const componentType = cgoConn.type === 'metrics' ? 'metrics' : cgoConn.type.replace(/s$/, '')
            augmentedData[type].push({
              ...cgoConn,
              type: componentType,
              cloudSupported: false,
              requiresCgo: true
            })
            addedCgoCount++
          }
        }
      }
    }

    // Add cloud-only connectors that aren't in the OSS list
    if (binaryAnalysis.comparison?.cloudOnly) {
      for (const cloudConn of binaryAnalysis.comparison.cloudOnly) {
        if (cloudConn.type === type) {
          const exists = augmentedData[type].some(c => c.name === cloudConn.name)
          if (!exists) {
            // Singularize type for consistency with stored data (except "metrics" which stays plural)
            const componentType = cloudConn.type === 'metrics' ? 'metrics' : cloudConn.type.replace(/s$/, '')
            augmentedData[type].push({
              ...cloudConn,
              type: componentType,
              cloudSupported: true,
              requiresCgo: false,
              cloudOnly: true
            })
            addedCloudOnlyCount++
          }
        }
      }
    }
  }

  return { augmentedData, augmentedCount, addedCgoCount, addedCloudOnlyCount }
}

/**
 * Build a pure-OSS snapshot from a (possibly augmented) connector index, for use
 * as the baseline in binary analysis. Removes augmentation-only entries (the
 * cloud-only and cgo-only connectors that augmentConnectorData() adds and persists
 * back into the data file) and strips platform metadata so the snapshot reflects
 * only what the standard OSS rpk build reports.
 *
 * @param {Object} connectorIndex - Connector index object with arrays per type
 * @returns {Object} Deep-cloned clean copy safe to diff as pure OSS data
 */
function buildCleanOssData (connectorIndex) {
  const cleanData = JSON.parse(JSON.stringify(connectorIndex))
  for (const type of COMPONENT_TYPE_KEYS) {
    if (Array.isArray(cleanData[type])) {
      // Keep only connectors from OSS rpk (have config/fields)
      // Remove augmentation-only connectors (added by previous binary analysis)
      cleanData[type] = cleanData[type].filter(c => c.config || c.fields)

      // Remove platform metadata from remaining connectors
      stripPlatformMetadata(cleanData[type])
    }
  }

  // Config components have no config/fields wrappers, so the filter above
  // can't distinguish OSS entries from augmentation-only ones. augmentConnectorData()
  // adds cloud-only and cgo-only config entries and persists them back to the data
  // file, so on subsequent runs they would otherwise be copied into the clean OSS
  // snapshot and pollute binary analysis. Drop those augmentation-only entries by
  // their platform markers (genuine OSS config entries never carry cloudOnly, and
  // a standard-build component is never cgo-only) before stripping metadata.
  if (Array.isArray(cleanData.config)) {
    cleanData.config = cleanData.config.filter(c => c.cloudOnly !== true && c.requiresCgo !== true)
    stripPlatformMetadata(cleanData.config)
  }

  return cleanData
}

/**
 * True when newVersion has already shipped in these docs: Antora points at it
 * and the oldVersion-to-newVersion diff is committed. That happens when a run
 * is dispatched without a version after the release PR merged (for example by
 * a patch release on an older Connect line), so "latest" resolves to the
 * current release again. Regenerating then compares against the wrong
 * baseline: pages that now exist hide the new components, and the previous
 * diff that carried the binary analysis is gone.
 */
function isAlreadyDocumented ({ dataDir, oldVersion, newVersion, latestDocumentedVersion }) {
  if (!oldVersion || !newVersion || oldVersion === newVersion) return false
  if (latestDocumentedVersion !== newVersion) return false
  return fs.existsSync(path.join(dataDir, `connect-diff-${oldVersion}_to_${newVersion}.json`))
}

/**
 * Update whats-new.adoc with new release information
 * @param {Object} params - Parameters
 * @param {string} params.dataDir - Data directory path
 * @param {string} params.oldVersion - Old version string
 * @param {string} params.newVersion - New version string
 * @param {Object} params.binaryAnalysis - Binary analysis data
 */
function updateWhatsNew ({ dataDir, oldVersion, newVersion, binaryAnalysis }) {
  try {
    const whatsNewPath = path.join(findRepoRoot(), 'modules/get-started/pages/whats-new.adoc')
    if (!fs.existsSync(whatsNewPath)) {
      console.error(`Error: Unable to update release notes: 'whats-new.adoc' was not found at: ${whatsNewPath}`)
      return
    }

    const diffPath = path.join(dataDir, `connect-diff-${oldVersion}_to_${newVersion}.json`)
    if (!fs.existsSync(diffPath)) {
      console.error(`Error: Unable to update release notes: The connector diff JSON was not found at: ${diffPath}`)
      return
    }

    let diff
    try {
      diff = JSON.parse(fs.readFileSync(diffPath, 'utf8'))
    } catch (jsonErr) {
      console.error(`Error: Unable to parse connector diff JSON at ${diffPath}: ${jsonErr.message}`)
      return
    }

    let whatsNew
    try {
      whatsNew = fs.readFileSync(whatsNewPath, 'utf8')
    } catch (readErr) {
      console.error(`Error: Unable to read whats-new.adoc at ${whatsNewPath}: ${readErr.message}`)
      return
    }

    const versionRe = new RegExp(`^== Version ${diff.comparison.newVersion.replace(/[-.]/g, '\\$&')}(?:\\r?\\n|$)`, 'm')
    const match = versionRe.exec(whatsNew)
    let startIdx = match ? match.index : -1
    let endIdx = -1
    if (startIdx !== -1) {
      const rest = whatsNew.slice(startIdx + 1)
      const nextMatch = /^== Version /m.exec(rest)
      endIdx = nextMatch ? startIdx + 1 + nextMatch.index : whatsNew.length
    }

    let releaseNotesLink = ''
    if (diff.comparison && diff.comparison.newVersion) {
      releaseNotesLink = `link:https://github.com/redpanda-data/connect/releases/tag/v${diff.comparison.newVersion}[See the full release notes^].\n\n`
    }
    const sectionHead = `\n== Version ${diff.comparison.newVersion}\n\n${releaseNotesLink}`
    let section = sectionHead

    // Separate Bloblang and regular components
    const bloblangComponents = []
    const regularComponents = []

    if (diff.details.newComponents && diff.details.newComponents.length) {
      // Filter out cloud-only connectors - they don't go in whats-new.adoc
      const nonCloudOnlyComponents = diff.details.newComponents.filter(comp => {
        const isCloudOnly = diff.binaryAnalysis?.details?.cloudOnly?.some(cloudComp => {
          return cloudComp.name === comp.name && cloudComp.type === comp.type
        })
        return !isCloudOnly
      })

      for (const comp of nonCloudOnlyComponents) {
        if (comp.type === 'bloblang-functions' || comp.type === 'bloblang-methods') {
          bloblangComponents.push(comp)
        } else {
          const isCgoOnly = diff.binaryAnalysis?.details?.cgoOnly?.some(cgo => {
            return cgo.name === comp.name && cgo.type === comp.type
          })

          regularComponents.push({
            ...comp,
            requiresCgo: isCgoOnly
          })
        }
      }
    }

    // Bloblang updates section
    if (bloblangComponents.length > 0) {
      section += '=== Bloblang updates\n\n'
      section += 'This release adds the following new Bloblang capabilities:\n\n'

      const byType = {}
      for (const comp of bloblangComponents) {
        if (!byType[comp.type]) byType[comp.type] = []
        byType[comp.type].push(comp)
      }

      for (const [type, comps] of Object.entries(byType)) {
        if (type === 'bloblang-functions') {
          section += '* Functions:\n'
          for (const comp of comps) {
            section += `** xref:guides:bloblang/functions.adoc#${comp.name}[\`${comp.name}\`]`
            if (comp.status && comp.status !== 'stable') section += ` (${comp.status})`
            const desc = comp.summary || comp.description
            if (desc) {
              section += `: ${capToTwoSentences(desc)}`
            } else {
              section += `\n+\n// TODO: Add description for ${comp.name} function`
            }
            section += '\n'
          }
        } else if (type === 'bloblang-methods') {
          section += '* Methods:\n'
          for (const comp of comps) {
            section += `** xref:guides:bloblang/methods.adoc#${comp.name}[\`${comp.name}\`]`
            if (comp.status && comp.status !== 'stable') section += ` (${comp.status})`
            const desc = comp.summary || comp.description
            if (desc) {
              section += `: ${capToTwoSentences(desc)}`
            } else {
              section += `\n+\n// TODO: Add description for ${comp.name} method`
            }
            section += '\n'
          }
        }
      }
      section += '\n'
    }

    // Component updates section
    if (regularComponents.length > 0) {
      section += '=== Component updates\n\n'
      section += 'This release adds the following new components:\n\n'

      section += '[cols="1m,1a,1a,3a"]\n'
      section += '|===\n'
      section += '|Component |Type |Status |Description\n\n'

      for (const comp of regularComponents) {
        const typeLabel = comp.type.charAt(0).toUpperCase() + comp.type.slice(1)
        const statusLabel = comp.status || '-'
        let desc = comp.summary ? capToTwoSentences(comp.summary) : (comp.description ? capToTwoSentences(comp.description) : '// TODO: Add description')

        if (comp.requiresCgo) {
          const cgoNote = '\nNOTE: Requires a cgo-enabled binary. See the xref:install:index.adoc[installation guides] for details.'
          desc = desc.startsWith('// TODO') ? cgoNote : `${desc}\n\n${cgoNote}`
        }

        const typePlural = comp.type.endsWith('s') ? comp.type : `${comp.type}s`
        section += `|xref:components:${typePlural}/${comp.name}.adoc[${comp.name}]\n`
        section += `|${typeLabel}\n`
        section += `|${statusLabel}\n`
        section += `|${desc}\n\n`
      }

      section += '|===\n\n'
    }

    // New fields section
    if (diff.details.newFields && diff.details.newFields.length) {
      const regularFields = diff.details.newFields.filter(field => {
        const [type] = field.component.split(':')
        return type !== 'bloblang-functions' && type !== 'bloblang-methods'
      })

      if (regularFields.length > 0) {
        section += '\n=== New field support\n\n'
        section += 'This release adds support for the following new fields:\n\n'
        section += buildFieldsTable(regularFields, capToTwoSentences, { showIntroducedIn: true })
      }
    }

    // Deprecated components section
    if (diff.details.deprecatedComponents && diff.details.deprecatedComponents.length) {
      section += '\n=== Deprecations\n\n'
      section += 'The following components are now deprecated:\n\n'

      section += '[cols="1m,1a,3a"]\n'
      section += '|===\n'
      section += '|Component |Type |Description\n\n'

      for (const comp of diff.details.deprecatedComponents) {
        const typeLabel = comp.type.charAt(0).toUpperCase() + comp.type.slice(1)
        const descText = comp.summary || comp.description
        const desc = descText ? capToTwoSentences(descText) : '-'

        if (comp.type === 'bloblang-functions') {
          section += `|xref:guides:bloblang/functions.adoc#${comp.name}[${comp.name}]\n`
        } else if (comp.type === 'bloblang-methods') {
          section += `|xref:guides:bloblang/methods.adoc#${comp.name}[${comp.name}]\n`
        } else {
          section += `|xref:components:${comp.type}/${comp.name}.adoc[${comp.name}]\n`
        }
        section += `|${typeLabel}\n`
        section += `|${desc}\n\n`
      }

      section += '|===\n\n'
    }

    // Deprecated fields section
    if (diff.details.deprecatedFields && diff.details.deprecatedFields.length) {
      const regularDeprecatedFields = diff.details.deprecatedFields.filter(field => {
        const [type] = field.component.split(':')
        return type !== 'bloblang-functions' && type !== 'bloblang-methods'
      })

      if (regularDeprecatedFields.length > 0) {
        if (!diff.details.deprecatedComponents || diff.details.deprecatedComponents.length === 0) {
          section += '\n=== Deprecations\n\n'
        } else {
          section += '\n'
        }
        section += 'The following fields are now deprecated:\n\n'
        section += buildFieldsTable(regularDeprecatedFields, capToTwoSentences)
      }
    }

    // Changed defaults section
    if (diff.details.changedDefaults && diff.details.changedDefaults.length) {
      const regularChangedDefaults = diff.details.changedDefaults.filter(change => {
        const [type] = change.component.split(':')
        return type !== 'bloblang-functions' && type !== 'bloblang-methods'
      })

      if (regularChangedDefaults.length > 0) {
        section += '\n=== Default value changes\n\n'
        section += 'This release includes the following default value changes:\n\n'
        section += buildChangedDefaultsTable(regularChangedDefaults, capToTwoSentences)
      }
    }

    // A release with nothing for this page (no new components or fields, no
    // deprecations, no changed defaults) would get a bare heading and link.
    // Say so where a writer reviewing the PR sees it; the comment doesn't
    // render.
    if (section === sectionHead) {
      section += '// TODO: The diff found nothing to list for this release. Add highlights from the release notes, or delete this section.\n\n'
    }

    // Update the file
    let contentWithoutOldSection = whatsNew
    if (startIdx !== -1) {
      contentWithoutOldSection = whatsNew.slice(0, startIdx) + whatsNew.slice(endIdx)
    }

    const versionHeading = /^== Version /m
    const firstMatch = versionHeading.exec(contentWithoutOldSection)
    const insertIdx = firstMatch ? firstMatch.index : contentWithoutOldSection.length

    // Entries in this file are separated by two blank lines. Normalize both
    // boundaries instead of appending a newline to whatever is already there:
    // the insertion point already carries the separator that preceded the
    // previous first entry, so adding to it gave every new entry one more blank
    // line than the entries below it, which then had to be corrected by hand
    // after each release. Mirrors the rpk what's-new fix in #285.
    const before = contentWithoutOldSection.slice(0, insertIdx).replace(/\n*$/, '')
    const after = contentWithoutOldSection.slice(insertIdx).replace(/^\n*/, '')
    const entry = section.replace(/^\n*/, '').replace(/\n*$/, '')
    const updated = after
      ? `${before}\n\n\n${entry}\n\n\n${after}`
      : `${before}\n\n\n${entry}\n`

    if (startIdx !== -1) {
      console.log(`♻️  whats-new.adoc: replaced section for Version ${diff.comparison.newVersion}`)
    } else {
      console.log(`Done: whats-new.adoc updated with Version ${diff.comparison.newVersion}`)
    }

    fs.writeFileSync(whatsNewPath, updated, 'utf8')
  } catch (err) {
    console.error(`Error: Failed to update whats-new.adoc: ${err.message}`)
  }
}

/**
 * Derive the fragment anchor for a connector field heading.
 *
 * Field docs render each field as a section heading (for example,
 * `=== \`batching.byte_size\``), and the docs site builds section IDs with
 * `idprefix: ''` and `idseparator: '-'` (set in the shared global-attributes
 * component loaded by the Antora playbook). Under those settings Asciidoctor
 * derives IDs by downcasing the heading text, dropping characters that are
 * not word characters, hyphens, dots, or spaces (so `[]` array markers are
 * discarded), converting runs of dots and spaces to a single `-`, and
 * trimming any leading or trailing separator.
 *
 * Examples of rendered IDs this must match:
 * - `checkpoint_limit`                    -> `checkpoint_limit`
 * - `batching.byte_size`                  -> `batching-byte_size`
 * - `batching.processors[]`               -> `batching-processors`
 * - `sasl[].aws.credentials.from_ec2_role` -> `sasl-aws-credentials-from_ec2_role`
 *
 * Collision caveat: Asciidoctor de-duplicates repeated IDs on a page by
 * appending `-2`, `-3`, ... to later occurrences. If two fields on one page
 * normalize to the same anchor, the generated link resolves to the first
 * heading and the second gets the suffixed ID. This helper cannot detect
 * that, so a wrong-but-plausible link on a page with near-duplicate field
 * names should be checked against this behavior first.
 *
 * @param {string} fieldName - Field name as it appears in the connector data
 * @returns {string} Fragment anchor matching the rendered heading ID
 */
function fieldAnchor (fieldName) {
  const anchor = String(fieldName)
    .toLowerCase()
    // Characters that are invalid in section IDs (for example, `[` and `]`
    // array markers) are removed outright, matching Asciidoctor's
    // InvalidSectionIdCharsRx. The dots still supply the separators, so
    // every `[]` case stays correct (`sasl[].aws` -> `sasl-aws`).
    .replace(/[^ \w\-.]+/g, '')
    // idseparator '-' replaces runs of spaces and dots with a single hyphen.
    .replace(/[ .]+/g, '-')
    // idprefix '' means no leading separator, and Asciidoctor chomps a
    // trailing separator.
    .replace(/^-+/, '')
    .replace(/-+$/, '')
  // A name that normalizes to nothing would emit a malformed `#[...]` xref.
  return anchor || String(fieldName)
}

/**
 * Build a fields table for whats-new.adoc
 * @param {Array} fields - Field data
 * @param {Function} capFn - Caption function
 * @returns {string} AsciiDoc table
 */
function buildFieldsTable (fields, capFn, opts = {}) {
  const { showIntroducedIn = false } = opts
  const byField = {}
  for (const field of fields) {
    const [type, compName] = field.component.split(':')
    // Two components can gain the same field path in different releases
    // (`urls` arrived in 3.58.0 for one and 4.23.0 for another). Merging those
    // into a single row would publish the first version for both, so when the
    // version is on show it is part of the row's identity.
    const key = showIntroducedIn
      ? `${field.field}\u0000${field.introducedIn || ''}`
      : field.field
    if (!byField[key]) {
      byField[key] = {
        field: field.field,
        description: field.shortDescription || field.description,
        introducedIn: field.introducedIn,
        components: []
      }
    }
    byField[key].components.push({ type, name: compName })
  }

  let section = showIntroducedIn ? '[cols="1m,3,2a,1m"]\n' : '[cols="1m,3,2a"]\n'
  section += '|===\n'
  section += showIntroducedIn ? '|Field |Description |Affected components |Introduced in\n\n' : '|Field |Description |Affected components\n\n'

  for (const info of Object.values(byField)) {
    const fieldName = info.field
    const byType = {}
    for (const comp of info.components) {
      if (!byType[comp.type]) byType[comp.type] = []
      byType[comp.type].push(comp.name)
    }

    let componentList = ''
    for (const [type, names] of Object.entries(byType)) {
      if (componentList) componentList += '\n\n'

      const typeLabel = names.length === 1
        ? type.charAt(0).toUpperCase() + type.slice(1)
        : type.charAt(0).toUpperCase() + type.slice(1) + (type.endsWith('s') ? '' : 's')

      componentList += `*${typeLabel}:*\n\n`
      names.forEach(name => {
        componentList += `* xref:components:${type}/${name}.adoc#${fieldAnchor(fieldName)}[${name}]\n`
      })
    }

    // A | in the description would end the cell and shift the row.
    const desc = info.description ? capFn(info.description).replace(/\|/g, '\\|') : '// TODO: Add description'

    section += `|${fieldName}\n`
    section += `|${desc}\n`
    section += `|${componentList}\n`
    if (showIntroducedIn) section += `|${info.introducedIn || '-'}\n`
    section += '\n'
  }

  section += '|===\n\n'
  return section
}

/**
 * Build changed defaults table for whats-new.adoc
 * @param {Array} changedDefaults - Changed defaults data
 * @param {Function} capFn - Caption function
 * @returns {string} AsciiDoc table
 */
function buildChangedDefaultsTable (changedDefaults, capFn) {
  const byFieldAndDefaults = {}
  for (const change of changedDefaults) {
    const [type, compName] = change.component.split(':')
    // JSON keeps null apart from "null" and one object default apart from another.
    const compositeKey = JSON.stringify([change.field, change.oldDefault, change.newDefault])
    if (!byFieldAndDefaults[compositeKey]) {
      byFieldAndDefaults[compositeKey] = {
        field: change.field,
        oldDefault: change.oldDefault,
        newDefault: change.newDefault,
        description: change.shortDescription || change.description,
        components: []
      }
    }
    byFieldAndDefaults[compositeKey].components.push({ type, name: compName })
  }

  let section = '[cols="1m,1,1,3,2a"]\n'
  section += '|===\n'
  section += '|Field |Old default |New default |Description |Affected components\n\n'

  for (const [, info] of Object.entries(byFieldAndDefaults)) {
    // Values render as literal inline code through pass:c, which, unlike
    // `+...+`, also keeps values with ++ or with spaces at either end. Strings
    // that are empty, start or end with whitespace, or contain a newline show
    // as JSON, so " " and "\n" read as the values they are.
    const formatDefault = (val, asJson = false) => {
      // 'none' would read as a value, and is one for some fields (compression).
      if (val === undefined) return '_no default_'
      let text
      if (asJson) text = JSON.stringify(val)
      // A null default is declared (Default(nil)), so it renders as a value.
      else if (val === null) text = 'null'
      else if (typeof val === 'string') text = (val === '' || /^\s|\s$|\n/.test(val)) ? JSON.stringify(val) : val
      else if (typeof val === 'number' || typeof val === 'boolean') text = String(val)
      else text = JSON.stringify(val)
      return `\`pass:c[${text.replace(/\]/g, '\\]').replace(/\|/g, '\\|')}]\``
    }

    let oldVal = formatDefault(info.oldDefault)
    let newVal = formatDefault(info.newDefault)
    // A type change such as "5" to 5 or "null" to null would read as no
    // change, so show both sides as JSON.
    if (oldVal === newVal) {
      oldVal = formatDefault(info.oldDefault, true)
      newVal = formatDefault(info.newDefault, true)
    }
    // A | in the description would end the cell and shift the row.
    const desc = info.description ? capFn(info.description).replace(/\|/g, '\\|') : '// TODO: Add description'

    const byType = {}
    for (const comp of info.components) {
      if (!byType[comp.type]) byType[comp.type] = []
      byType[comp.type].push(comp.name)
    }

    let componentList = ''
    for (const [type, names] of Object.entries(byType)) {
      if (componentList) componentList += '\n\n'

      const typeLabel = names.length === 1
        ? type.charAt(0).toUpperCase() + type.slice(1)
        : type.charAt(0).toUpperCase() + type.slice(1) + (type.endsWith('s') ? '' : 's')

      componentList += `*${typeLabel}:*\n\n`
      names.forEach(name => {
        componentList += `* xref:components:${type}/${name}.adoc#${fieldAnchor(info.field)}[${name}]\n`
      })
    }

    section += `|${info.field}\n`
    section += `|${oldVal}\n`
    section += `|${newVal}\n`
    section += `|${desc}\n`
    section += `|${componentList}\n\n`
  }

  section += '|===\n\n'
  return section
}

/**
 * Log a collapsed list of files
 * @param {string} label - Label for the list
 * @param {Array} filesArray - Array of file paths
 * @param {number} maxToShow - Maximum items to show
 */
function logCollapsed (label, filesArray, maxToShow = 10) {
  console.log(`  • ${label}: ${filesArray.length} total`)
  const sample = filesArray.slice(0, maxToShow)
  sample.forEach(fp => console.log(`    – ${fp}`))
  const remaining = filesArray.length - sample.length
  if (remaining > 0) {
    console.log(`    … plus ${remaining} more`)
  }
  console.log('')
}


/**
 * Why a stored connect-<version>.json cannot stand in for a fresh fetch.
 *
 * The handler writes augmentConnectorData() output back over the same file, so
 * a stored snapshot is not necessarily raw binary output. Reusing an augmented
 * one would re-augment already-augmented data: the cloud-only and cgo-only
 * entries injected by the previous run are not in the new analysis, so they
 * survive with their platform markers reset and a cgo-only connector ends up
 * published as an ordinary OSS one. The version field is the only provenance
 * the downstream templates get, so a file that disagrees with its own name
 * cannot be trusted either.
 *
 * @param {Object} data - Parsed contents of connect-<version>.json
 * @param {string} version - Version the file is supposed to describe
 * @returns {string|null} Reason it cannot be reused, or null if it can
 */
function snapshotReuseBlocker (data, version) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return 'file is not a connector index'
  }

  if (typeof data.version === 'string' && data.version !== version) {
    return `file reports version ${data.version}`
  }

  const augmented = Object.values(data)
    .filter(Array.isArray)
    .some(components => components.some(c => c && typeof c === 'object' && (
      c.cloudSupported !== undefined ||
      c.requiresCgo !== undefined ||
      c.cloudOnly !== undefined
    )))

  if (augmented) {
    return 'file already carries cloud/cgo augmentation from an earlier run'
  }

  return null
}

/**
 * The release's connect-<version>.json from its docs asset, or null when the
 * binaries have to be compared instead, plus why. `source.reason` is one of:
 * - `release-asset`: the asset has the file
 * - `asset-missing-file`: the asset was read but has no such file (v4.115.x
 *   and older releases, or a release whose docs step didn't write it)
 * - `asset-unreadable`: the asset couldn't be read (`source.error` says why)
 * - `override`: --cloud-version or --cgo-version asks for Cloud or cgo
 *   availability from another Connect version's binaries (`source.cloudVersion`
 *   and `source.cgoVersion` carry them). Only a person running doc-tools or
 *   the MCP tool sets these; CI never does.
 *
 * @param {string} version - Connect version
 * @param {Object} [options] - Handler options
 * @returns {Promise<{attachment: Object|null, source: {reason: string, version: string, file: string, error?: string, cloudVersion?: string|null, cgoVersion?: string|null}}>}
 */
async function findReleaseAttachmentWithSource (version, options = {}) {
  const file = releaseAttachment.attachmentPath(version)
  const source = (reason, extra = {}) => ({ reason, version, file, ...extra })
  if (options.cloudVersion || options.cgoVersion) {
    const requested = { cloudVersion: options.cloudVersion || null, cgoVersion: options.cgoVersion || null }
    console.log(`ℹ️  ${require('./pr-summary-formatter.js').overrideRequestText({ version, ...requested })}, so ${version} is analyzed from the binaries rather than ${file}`)
    return { attachment: null, source: source('override', requested) }
  }
  try {
    const data = await releaseAttachment.waitForReleaseAttachment(version)
    if (data) {
      console.log(`✓ Using ${file} from the v${version} docs asset: no binary downloads needed`)
      return { attachment: data, source: source('release-asset') }
    }
    console.log(`ℹ️  The v${version} docs asset has no ${file}, so the binaries are compared instead`)
    return { attachment: null, source: source('asset-missing-file') }
  } catch (err) {
    console.warn(`Warning: Could not read ${file} from the v${version} docs asset (${err.message}), so the binaries are compared instead`)
    return { attachment: null, source: source('asset-unreadable', { error: err.message }) }
  }
}

/**
 * The release's connect-<version>.json from its docs asset, or null.
 * See findReleaseAttachmentWithSource().
 *
 * @param {string} version - Connect version
 * @param {Object} [options] - Handler options
 * @returns {Promise<Object|null>}
 */
async function findReleaseAttachment (version, options = {}) {
  return (await findReleaseAttachmentWithSource(version, options)).attachment
}

/**
 * Detect a fallback to the binaries that shouldn't have happened: the
 * release's docs asset has no readable attachment but the previous release's
 * (the version the diff compares against) does, so the release's docs step
 * likely stopped writing it. Advisory only: never throws or changes the exit
 * code, and returns null (logging why) whenever it can't tell.
 *
 * @param {Object|null} source - `source` from findReleaseAttachmentWithSource()
 * @param {string|null} previousVersion - Version the diff compares against
 * @returns {Promise<{version: string, previousVersion: string}|null>}
 */
async function checkUnexpectedFallback (source, previousVersion) {
  if (!source || !['asset-missing-file', 'asset-unreadable'].includes(source.reason)) return null
  if (!previousVersion || previousVersion === source.version) {
    console.log(`ℹ️  Not checking the previous release's docs asset: no previous version to compare v${source.version} against`)
    return null
  }
  let previous
  try {
    previous = await releaseAttachment.loadReleaseAttachment(previousVersion)
  } catch (err) {
    console.log(`ℹ️  Not checking for an unexpected fallback: could not read the v${previousVersion} docs asset (${err.message})`)
    return null
  }
  if (!previous) return null
  const warning = { version: source.version, previousVersion }
  console.warn(`Warning: ${require('./pr-summary-formatter.js').unexpectedFallbackMessage(warning)}`)
  return warning
}

/**
 * Warn once per component the release ships that Connect's docs_gen does not
 * document (the attachment's `undocumented` list) and return the list for the
 * PR summary. Advisory only: never throws or changes the exit code.
 *
 * @param {Object|null} attachment - Result of findReleaseAttachment()
 * @returns {Array<{type: string, name: string, builds: string[]}>}
 */
function reportUndocumentedComponents (attachment) {
  if (!attachment) return []
  const entries = releaseAttachment.undocumentedFromAttachment(attachment)
  for (const entry of entries) console.warn(releaseAttachment.undocumentedWarning(entry))
  return entries
}

/**
 * Cloud and cgo platform data for a version: from the release's attachment
 * when there is one, otherwise from downloading and comparing the standard,
 * Cloud, and cgo binaries.
 *
 * @param {string} version - Connect version
 * @param {Object} params
 * @param {Object|null} params.attachment - Result of findReleaseAttachment()
 * @param {string|null} params.cloudVersion - Cloud binary version for the fallback
 * @param {string} params.dataDir - Data directory for the fallback
 * @param {Object} params.analysisOptions - analyzeAllBinaries() options
 * @returns {Promise<Object>} analyzeAllBinaries()-shaped result
 */
async function resolvePlatformAnalysis (version, { attachment = null, cloudVersion = null, dataDir, analysisOptions = {} } = {}) {
  if (attachment) return releaseAttachment.binaryAnalysisFromAttachment(attachment)
  return analyzeAllBinaries(version, cloudVersion, dataDir, analysisOptions)
}

/**
 * Write the connector data the site's Bloblang playground and other tools
 * read to modules/components/attachments/connect-<version>.json, replacing
 * the previous version's.
 *
 * Skipped when the data came from the release's docs asset and there are no
 * overrides to merge: the docs site already serves the asset's copy
 * (extensions/modify-connect-tag-playbook.js), and a committed file of the
 * same name would take precedence over it. Committed files for older
 * versions are left alone in that case.
 *
 * @returns {string|null} Path written, or null when skipped
 */
function publishConnectorAttachment ({ newIndex, newVersion, overrides, fromReleaseAsset = false, root = process.cwd() }) {
  const hasOverrides = !!(overrides && fs.existsSync(overrides))
  if (fromReleaseAsset && !hasOverrides) {
    console.log(`⏭️  Not writing modules/components/attachments/connect-${newVersion}.json: the docs site serves the copy in the v${newVersion} docs asset`)
    return null
  }

  const mergedData = JSON.parse(JSON.stringify(newIndex))

  if (hasOverrides) {
    const { mergeOverrides, resolveReferences } = require('./generate-rpcn-connector-docs.js')
    const ovObj = JSON.parse(fs.readFileSync(overrides, 'utf8'))
    mergeOverrides(mergedData, resolveReferences(ovObj, ovObj))
  }

  const attachmentsRoot = path.resolve(root, 'modules/components/attachments')
  fs.mkdirSync(attachmentsRoot, { recursive: true })

  const existingVersions = fs.readdirSync(attachmentsRoot)
    .filter(f => /^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/.test(f))
    .map(f => {
      const match = f.match(/^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/)
      return match ? match[1] : null
    })
    .filter(v => v && semver.valid(v))

  const sortedVersions = semver.sort(existingVersions) // ascending order

  for (const version of sortedVersions) {
    const oldFile = `connect-${version}.json`
    const oldFilePath = path.join(attachmentsRoot, oldFile)
    fs.unlinkSync(oldFilePath)
    console.log(`🧹 Deleted old version from attachments: ${oldFile}`)
  }

  const destFile = path.join(attachmentsRoot, `connect-${newVersion}.json`)
  fs.writeFileSync(destFile, JSON.stringify(mergedData, null, 2), 'utf8')
  console.log(`✓ Published merged version to: ${path.relative(root, destFile)}`)
  return destFile
}

/**
 * Load or fetch connector data for a specific version
 * @param {string} version - Version to load (e.g., "4.50.0")
 * @param {string} dataDir - Directory where JSON files are stored
 * @param {Object} options - Options for fetching if needed
 * @param {boolean} [options.forceFresh] - Refetch even when a usable file exists
 * @param {Object|null} [options.attachment] - The release's connect-<version>.json
 *   (findReleaseAttachment()). When set, the snapshot comes from it and no
 *   binary is downloaded.
 * @returns {Promise<Object>} Parsed connector data
 */
async function loadConnectorDataForVersion(version, dataDir, options = {}) {
  const dataFile = path.join(dataDir, `connect-${version}.json`);

  // The attachment holds what the standard binary lists, plus the cgo-only
  // and cloud-only components and the platform flags. Strip those back off,
  // so the snapshot is the same raw data the binary would have given and the
  // augmentation step treats it the same way.
  if (options.attachment) {
    const parsed = releaseAttachment.ossIndexFromAttachment(options.attachment);
    const tmpFile = path.join(dataDir, `connect-${version}.tmp.json`);
    fs.writeFileSync(tmpFile, JSON.stringify(parsed, null, 2));
    fs.renameSync(tmpFile, dataFile);
    console.log(`✓ Connector data for ${version} from the release's docs asset`);
    return parsed;
  }

  // If forceFresh is set, always fetch even if file exists
  // This ensures we have accurate connector lists for diff comparison
  let reason = options.forceFresh ? 'force refresh requested' : 'file not found';

  if (!options.forceFresh && fs.existsSync(dataFile)) {
    let stored = null;
    let blocker = null;
    try {
      stored = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
      blocker = snapshotReuseBlocker(stored, version);
    } catch (err) {
      blocker = `file could not be parsed (${err.message})`;
    }

    if (!blocker) {
      console.log(`✓ Using existing data file: connect-${version}.json`);
      return stored;
    }

    console.warn(`↻ Ignoring existing connect-${version}.json: ${blocker}`);
    reason = blocker;
  }

  // Fetch fresh data
  console.log(`📥 Fetching data for ${version} (${reason})...`);

  // Fetch the OSS release asset for this exact version instead of asking rpk to
  // install it. rpk's validateVersion (rpk/pkg/cli/connect/install.go) matches
  // --connect-version against a regex that caps each segment at two digits, so
  // it rejects every version >= 4.100.0, which is every version worth asking
  // for. The cap is lifted in rpk v26.1.15 and on dev, but v26.1.14 and the
  // whole v26.2.x line still carry it, so which versions can be installed
  // depends on which rpk happens to be on PATH. Fetching the asset removes that
  // dependency instead of working around one rpk release, so this is the
  // permanent mechanism rather than something to revert once rpk ships a fix:
  // the plain OSS asset is the same build rpk would have installed, so the
  // schema is identical, and this leaves the caller's own Connect installation
  // untouched instead of forcing a managed plugin over the top of it.
  try {
    const { downloadBinary, getConnectorList, getBinaryCacheDir } = require('./connector-binary-analyzer.js');

    // Binaries go to the process-wide temp cache, never to dataDir: the
    // consuming repo commits dataDir, and the extracted binary is ~320 MB.
    const binaryPath = await downloadBinary('oss', version, getBinaryCacheDir());
    const parsed = getConnectorList(binaryPath);

    if (!parsed || typeof parsed !== 'object') {
      throw new Error('connector list was empty or not an object');
    }

    // The asset name embeds the version and the release was fetched by tag, so
    // a binary that reports a different version means the wrong asset was
    // downloaded. Fail rather than publish a snapshot under the wrong name.
    if (typeof parsed.version === 'string' && parsed.version !== version) {
      throw new Error(`asset reports version ${parsed.version}, not ${version}`);
    }

    // Write via a temp file so an interrupted run cannot leave a half-written
    // snapshot that the next run would happily reuse.
    const tmpFile = path.join(dataDir, `connect-${version}.tmp.json`);
    fs.writeFileSync(tmpFile, JSON.stringify(parsed, null, 2));
    fs.renameSync(tmpFile, dataFile);

    console.log(`✓ Successfully fetched data for version ${version}`);
    return parsed;
  } catch (error) {
    console.error(`❌ Failed to fetch data for version ${version}: ${error.message}`);
    // Carry the reason into the thrown error: this message is what reaches the
    // failure summary and the PR body, where a bare "data unavailable" sends
    // the reader back to the raw workflow log.
    throw new Error(`Cannot process version ${version} - data unavailable (${error.message})`);
  }
}

/**
 * Main handler for rpcn-connector-docs command
 * @param {Object} options - Command options
 */
async function handleRpcnConnectorDocs (options) {
  const dataDir = path.resolve(process.cwd(), options.dataDir)
  fs.mkdirSync(dataDir, { recursive: true })

  const timestamp = new Date().toISOString()

  let newVersion
  let dataFile
  let binaryAnalysis = null
  let draftsWritten = 0
  let draftFiles = []
  let needsAugmentation = false
  let csvMetadata = []
  // The release's connect-<version>.json from its docs asset, when it has one,
  // and where the platform data came from (for the PR summary).
  let attachment = null
  let platformSource = null

  if (options.fetchConnectors) {
    try {
      if (options.connectVersion) {
        if (!semver.valid(options.connectVersion)) {
          console.error(`Error: Invalid --connect-version format: ${options.connectVersion}`)
          console.error('Expected format: X.Y.Z (e.g., 4.50.0)')
          process.exit(1)
        }
        newVersion = options.connectVersion
        // An explicit version comes from the release asset rather than from
        // rpk, which rejects anything >= 4.100.0 on the rpk releases this
        // pipeline runs. See loadConnectorDataForVersion. Reuses an existing
        // snapshot when it is raw, unaugmented output for this same version,
        // and leaves the caller's own Connect install alone either way.
        console.log(`Fetching connector data for Connect ${newVersion}...`)
        ;({ attachment, source: platformSource } = await findReleaseAttachmentWithSource(newVersion, options))
        await loadConnectorDataForVersion(newVersion, dataDir, { attachment })
        dataFile = path.join(dataDir, `connect-${newVersion}.json`)
        needsAugmentation = true
        console.log(`Done: Fetched connector data for version ${newVersion}`)
      } else {
        // No version asked for, so read whatever rpk has: this is install's
        // unvalidated "latest" path, which the version regex never sees.
        newVersion = getRpkConnectVersion()
        console.log(`Fetching connector data from Connect ${newVersion}...`)

        const tmpFile = path.join(dataDir, `connect-${newVersion}.tmp.json`)
        const finalFile = path.join(dataDir, `connect-${newVersion}.json`)

        ;({ attachment, source: platformSource } = await findReleaseAttachmentWithSource(newVersion, options))
        if (attachment) {
          await loadConnectorDataForVersion(newVersion, dataDir, { attachment })
        } else {
          const fd = fs.openSync(tmpFile, 'w')
          spawnSync('rpk', ['connect', 'list', '--format', 'json-full'], { stdio: ['ignore', fd, 'inherit'] })
          fs.closeSync(fd)

          const rawJson = fs.readFileSync(tmpFile, 'utf8')
          // Deliberately plain JSON.parse/stringify, not bigIntJson: this is connect
          // data, which carries example config text as escaped JSON-shaped strings
          // (e.g. bloblang examples), indistinguishable by regex from real JSON
          // value position. bigIntJson's value-position regex matches inside such a
          // string and inserts stray quotes -- confirmed to throw on the real,
          // currently-published connect attachment, not merely round a number. A
          // plain round trip still silently rounds int64 defaults past MaxInt64 (the
          // pre-existing defect this file has always had), which is the safer
          // failure mode until a real JSON scanner replaces the regex.
          const parsed = JSON.parse(rawJson)
          fs.writeFileSync(finalFile, JSON.stringify(parsed, null, 2))
          fs.unlinkSync(tmpFile)
        }
        dataFile = finalFile
        needsAugmentation = true
        console.log(`Done: Fetched connector data for version ${newVersion}`)
      }

      // Fetch info.csv
      try {
        console.log(`Fetching info.csv for Connect v${newVersion}...`)
        const csvFile = path.join(dataDir, `connect-info-${newVersion}.csv`)

        if (!fs.existsSync(csvFile)) {
          await fetchFromGithub(
            'redpanda-data',
            'connect',
            'internal/plugins/info.csv',
            dataDir,
            `connect-info-${newVersion}.csv`,
            `v${newVersion}`
          )
          console.log(`Done: Fetched info.csv for version ${newVersion}`)
        } else {
          console.log(`✓ CSV already exists: connect-info-${newVersion}.csv`)
        }
      } catch (csvErr) {
        console.warn(`Warning: Failed to fetch info.csv: ${csvErr.message}`)
      }

      // Parse CSV metadata
      try {
        const csvFile = path.join(dataDir, `connect-info-${newVersion}.csv`)
        if (fs.existsSync(csvFile)) {
          csvMetadata = await parseCSVConnectors(csvFile, console)
        }
      } catch (csvParseErr) {
        console.warn(`Warning: Failed to parse info.csv: ${csvParseErr.message}`)
      }

      // Fetch Bloblang examples
      try {
        console.log(`Fetching Bloblang playground examples for Connect v${newVersion}...`)
        const examplesFile = path.join(dataDir, `bloblang-samples-${newVersion}.json`)

        if (!fs.existsSync(examplesFile)) {
          const tempExamplesDir = path.join(dataDir, `temp-playground-${newVersion}`)
          await fetchFromGithub(
            'redpanda-data',
            'connect',
            'docs/guides/bloblang/playground',
            tempExamplesDir,
            null,
            `v${newVersion}`
          )

          const yaml = require('js-yaml')
          const bloblangSamples = {}
          const files = fs.readdirSync(tempExamplesDir).filter(f => f.endsWith('.yaml') || f.endsWith('.yml'))

          for (const file of files) {
            try {
              const content = fs.readFileSync(path.join(tempExamplesDir, file), 'utf8')
              const parsedYaml = yaml.load(content)
              if (parsedYaml.title && parsedYaml.input && parsedYaml.mapping) {
                bloblangSamples[file] = parsedYaml
              }
            } catch (err) {
              console.warn(`Warning: Failed to parse ${file}: ${err.message}`)
            }
          }

          fs.writeFileSync(examplesFile, JSON.stringify(bloblangSamples, null, 2))
          fs.rmSync(tempExamplesDir, { recursive: true, force: true })
          console.log(`Done: Fetched ${Object.keys(bloblangSamples).length} Bloblang examples`)
        } else {
          console.log(`✓ Bloblang samples already exist: bloblang-samples-${newVersion}.json`)
        }
      } catch (examplesErr) {
        console.warn(`Warning: Failed to fetch Bloblang examples: ${examplesErr.message}`)
      }
    } catch (err) {
      console.error(`Error: Failed to fetch connectors: ${err.message}`)
      process.exit(1)
    }
  } else {
    const candidates = fs.readdirSync(dataDir)
      .filter(f => /^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/.test(f))
      .map(f => {
        const match = f.match(/^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/)
        return match ? match[1] : null
      })
      .filter(v => v && semver.valid(v))

    if (candidates.length === 0) {
      console.error('Error: No valid connect-<version>.json found. Use --fetch-connectors.')
      process.exit(1)
    }

    const sortedVersions = semver.rsort(candidates)
    newVersion = sortedVersions[0]
    dataFile = path.join(dataDir, `connect-${newVersion}.json`)
    ;({ attachment, source: platformSource } = await findReleaseAttachmentWithSource(newVersion, options))
  }

  // ========================================================================
  // Multi-Release Processing: Discover and process intermediate releases
  // ========================================================================

  const processIntermediate = !options.skipIntermediate && !options.oldData
  let versionsToProcess = []
  let intermediateProcessingResults = []

  if (processIntermediate) {
    // Determine starting version
    let startVersion = options.fromVersion

    if (startVersion && !semver.valid(startVersion)) {
      console.error(`Error: Invalid --from-version format: ${startVersion}`)
      console.error('Expected format: X.Y.Z (e.g., 4.50.0)')
      process.exit(1)
    }

    if (!startVersion) {
      // Try antora.yml first
      startVersion = getAntoraValue('asciidoc.attributes.latest-connect-version')

      // Fallback: check existing data files
      if (!startVersion) {
        const existingVersions = fs.readdirSync(dataDir)
          .filter(f => /^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/.test(f))
          .filter(f => f !== path.basename(dataFile))
          .map(f => {
            const match = f.match(/^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/)
            return match ? match[1] : null
          })
          .filter(v => v && semver.valid(v))

        if (existingVersions.length > 0) {
          const sortedVersions = semver.rsort(existingVersions)
          startVersion = sortedVersions[0]
        }
      }
    }

    if (startVersion && startVersion !== newVersion) {
      console.log(`\n${'='.repeat(80)}`)
      console.log(`🔍 Checking for intermediate releases between ${startVersion} and ${newVersion}...`)
      console.log('='.repeat(80))

      try {
        const intermediateReleases = await discoverIntermediateReleases(
          startVersion,
          newVersion,
          { includePrerelease: false, useCache: true }
        )

        versionsToProcess = intermediateReleases.map(r => r.version)

        // Process all version pairs EXCEPT the last one (which will be handled by the main flow)
        if (versionsToProcess.length > 2) {
          console.log(`\n📦 Processing ${versionsToProcess.length - 2} intermediate release(s)...\n`)

          for (let i = 0; i < versionsToProcess.length - 2; i++) {
            const fromVer = versionsToProcess[i]
            const toVer = versionsToProcess[i + 1]

            console.log(`\n${'─'.repeat(80)}`)
            console.log(`📋 Processing intermediate release: ${fromVer} → ${toVer}`)
            console.log('─'.repeat(80) + '\n')

            try {
              // Load data for both versions - FORCE FRESH to avoid stale/incomplete data
              // This ensures we have accurate connector lists for both versions
              const oldAttachment = await findReleaseAttachment(fromVer, options)
              const { attachment: newAttachment, source: newSource } = await findReleaseAttachmentWithSource(toVer, options)

              console.log(`Loading connector data for ${fromVer} (fresh fetch)...`)
              const oldData = await loadConnectorDataForVersion(fromVer, dataDir, { forceFresh: true, attachment: oldAttachment })

              console.log(`Loading connector data for ${toVer} (fresh fetch)...`)
              const newData = await loadConnectorDataForVersion(toVer, dataDir, { forceFresh: true, attachment: newAttachment })

              const analysisOptions = {
                skipCloud: false,
                skipCgo: false,
                cgoVersion: options.cgoVersion || null
              }

              // Determine cloud version for OLD release date
              const oldReleaseInfo = intermediateReleases.find(r => r.version === fromVer)
              let cloudVersionForOldRelease = options.cloudVersion || null

              if (!options.cloudVersion && oldReleaseInfo && oldReleaseInfo.date) {
                cloudVersionForOldRelease = await findCloudVersionForDate(oldReleaseInfo.date, { useCache: true })
                if (cloudVersionForOldRelease) {
                  console.log(`   Using cloud version ${cloudVersionForOldRelease} for old release ${fromVer}`)
                } else {
                  cloudVersionForOldRelease = fromVer
                }
              }

              // Determine cloud version for NEW release date
              const newReleaseInfo = intermediateReleases.find(r => r.version === toVer)
              let cloudVersionForRelease = options.cloudVersion || null

              if (!options.cloudVersion && newReleaseInfo && newReleaseInfo.date) {
                cloudVersionForRelease = await findCloudVersionForDate(newReleaseInfo.date, { useCache: true })
                if (cloudVersionForRelease) {
                  console.log(`   Using cloud version ${cloudVersionForRelease} for new release ${toVer}`)
                } else {
                  cloudVersionForRelease = toVer
                }
              }

              // Run binary analysis for BOTH versions to ensure symmetric comparison
              console.log(`\nAnalyzing binaries for OLD version ${fromVer}...`)
              const oldAnalysis = await resolvePlatformAnalysis(fromVer, {
                attachment: oldAttachment,
                cloudVersion: cloudVersionForOldRelease,
                dataDir,
                analysisOptions
              })

              console.log(`Done: Binary analysis for ${fromVer}:`)
              console.log(`   - OSS version: ${oldAnalysis.ossVersion}`)
              if (oldAnalysis.cgoOnly && oldAnalysis.cgoOnly.length > 0) {
                console.log(`   - CGO-only connectors: ${oldAnalysis.cgoOnly.length}`)
              }

              console.log(`\nAnalyzing binaries for NEW version ${toVer}...`)
              const intermediateAnalysis = await resolvePlatformAnalysis(toVer, {
                attachment: newAttachment,
                cloudVersion: cloudVersionForRelease,
                dataDir,
                analysisOptions
              })

              console.log(`Done: Binary analysis for ${toVer}:`)
              console.log(`   - OSS version: ${intermediateAnalysis.ossVersion}`)
              if (intermediateAnalysis.cloudVersion) {
                console.log(`   - Cloud version: ${intermediateAnalysis.cloudVersion}`)
              }
              if (intermediateAnalysis.comparison) {
                console.log(`   - Connectors in cloud: ${intermediateAnalysis.comparison.inCloud.length}`)
                console.log(`   - Self-hosted only: ${intermediateAnalysis.comparison.notInCloud.length}`)
                if (intermediateAnalysis.comparison.cloudOnly) {
                  console.log(`   - Cloud-only: ${intermediateAnalysis.comparison.cloudOnly.length}`)
                }
              }
              if (intermediateAnalysis.cgoOnly && intermediateAnalysis.cgoOnly.length > 0) {
                console.log(`   - CGO-only connectors: ${intermediateAnalysis.cgoOnly.length}`)
              }

              // Augment BOTH oldData and newData with their respective binary analysis
              // This ensures symmetric comparison - both have CGO/cloud connectors and metadata
              const { augmentedData: augmentedOldData, addedCgoCount: oldCgoCount, addedCloudOnlyCount: oldCloudOnlyCount } =
                augmentConnectorData(oldData, oldAnalysis)

              const { augmentedData: augmentedNewData, addedCgoCount: newCgoCount, addedCloudOnlyCount: newCloudOnlyCount } =
                augmentConnectorData(newData, intermediateAnalysis)

              console.log(`   - Augmented oldData: +${oldCgoCount} CGO-only, +${oldCloudOnlyCount} cloud-only`)
              console.log(`   - Augmented newData: +${newCgoCount} CGO-only, +${newCloudOnlyCount} cloud-only`)

              // Generate diff with BOTH augmented (symmetric comparison)
              console.log(`\nGenerating diff: ${fromVer} -> ${toVer}...`)
              const { generateConnectorDiffJson } = require('./report-delta.js')

              const diffData = generateConnectorDiffJson(
                augmentedOldData,
                augmentedNewData,
                {
                  oldVersion: fromVer,
                  newVersion: toVer,
                  timestamp,
                  binaryAnalysis: intermediateAnalysis,
                  oldBinaryAnalysis: oldAnalysis
                }
              )

              // Save diff
              const diffPath = path.join(dataDir, `connect-diff-${fromVer}_to_${toVer}.json`)
              fs.writeFileSync(diffPath, JSON.stringify(diffData, null, 2), 'utf8')
              console.log(`✓ Diff saved: ${path.basename(diffPath)}`)

              // Save augmented data back to file for subsequent iterations
              // This ensures the next version pair has consistent metadata when loading this version as oldData
              const augmentedDataPath = path.join(dataDir, `connect-${toVer}.json`)
              fs.writeFileSync(augmentedDataPath, JSON.stringify(augmentedNewData, null, 2), 'utf8')
              console.log(`✓ Augmented data saved: connect-${toVer}.json`)

              // Update what's-new if requested
              if (options.updateWhatsNew) {
                console.log(`Updating what's-new.adoc for ${toVer}...`)
                updateWhatsNew({ dataDir, oldVersion: fromVer, newVersion: toVer, binaryAnalysis: intermediateAnalysis })
              }

              intermediateProcessingResults.push({
                fromVersion: fromVer,
                toVersion: toVer,
                diffPath,
                platformSource: newSource,
                success: true
              })

              console.log(`✅ Completed processing: ${fromVer} → ${toVer}\n`)
            } catch (err) {
              console.error(`❌ Error processing ${fromVer} → ${toVer}: ${err.message}`)
              console.error('   Continuing with next version...\n')

              intermediateProcessingResults.push({
                fromVersion: fromVer,
                toVersion: toVer,
                error: err.message,
                success: false
              })
            }
          }

          console.log(`\n${'='.repeat(80)}`)
          console.log(`✓ Intermediate release processing complete`)
          console.log(`   Processed: ${intermediateProcessingResults.filter(r => r.success).length}/${intermediateProcessingResults.length} version pairs`)
          console.log('='.repeat(80) + '\n')
        }
      } catch (err) {
        console.warn(`\n⚠️  Warning: Failed to discover intermediate releases: ${err.message}`)
        console.warn('   Falling back to single version comparison...\n')
      }
    }
  }

  // ========================================================================
  // Main Processing: Handle the latest version (final iteration)
  // ========================================================================

  // options.partials is false with --no-partials: the connect repo publishes
  // the generated partials, so this run only updates release-level content.
  const writePartials = options.partials !== false
  let partialsWritten = 0, partialFiles = []
  const descriptionReports = []
  const lostSectionWarnings = []
  const styleRegressionWarnings = []
  // Both generator call sites (partials and drafts) feed the same PR summary,
  // so they collect through one function. Pushed inline, the draft call site
  // silently dropped descriptionReports for months: the structure reports for
  // newly drafted connectors, the ones most likely to need an upstream fix,
  // never reached the summary.
  const { collectGeneratorReports } = require('./pr-summary-formatter.js')
  const collect = (result) => collectGeneratorReports(result, { descriptionReports, lostSectionWarnings, styleRegressionWarnings })

  if (!writePartials) {
    console.log('Skipping connector partials (--no-partials): the connect repo provides them.')
  } else try {
    console.log('Generating connector partials...')
    const result = await generateRpcnConnectorDocs({
      data: dataFile,
      overrides: options.overrides,
      template: options.templateMain,
      templateIntro: options.templateIntro,
      templateFields: options.templateFields,
      templateExamples: options.templateExamples,
      templateMetadata: options.templateMetadata,
      templateDescription: options.templateDescription,
      templateBloblang: options.templateBloblang,
      writeFullDrafts: false,
      pruneOrphanedDescriptions: !!options.pruneOrphanedDescriptions,
      includeBloblang: !!options.includeBloblang,
      csvMetadata
    })
    partialsWritten = result.partialsWritten
    partialFiles = result.partialFiles
    collect(result)
  } catch (err) {
    console.error(`Error: Failed to generate partials: ${err.message}`)
    process.exit(1)
  }

  let oldIndex = {}
  let oldVersion = null
  if (options.oldData && fs.existsSync(options.oldData)) {
    // Load with platform metadata intact for accurate diff
    oldIndex = JSON.parse(fs.readFileSync(options.oldData, 'utf8'))
    const m = options.oldData.match(/connect-([\d.]+)\.json$/)
    if (m) oldVersion = m[1]
  } else {
    const existingVersions = fs.readdirSync(dataDir)
      .filter(f => /^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/.test(f))
      .filter(f => f !== path.basename(dataFile))
      .map(f => {
        const match = f.match(/^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/)
        return match ? match[1] : null
      })
      .filter(v => v && semver.valid(v))

    if (existingVersions.length > 0) {
      const sortedVersions = semver.rsort(existingVersions)
      oldVersion = sortedVersions[0]
      const oldFile = `connect-${oldVersion}.json`
      const oldPath = path.join(dataDir, oldFile)
      // Load with platform metadata intact for accurate diff
      oldIndex = JSON.parse(fs.readFileSync(oldPath, 'utf8'))
      console.log(`📋 Using old version data: ${oldFile}`)
    } else {
      oldVersion = getAntoraValue('asciidoc.attributes.latest-connect-version')
      if (oldVersion) {
        const oldPath = path.join(dataDir, `connect-${oldVersion}.json`)
        if (fs.existsSync(oldPath)) {
          // Load with platform metadata intact for accurate diff
          oldIndex = JSON.parse(fs.readFileSync(oldPath, 'utf8'))
        }
      }
    }
  }

  // Load with platform metadata intact for accurate diff
  let newIndex = JSON.parse(fs.readFileSync(dataFile, 'utf8'))

  // Save a clean copy of OSS data for binary analysis
  // Binary analyzer needs pure OSS data without augmented CGO/cloud connectors
  const cleanOssDataPath = path.join(dataDir, `._connect-${newVersion}-clean.json`)

  // Create clean version by removing augmented connectors
  const cleanData = buildCleanOssData(newIndex)

  fs.writeFileSync(cleanOssDataPath, JSON.stringify(cleanData, null, 2), 'utf8')

  const versionsMatch = oldVersion && newVersion && oldVersion === newVersion
  if (versionsMatch) {
    console.log(`\n✓ Already at version ${newVersion}`)
    console.log('  Skipping diff generation, but will run binary analysis.\n')
  }
  const alreadyDocumented = isAlreadyDocumented({
    dataDir,
    oldVersion,
    newVersion,
    latestDocumentedVersion: getAntoraValue('asciidoc.attributes.latest-connect-version'),
  })
  if (alreadyDocumented) {
    console.log(`\n✓ ${newVersion} is already documented (connect-diff-${oldVersion}_to_${newVersion}.json is committed)`)
    console.log('  Keeping that diff and the What\'s new section.\n')
  }

  // Binary analysis
  let oldBinaryAnalysis = null

  if (oldVersion) {
    const standalonePath = path.join(dataDir, `binary-analysis-${oldVersion}.json`)
    if (fs.existsSync(standalonePath)) {
      try {
        oldBinaryAnalysis = JSON.parse(fs.readFileSync(standalonePath, 'utf8'))
        console.log(`✓ Loaded old binary analysis from: binary-analysis-${oldVersion}.json`)
      } catch (err) {
        console.warn(`Warning: Failed to load ${standalonePath}: ${err.message}`)
      }
    }

    if (!oldBinaryAnalysis) {
      const diffFiles = fs.readdirSync(dataDir)
        .filter(f => f.startsWith('connect-diff-') && f.endsWith(`_to_${oldVersion}.json`))
        .sort()
        .reverse()

      for (const file of diffFiles) {
        const diffPath = path.join(dataDir, file)
        try {
          const oldDiff = JSON.parse(fs.readFileSync(diffPath, 'utf8'))
          if (oldDiff.binaryAnalysis) {
            oldBinaryAnalysis = {
              comparison: {
                inCloud: oldDiff.binaryAnalysis.details?.cloudSupported || [],
                notInCloud: oldDiff.binaryAnalysis.details?.selfHostedOnly || []
              },
              cgoOnly: oldDiff.binaryAnalysis.details?.cgoOnly || []
            }
            console.log(`✓ Loaded old binary analysis from: ${file}`)
            break
          }
        } catch {
          // Continue to next file
        }
      }
    }
  }

  // Always use clean OSS data for comparison
  // Temporarily rename the file so the analyzer finds it
  const expectedPath = path.join(dataDir, `connect-${newVersion}.json`)
  let tempRenamed = false

  try {
    console.log('\nAnalyzing connector binaries...')

    // The attachment needs no OSS snapshot on disk, so the swap is only for
    // the binary comparison.
    if (!attachment && fs.existsSync(cleanOssDataPath)) {
      if (fs.existsSync(expectedPath)) {
        fs.renameSync(expectedPath, path.join(dataDir, `._connect-${newVersion}-augmented.json.tmp`))
        tempRenamed = true
      }
      fs.copyFileSync(cleanOssDataPath, expectedPath)
    }

    const analysisOptions = {
      skipCloud: false,
      skipCgo: false,
      cgoVersion: options.cgoVersion || null
    }

    binaryAnalysis = await resolvePlatformAnalysis(newVersion, {
      attachment,
      cloudVersion: options.cloudVersion || null,
      dataDir,
      analysisOptions
    })

    console.log('Done: Binary analysis complete:')
    console.log(`   • OSS version: ${binaryAnalysis.ossVersion}`)

    if (binaryAnalysis.cloudVersion) {
      console.log(`   • Cloud version: ${binaryAnalysis.cloudVersion}`)
    }

    if (binaryAnalysis.comparison) {
      console.log(`   • Connectors in cloud: ${binaryAnalysis.comparison.inCloud.length}`)
      console.log(`   • Self-hosted only: ${binaryAnalysis.comparison.notInCloud.length}`)
      if (binaryAnalysis.comparison.cloudOnly && binaryAnalysis.comparison.cloudOnly.length > 0) {
        console.log(`   • Cloud-only connectors: ${binaryAnalysis.comparison.cloudOnly.length}`)
      }
    }

    if (binaryAnalysis.cgoOnly && binaryAnalysis.cgoOnly.length > 0) {
      console.log(`   • cgo-only connectors: ${binaryAnalysis.cgoOnly.length}`)
    }
  } catch (err) {
    console.error(`Warning: Binary analysis failed: ${err.message}`)
    console.error('   Continuing without binary analysis data...')
  } finally {
    // Restore the augmented file regardless of success or failure
    if (tempRenamed) {
      if (fs.existsSync(expectedPath)) {
        fs.unlinkSync(expectedPath)
      }
      const tmpPath = path.join(dataDir, `._connect-${newVersion}-augmented.json.tmp`)
      if (fs.existsSync(tmpPath)) {
        fs.renameSync(tmpPath, expectedPath)
      }
    }
  }

  // Augment data file
  if (needsAugmentation && binaryAnalysis) {
    try {
      console.log('\nAugmenting connector data with cloud/cgo fields...')

      const connectorData = JSON.parse(fs.readFileSync(dataFile, 'utf8'))

      const { augmentedData, augmentedCount, addedCgoCount, addedCloudOnlyCount } =
        augmentConnectorData(connectorData, binaryAnalysis)

      fs.writeFileSync(dataFile, JSON.stringify(augmentedData, null, 2), 'utf8')
      console.log(`Done: Augmented ${augmentedCount} connectors with cloud/cgo fields`)
      if (addedCgoCount > 0) {
        console.log(`   • Added ${addedCgoCount} cgo-only connectors to data file`)
      }
      if (addedCloudOnlyCount > 0) {
        console.log(`   • Added ${addedCloudOnlyCount} cloud-only connectors to data file`)
      }

      // Keep only the latest 2 versions (by semver), delete all others
      const dataVersions = fs.readdirSync(dataDir)
        .filter(f => /^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/.test(f))
        .map(f => {
          const match = f.match(/^connect-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.json$/)
          return match ? match[1] : null
        })
        .filter(v => v && semver.valid(v))
        .sort((a, b) => semver.rcompare(a, b)) // Sort descending (newest first)

      // Keep only the latest 2 versions
      const versionsToKeep = new Set(dataVersions.slice(0, 2))

      // Delete all older versions
      for (const version of dataVersions) {
        if (!versionsToKeep.has(version)) {
          const dataFile = `connect-${version}.json`
          const dataPath = path.join(dataDir, dataFile);
          fs.unlinkSync(dataPath);
          console.log(`🧹 Deleted old version from docs-data: ${dataFile}`);
        }
      }

      // Also clean up old CSV files (keep latest 2)
      const csvVersions = fs.readdirSync(dataDir)
        .filter(f => /^connect-info-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.csv$/.test(f))
        .map(f => {
          const match = f.match(/^connect-info-(\d+\.\d+\.\d+(?:-[0-9A-Za-z-.]+)?)\.csv$/)
          return match ? match[1] : null
        })
        .filter(v => v && semver.valid(v))
        .sort((a, b) => semver.rcompare(a, b))

      const csvToKeep = new Set(csvVersions.slice(0, 2))
      for (const version of csvVersions) {
        if (!csvToKeep.has(version)) {
          const csvFile = `connect-info-${version}.csv`
          const csvPath = path.join(dataDir, csvFile);
          fs.unlinkSync(csvPath);
          console.log(`🧹 Deleted old CSV from docs-data: ${csvFile}`);
        }
      }

      // IMPORTANT: Reload newIndex with augmented data for unified diff
      // The unified diff approach compares platform metadata to detect transitions
      newIndex = augmentedData
      console.log(`✓ Reloaded newIndex with augmented data for diff comparison`)
    } catch (err) {
      console.error(`Warning: Failed to augment data file: ${err.message}`)
    }
  }

  // Publish the connector data to attachments. The Bloblang playground and
  // other site tools read this file. It is skipped when the release's docs
  // asset already carries it (see publishConnectorAttachment).
  // IMPORTANT: This must run AFTER binary analysis and augmentation to include CGO-only connectors
  try {
    // Use the augmented newIndex which now includes CGO-only and cloud-only connectors
    publishConnectorAttachment({ newIndex, newVersion, overrides: options.overrides, fromReleaseAsset: !!attachment })
  } catch (err) {
    console.error(`Error: Failed to publish merged version: ${err.message}`)
  }

  // Generate diff JSON
  let diffJson = null
  if (!oldVersion) {
    console.warn('Warning: Skipping diff generation: oldVersion not available')
  } else if (versionsMatch) {
    console.log(`⏭️  Skipping diff generation: versions match (${oldVersion} === ${newVersion})`)
  } else if (alreadyDocumented) {
    console.log(`⏭️  Skipping diff generation: ${newVersion} is already documented`)
  } else {
    // FALLBACK: If binary analysis failed, strip CGO/cloud augmentation from old data
    // to prevent false "removed" reports when comparing augmented old vs non-augmented new
    let oldIndexForDiff = oldIndex
    // Check if CGO analysis specifically failed (cgoIndex will be undefined if CGO binary couldn't be analyzed)
    // The attachment has no cgo binary index, but carries the cgo-only flags.
    const cgoAnalysisFailed = !binaryAnalysis || !binaryAnalysis.ossVersion ||
      (!binaryAnalysis.cgoIndex && binaryAnalysis.source !== 'release-asset')
    if (cgoAnalysisFailed) {
      console.log('⚠️  Binary analysis unavailable - stripping CGO/cloud metadata from old data for clean comparison')

      // Strip CGO/cloud-only connectors and metadata from old data
      oldIndexForDiff = JSON.parse(JSON.stringify(oldIndex))
      let totalStripped = 0
      for (const type of COMPONENT_TYPE_KEYS_WITH_CONFIG) {
        if (Array.isArray(oldIndexForDiff[type])) {
          const originalCount = oldIndexForDiff[type].length

          // Remove connectors marked as CGO-only or cloud-only
          // These shouldn't appear as "removed" when binary analysis is unavailable
          oldIndexForDiff[type] = oldIndexForDiff[type].filter(c => {
            return !(c.requiresCgo || c.cloudOnly)
          })

          const removed = originalCount - oldIndexForDiff[type].length
          if (removed > 0) {
            console.log(`   • Stripped ${removed} CGO/cloud connectors from ${type}`)
            totalStripped += removed
          }

          // Remove platform metadata from remaining connectors
          stripPlatformMetadata(oldIndexForDiff[type])
        }
      }

      if (totalStripped > 0) {
        console.log(`   ✓ Total stripped: ${totalStripped} CGO/cloud connectors`)
      }
    }

    printDeltaReport(oldIndexForDiff, newIndex, { newVersion })

    const { generateConnectorDiffJson } = require('./report-delta.js')
    diffJson = generateConnectorDiffJson(
      oldIndexForDiff,
      newIndex,
      {
        oldVersion: oldVersion,
        newVersion,
        timestamp,
        binaryAnalysis,
        oldBinaryAnalysis
      }
    )

    // Filter out components that already have documentation
    const docRoots = {
      pages: path.resolve(process.cwd(), 'modules/components/pages'),
      partials: path.resolve(process.cwd(), 'modules/components/partials/components'),
      cloudOnly: path.resolve(process.cwd(), 'modules/components/partials/components/cloud-only')
    }

    if (diffJson.details && diffJson.details.newComponents) {
      const originalCount = diffJson.details.newComponents.length
      diffJson.details.newComponents = diffJson.details.newComponents.filter(comp => {
        const typePlural = comp.type.endsWith('s') ? comp.type : `${comp.type}s`
        const relPath = path.join(typePlural, `${comp.name}.adoc`)
        const docsExist = Object.values(docRoots).some(root =>
          fs.existsSync(path.join(root, relPath))
        )
        return !docsExist
      })
      const filteredCount = originalCount - diffJson.details.newComponents.length
      if (filteredCount > 0) {
        console.log(`   ℹ️  Filtered out ${filteredCount} components that already have documentation`)
      }
      // Update summary count
      if (diffJson.summary) {
        diffJson.summary.newComponents = diffJson.details.newComponents.length
      }
    }

    // Add new cgo-only components
    if (binaryAnalysis && binaryAnalysis.cgoOnly && binaryAnalysis.cgoOnly.length > 0) {
      // Define roots for checking if docs already exist
      const docRoots = {
        pages: path.resolve(process.cwd(), 'modules/components/pages'),
        partials: path.resolve(process.cwd(), 'modules/components/partials/components'),
        cloudOnly: path.resolve(process.cwd(), 'modules/components/partials/components/cloud-only')
      }

      let newCgoComponents

      if (oldBinaryAnalysis) {
        const oldCgoSet = new Set((oldBinaryAnalysis.cgoOnly || []).map(c => `${c.type}:${c.name}`))
        newCgoComponents = binaryAnalysis.cgoOnly.filter(cgoComp => {
          const wasInOldOss = oldIndex[cgoComp.type]?.some(c => c.name === cgoComp.name)
          const wasInOldCgo = oldCgoSet.has(`${cgoComp.type}:${cgoComp.name}`)

          // Check if docs already exist
          const typePlural = cgoComp.type.endsWith('s') ? cgoComp.type : `${cgoComp.type}s`
          const relPath = path.join(typePlural, `${cgoComp.name}.adoc`)
          const docsExist = Object.values(docRoots).some(root =>
            fs.existsSync(path.join(root, relPath))
          )

          return !wasInOldOss && !wasInOldCgo && !docsExist
        })
      } else {
        // Fallback when oldBinaryAnalysis is unavailable
        // NOTE: oldIndex is loaded from saved JSON files that have platform metadata stripped
        // (see stripPlatformMetadata() call before saving). This means checking requiresCgo === true
        // will always fail. We rely on the name match and docs existence check as a heuristic.
        // If a component with the same name exists in oldIndex OR docs exist, treat it as existing.
        newCgoComponents = binaryAnalysis.cgoOnly.filter(cgoComp => {
          // Check if component with same name existed in old index (metadata unavailable, just name match)
          const wasInOldIndex = oldIndex[cgoComp.type]?.some(c => c.name === cgoComp.name)

          // Check if docs already exist
          const typePlural = cgoComp.type.endsWith('s') ? cgoComp.type : `${cgoComp.type}s`
          const relPath = path.join(typePlural, `${cgoComp.name}.adoc`)
          const docsExist = Object.values(docRoots).some(root =>
            fs.existsSync(path.join(root, relPath))
          )

          // Only treat as new if it wasn't in the old index AND docs don't exist
          return !wasInOldIndex && !docsExist
        })
        if (newCgoComponents.length > 0) {
          console.log(`   ℹ️  No old binary analysis found - treating ${newCgoComponents.length} cgo components not in old OSS data as new`)
        }
      }

      if (newCgoComponents && newCgoComponents.length > 0) {
        console.log(`   • Found ${newCgoComponents.length} new cgo-only components`)
        newCgoComponents.forEach(cgoComp => {
          const typeSingular = cgoComp.type.replace(/s$/, '')
          diffJson.details.newComponents.push({
            name: cgoComp.name,
            type: typeSingular,
            status: cgoComp.status || '',
            version: '',
            description: cgoComp.description || '',
            summary: cgoComp.summary || ''
          })
        })
      }
    }

    const diffPath = path.join(dataDir, `connect-diff-${oldVersion}_to_${newVersion}.json`)
    fs.writeFileSync(diffPath, JSON.stringify(diffJson, null, 2), 'utf8')
    console.log(`Done: Connector diff JSON written to: ${diffPath}`)
    if (diffJson.binaryAnalysis) {
      console.log(`   • Includes binary analysis: OSS ${diffJson.binaryAnalysis.versions.oss}, Cloud ${diffJson.binaryAnalysis.versions.cloud || 'N/A'}, cgo ${diffJson.binaryAnalysis.versions.cgo || 'N/A'}`)
    }

    // Cleanup only individual diff files from THIS run (not master diff or diffs from intermediate processing)
    // We keep intermediate diffs to build the master diff at the end
    try {
      const currentRunDiffs = new Set();

      // Collect diffs from this run
      if (intermediateProcessingResults.length > 0) {
        intermediateProcessingResults.forEach(r => {
          if (r.diffPath) {
            currentRunDiffs.add(path.basename(r.diffPath));
          }
        });
      }
      currentRunDiffs.add(path.basename(diffPath)); // Current final diff

      // Find old diff files (not from this run, not master-diff)
      const oldDiffFiles = fs.readdirSync(dataDir)
        .filter(f =>
          f.startsWith('connect-diff-') &&
          f.endsWith('.json') &&
          !f.startsWith('connect-diff-master-') &&
          !currentRunDiffs.has(f)
        );

      if (oldDiffFiles.length > 0) {
        console.log(`🧹 Cleaning up ${oldDiffFiles.length} old diff file(s) from previous runs...`);
        oldDiffFiles.forEach(f => {
          const oldDiffPath = path.join(dataDir, f);
          fs.unlinkSync(oldDiffPath);
          console.log(`   • Deleted: ${f}`);
        });
      }
    } catch (err) {
      console.warn(`Warning: Failed to clean up old diff files: ${err.message}`);
    }
  }

  // Draft missing connectors
  if (options.draftMissing) {
    console.log('\nDrafting missing connectors…')
    try {
      const rawData = fs.readFileSync(dataFile, 'utf8')
      const dataObj = JSON.parse(rawData)

      const validConnectors = []
      COMPONENT_TYPE_KEYS.forEach(type => {
        if (Array.isArray(dataObj[type])) {
          dataObj[type].forEach(connector => {
            if (connector.name) {
              validConnectors.push({
                name: connector.name,
                type: type.replace(/s$/, ''),
                status: connector.status || connector.type || 'stable',
                cloudOnly: connector.cloudOnly === true,
                requiresCgo: connector.requiresCgo === true
              })
            }
          })
        }
      })

      // Add cgo-only connectors
      if (binaryAnalysis && binaryAnalysis.cgoOnly) {
        binaryAnalysis.cgoOnly.forEach(cgoConn => {
          const exists = validConnectors.some(c =>
            c.name === cgoConn.name && c.type === cgoConn.type.replace(/s$/, '')
          )
          if (!exists) {
            validConnectors.push({
              name: cgoConn.name,
              type: cgoConn.type.replace(/s$/, ''),
              status: cgoConn.status || 'stable',
              requiresCgo: true
            })
          }
        })
      }

      // Add cloud-only connectors
      if (binaryAnalysis && binaryAnalysis.comparison?.cloudOnly) {
        binaryAnalysis.comparison.cloudOnly.forEach(cloudConn => {
          const exists = validConnectors.some(c =>
            c.name === cloudConn.name && c.type === cloudConn.type.replace(/s$/, '')
          )
          if (!exists) {
            validConnectors.push({
              name: cloudConn.name,
              type: cloudConn.type.replace(/s$/, ''),
              status: cloudConn.status || 'stable',
              cloudOnly: true
            })
          }
        })
      }

      const roots = {
        pages: path.resolve(process.cwd(), 'modules/components/pages'),
        partials: path.resolve(process.cwd(), 'modules/components/partials/components'),
        cloudOnly: path.resolve(process.cwd(), 'modules/components/partials/components/cloud-only')
      }

      // Build a set of cloud-supported connectors (inCloud + cloudOnly, excluding self-hosted-only)
      const cloudSupportedSet = new Set()
      if (binaryAnalysis?.comparison) {
        // inCloud = available in both OSS and Cloud
        binaryAnalysis.comparison.inCloud?.forEach(c => {
          cloudSupportedSet.add(`${c.type}:${c.name}`)
        })
        // cloudOnly = only available in Cloud (not in OSS)
        binaryAnalysis.comparison.cloudOnly?.forEach(c => {
          cloudSupportedSet.add(`${c.type}:${c.name}`)
        })
      } else {
        // Fallback when binary analysis is unavailable:
        // Check all connectors that have cloudSupported flag or assume all non-deprecated are cloud-supported
        console.log('   ℹ️  Binary analysis unavailable - checking all non-deprecated connectors for cloud-docs')
        COMPONENT_TYPE_KEYS.forEach(type => {
          if (Array.isArray(dataObj[type])) {
            dataObj[type].forEach(connector => {
              // Include if cloudSupported is explicitly true, or if it's null/undefined and not deprecated
              const isCloudSupported = connector.cloudSupported === true ||
                (connector.cloudSupported == null && connector.status !== 'deprecated')
              if (isCloudSupported && connector.name) {
                // Store type as plural to match binary analysis format
                cloudSupportedSet.add(`${type}:${connector.name}`)
              }
            })
          }
        })
      }

      // Check for missing connector documentation in rp-connect-docs
      // `type` came from a data key, and the rate-limit family's data key
      // ('rate-limits') is not its directory name ('rate_limits'). Resolve the
      // directory against disk per root, or every existing rate-limit page is
      // reported missing and drafted again beside itself.
      const allMissing = validConnectors.filter(({ name, type, cloudOnly }) => {
        const relPathIn = (root) => path.join(resolvePageTypeDir(root, `${type}s`), `${name}.adoc`)

        // For cloud-only connectors, ONLY check the cloud-only directory
        if (cloudOnly) {
          return !fs.existsSync(path.join(roots.cloudOnly, relPathIn(roots.cloudOnly)))
        }

        // For regular connectors, check pages and partials (not cloud-only)
        const existsInAny = [roots.pages, roots.partials].some(root =>
          fs.existsSync(path.join(root, relPathIn(root)))
        )
        return !existsInAny
      })

      // Check for cloud-supported connectors missing from cloud-docs repo (via GitHub API)
      const missingFromCloudDocs = []
      const cloudDocsErrors = []
      if (cloudSupportedSet.size > 0 && options.checkCloudDocs !== false) {
        console.log('\n   INFO: Checking cloud-docs repository for missing connector pages...')

        // Use shared Octokit instance
        const octokit = require('../../cli-utils/octokit-client')

        try {
          // Optimization: Fetch entire directory tree in 1 API call instead of 471 individual calls
          console.log('   Fetching cloud-docs directory tree (1 API call)...')

          let existingFiles = new Set()

          try {
            // Get the tree for the components directory
            const { data: tree } = await octokit.git.getTree({
              owner: 'redpanda-data',
              repo: 'cloud-docs',
              tree_sha: 'main:modules/develop/pages/connect/components',
              recursive: true
            })

            // Build a set of existing file paths for O(1) lookup
            tree.tree.forEach(item => {
              if (item.type === 'blob' && item.path.endsWith('.adoc')) {
                existingFiles.add(item.path)
              }
            })

            console.log(`   Loaded ${existingFiles.size} existing connector pages from cloud-docs`)
          } catch (treeError) {
            console.log(`   WARNING: Could not fetch tree (${treeError.status}), falling back to individual checks`)
            // If tree API fails, fall back to individual checks (old behavior)
            existingFiles = null
          }

          // Check each cloud-supported connector
          // Filter to only check actual connector/component types that need individual pages
          // NOT the shared CONNECTOR_TYPE_DIRS: this list deliberately omits
          // rate_limits, per the comment below. rate_limits does have
          // per-component pages, so the omission looks like a bug and rate
          // limits are never checked for a cloud-docs stub -- but changing it
          // adds cloud-docs findings in a path with no test coverage, so it
          // needs its own ticket rather than riding along here.
          const connectorTypes = ['inputs', 'outputs', 'processors', 'caches', 'buffers', 'scanners', 'metrics', 'tracers']

          for (const connectorKey of cloudSupportedSet) {
            const [type, name] = connectorKey.split(':')

            // Skip non-connector types (config, bloblang-functions, bloblang-methods, rate-limits)
            if (!connectorTypes.includes(type)) {
              continue
            }

            // Skip deprecated connectors - they don't need cloud-docs pages
            if (Array.isArray(dataObj[type])) {
              const connector = dataObj[type].find(c => c.name === name)
              if (connector && connector.status === 'deprecated') {
                continue
              }
            }

            const relativePath = `${type}/${name}.adoc`
            const fullPath = `modules/develop/pages/connect/components/${relativePath}`

            // Fast path: Check against tree if we have it
            if (existingFiles !== null) {
              if (!existingFiles.has(relativePath)) {
                missingFromCloudDocs.push({ type, name, path: fullPath })
              }
              continue
            }

            // Fallback path: Individual API calls (only if tree fetch failed)
            try {
              await octokit.repos.getContent({
                owner: 'redpanda-data',
                repo: 'cloud-docs',
                path: fullPath,
                ref: 'main'
              })
              // File exists, no action needed
            } catch (error) {
              if (error.status === 404) {
                // File doesn't exist in cloud-docs
                missingFromCloudDocs.push({ type, name, path: fullPath })
              } else {
                // Non-404 error - record as error
                cloudDocsErrors.push({
                  type,
                  name,
                  path: fullPath,
                  status: error.status || 'unknown',
                  message: error.message
                })
              }
            }
          }

          // Report results
          if (cloudDocsErrors.length > 0) {
            console.log(`   WARNING: Encountered ${cloudDocsErrors.length} error(s) while checking cloud-docs (check inconclusive):`)
            cloudDocsErrors.forEach(({ type, name, status, message }) => {
              console.log(`      - ${type}/${name} - Status ${status}: ${message}`)
            })
            console.log(`   INFO: Please resolve these errors (e.g., check GITHUB_TOKEN or VBOT_GITHUB_API_TOKEN, API rate limits, network connectivity)`)
            if (missingFromCloudDocs.length > 0) {
              console.log(`   INFO: Additionally, ${missingFromCloudDocs.length} connector(s) confirmed missing from cloud-docs:`)
              missingFromCloudDocs.forEach(({ type, name }) => {
                console.log(`      - ${type}/${name}`)
              })
            }
          } else if (missingFromCloudDocs.length > 0) {
            console.log(`   WARNING: Found ${missingFromCloudDocs.length} cloud-supported connector(s) missing from cloud-docs:`)
            missingFromCloudDocs.forEach(({ type, name }) => {
              console.log(`      - ${type}/${name}`)
            })
            console.log(`   INFO: These connectors need pages added to https://github.com/redpanda-data/cloud-docs`)
          } else {
            console.log(`   All cloud-supported connectors have pages in cloud-docs`)
          }
        } catch (error) {
          console.log(`   WARNING: Could not check cloud-docs: ${error.message}`)
        }
      }

      const missingConnectors = allMissing.filter(c =>
        !c.name.includes('sql_driver') &&
        c.status !== 'deprecated'
      )

      if (missingConnectors.length === 0) {
        console.log('Done: All connectors (excluding sql_drivers) already have docs—nothing to draft.')
      } else {
        console.log(`Docs missing for ${missingConnectors.length} connectors:`)
        missingConnectors.forEach(({ name, type }) => {
          console.log(`   • ${type}/${name}`)
        })
        console.log('')

        const filteredDataObj = {}

        for (const [key, arr] of Object.entries(dataObj)) {
          if (!Array.isArray(arr)) {
            filteredDataObj[key] = arr
            continue
          }
          filteredDataObj[key] = arr.filter(component =>
            missingConnectors.some(
              m => m.name === component.name && `${m.type}s` === key
            )
          )
        }

        const cgoMissing = missingConnectors.filter(m => m.requiresCgo)
        if (cgoMissing.length > 0 && binaryAnalysis && binaryAnalysis.cgoIndex) {
          console.log('Fetching cgo-only connector schemas for drafting...')
          cgoMissing.forEach(cgo => {
            const typeKey = `${cgo.type}s`
            if (binaryAnalysis.cgoIndex[typeKey]) {
              const cgoConnector = binaryAnalysis.cgoIndex[typeKey].find(c => c.name === cgo.name)
              if (cgoConnector) {
                if (!filteredDataObj[typeKey]) filteredDataObj[typeKey] = []
                filteredDataObj[typeKey].push(cgoConnector)
                console.log(`   • Added cgo connector schema: ${cgo.type}/${cgo.name}`)
              }
            }
          })
        }

        const cloudMissing = missingConnectors.filter(m => m.cloudOnly)
        if (cloudMissing.length > 0 && binaryAnalysis && binaryAnalysis.cloudIndex) {
          console.log('Fetching cloud-only connector schemas for drafting...')
          cloudMissing.forEach(cloud => {
            const typeKey = `${cloud.type}s`
            if (binaryAnalysis.cloudIndex[typeKey]) {
              const cloudConnector = binaryAnalysis.cloudIndex[typeKey].find(c => c.name === cloud.name)
              if (cloudConnector) {
                if (!filteredDataObj[typeKey]) filteredDataObj[typeKey] = []
                filteredDataObj[typeKey].push(cloudConnector)
                console.log(`   • Added cloud-only connector schema: ${cloud.type}/${cloud.name}`)
              }
            }
          })
        }

        const tempDataPath = path.join(dataDir, '._filtered_connect_data.json')
        fs.writeFileSync(tempDataPath, JSON.stringify(filteredDataObj, null, 2), 'utf8')

        const draftResult = await generateRpcnConnectorDocs({
          data: tempDataPath,
          overrides: options.overrides,
          template: options.templateMain,
          templateFields: options.templateFields,
          templateExamples: options.templateExamples,
          templateMetadata: options.templateMetadata,
          templateDescription: options.templateDescription,
          templateIntro: options.templateIntro,
          writeFullDrafts: true,
          writePartials,
          cgoOnly: binaryAnalysis?.cgoOnly || [],
          cloudOnly: binaryAnalysis?.comparison?.cloudOnly || [],
          csvMetadata
        })

        fs.unlinkSync(tempDataPath)
        draftsWritten = draftResult.draftsWritten
        draftFiles = draftResult.draftFiles
        collect(draftResult)
      }
    } catch (err) {
      console.error(`Error: Could not draft missing: ${err.message}`)
      process.exit(1)
    }
  }

  // Update nav.adoc if drafts were generated
  if (draftFiles && draftFiles.length > 0) {
    try {
      const { updateNavFromDrafts } = require('./update-nav.js')
      const navResult = updateNavFromDrafts(draftFiles)

      if (navResult.updated > 0) {
        console.log(`\nDone: Updated nav.adoc: added ${navResult.updated} connector${navResult.updated !== 1 ? 's' : ''}`)
        navResult.updates.forEach(u => {
          console.log(`   • ${u.type}/${u.name}`)
        })
      }

      if (navResult.skippedCount > 0) {
        console.log(`\nℹ️  Skipped ${navResult.skippedCount} connector${navResult.skippedCount !== 1 ? 's' : ''}:`)
        navResult.skipped.forEach(s => {
          console.log(`   • ${s.type}/${s.name} (${s.reason})`)
        })
      }
    } catch (err) {
      console.error(`Warning: Failed to update nav.adoc: ${err.message}`)
    }
  }

  // Create master diff if we processed intermediate releases
  let masterDiff = null
  if (intermediateProcessingResults.length > 0) {
    try {
      const { createMasterDiff } = require('./multi-version-summary.js')
      const masterDiffPath = path.join(dataDir, `connect-diff-master-${intermediateProcessingResults[0].fromVersion}_to_${newVersion}.json`)
      const finalDiffPath = path.join(dataDir, `connect-diff-${oldVersion}_to_${newVersion}.json`)
      masterDiff = createMasterDiff(intermediateProcessingResults, finalDiffPath, masterDiffPath)
    } catch (err) {
      console.error(`Warning: Failed to create master diff: ${err.message}`)
    }
  }

  // Generate PR summary
  try {
    const { printPRSummary, renderLostSectionWarnings, renderStyleRegressionWarnings, renderDescriptionReports, renderUndocumentedComponents } = require('./pr-summary-formatter.js')
    const undocumentedComponents = reportUndocumentedComponents(attachment)
    // Use master diff if available, otherwise use single diff. Content-loss
    // warnings and structure reports ride the diff object so they land in the
    // PR summary body instead of dying in the collapsed workflow log.
    const summaryDiff = masterDiff || diffJson
    if (summaryDiff) {
      if (lostSectionWarnings.length) summaryDiff.lostSectionWarnings = lostSectionWarnings
      if (styleRegressionWarnings.length) summaryDiff.styleRegressionWarnings = styleRegressionWarnings
      if (descriptionReports.length) summaryDiff.descriptionReports = descriptionReports
      if (undocumentedComponents.length) summaryDiff.undocumentedComponents = undocumentedComponents
      summaryDiff.platformSource = platformSource
      summaryDiff.releasePlatformSources = intermediateProcessingResults
        .filter(r => r.success && r.platformSource)
        .map(r => r.platformSource)
      const fallbackWarning = await checkUnexpectedFallback(platformSource, oldVersion)
      if (fallbackWarning) summaryDiff.platformFallbackWarning = fallbackWarning
      printPRSummary(summaryDiff, binaryAnalysis, draftFiles, masterDiff ? true : false)
    } else if (lostSectionWarnings.length || styleRegressionWarnings.length || descriptionReports.length || undocumentedComponents.length) {
      // No diff to summarize (no prior version, or versions match), but this
      // run still produced content-loss warnings or description-structure
      // reports that a reviewer needs to see -- print them on their own
      // instead of losing them because there was nothing to diff against.
      const lines = [
        ...renderLostSectionWarnings(lostSectionWarnings),
        ...renderStyleRegressionWarnings(styleRegressionWarnings),
        ...renderDescriptionReports(descriptionReports),
        ...renderUndocumentedComponents(undocumentedComponents)
      ]
      console.log('\n' + lines.join('\n') + '\n')
    }
  } catch (err) {
    console.error(`Warning: Failed to generate PR summary: ${err.message}`)
  }

  // Check for failures in intermediate processing before updating Antora version
  if (intermediateProcessingResults.length > 0) {
    const failures = intermediateProcessingResults.filter(r => !r.success)
    if (failures.length > 0) {
      console.error(`\n❌ Cannot update Antora version: ${failures.length} intermediate release(s) failed to process`)
      failures.forEach(f => {
        console.error(`   • ${f.fromVersion} → ${f.toVersion}: ${f.error}`)
      })
      process.exit(1)
    }
  }

  const wrote = setAntoraValue('asciidoc.attributes.latest-connect-version', newVersion)
  if (wrote) {
    console.log(`Done: Updated Antora version: ${newVersion}`)
  }

  console.log('Generation Report:')
  console.log(`   • Partial files: ${partialsWritten}`)
  const fieldsPartials = partialFiles.filter(fp => fp.includes('/fields/'))
  const examplesPartials = partialFiles.filter(fp => fp.includes('/examples/'))

  logCollapsed('Fields partials', fieldsPartials, 10)
  logCollapsed('Examples partials', examplesPartials, 10)

  if (options.draftMissing) {
    console.log(`   • Full drafts:   ${draftsWritten}`)
    const draftFilePaths = draftFiles.map(df => typeof df === 'string' ? df : df.path)
    logCollapsed('Draft files', draftFilePaths, 5)
  }

  // Update whats-new.adoc
  if (options.updateWhatsNew) {
    if (!oldVersion) {
      console.warn('Warning: Skipping whats-new update: oldVersion not available')
    } else if (alreadyDocumented) {
      console.log(`⏭️  Skipping whats-new update: ${newVersion} is already documented`)
    } else {
      updateWhatsNew({ dataDir, oldVersion, newVersion, binaryAnalysis })
    }
  }

  console.log('\n📄 Summary:')
  console.log(`   • Run time: ${timestamp}`)
  console.log(`   • Version used: ${newVersion}`)

  if (intermediateProcessingResults.length > 0) {
    const successCount = intermediateProcessingResults.filter(r => r.success).length
    console.log(`   • Intermediate releases processed: ${successCount}/${intermediateProcessingResults.length}`)

    if (successCount < intermediateProcessingResults.length) {
      console.log('   ⚠️  Some intermediate releases failed:')
      intermediateProcessingResults.filter(r => !r.success).forEach(r => {
        console.log(`      - ${r.fromVersion} → ${r.toVersion}: ${r.error}`)
      })
    }
  }

  // Note: Version cleanup is handled earlier in the augmentation phase (versionsToKeep logic)
  // This preserves intermediate versions needed for diff generation while removing unneeded files

  process.exit(0)
}

module.exports = {
  handleRpcnConnectorDocs,
  isAlreadyDocumented,
  updateWhatsNew,
  capToTwoSentences,
  augmentConnectorData,
  buildCleanOssData,
  loadConnectorDataForVersion,
  snapshotReuseBlocker,
  findReleaseAttachment,
  findReleaseAttachmentWithSource,
  checkUnexpectedFallback,
  reportUndocumentedComponents,
  resolvePlatformAnalysis,
  publishConnectorAttachment,
  fieldAnchor,
  buildFieldsTable,
  buildChangedDefaultsTable
}
