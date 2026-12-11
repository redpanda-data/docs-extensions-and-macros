'use strict'

const $glossaryContexts = Symbol('$glossaryContexts')
const { posix: path } = require('path')
const logger = require('@antora/logger')('glossary-macro')
const { escapeHtml } = require('../extension-utils/html-utils')
const { parseTermFile, labelKey } = require('../extension-utils/glossary-terms')

// Backtick-monospace in hover-text. The unconstrained (double-backtick) form is
// matched first, otherwise it leaves a stray delimiter on each side.
const MONOSPACE_RX = /``([^`]+)``|`([^`]+)`/g

// Only a data-* tooltip is read by a JS tooltip library that renders it as HTML;
// the native title attribute is always plain text. Shared with the
// glossary-tooltip validation below so the two cannot drift apart.
function tooltipRendersHtml (tooltipAttr) {
  return typeof tooltipAttr === 'string' && tooltipAttr.startsWith('data-')
}

// hover-text is raw, unconverted source text, so it has to be escaped before it
// lands in an HTML attribute. How many passes depends on the consumer:
//
//   title   The browser decodes the attribute once and shows the result as
//           text, so one pass is exactly right.
//   data-*  docs-ui initializes tippy on these with allowHTML: true
//           (docs-ui/src/js/12-activate-tooltips.js), which means the value is
//           decoded once by the HTML parser and then parsed AGAIN as HTML by
//           innerHTML. A single pass is spent on that first decode and escaped
//           markup comes back to life -- `<img onerror=...>` in hover-text
//           became a live element that fired. Escape twice so one level
//           survives the decode, and add <code> afterwards so it is the only
//           live markup in the value.
//
// Set definitionIsHtml for a definition that Asciidoctor already converted --
// the inline glossterm:term[definition] form arrives as HTML, unlike a term
// file's raw :hover-text: value -- so it is escaped once rather than twice and
// its markup survives to the reader instead of being shown as literal tags.
function formatTooltipDefinition (text, tooltipAttr, definitionIsHtml) {
  if (!tooltipRendersHtml(tooltipAttr)) return escapeHtml(text)
  if (definitionIsHtml) {
    // Already HTML, so one pass is right: the attribute decode hands the markup
    // back intact for innerHTML to render, and a quote in the text still cannot
    // terminate the attribute early.
    return escapeHtml(text)
  }
  return escapeHtml(escapeHtml(text)).replace(
    MONOSPACE_RX,
    (match, unconstrained, constrained) =>
      `<code>${unconstrained !== undefined ? unconstrained : constrained}</code>`
  )
}

module.exports.register = function (registry, config = {}) {

  const vfs = adaptVfs()

  function adaptVfs () {
    function getKey (src) {
      return `${src.version}@${src.component}`
    }
    const contentCatalog = config.contentCatalog
    if (!contentCatalog[$glossaryContexts]) contentCatalog[$glossaryContexts] = {}
    const glossaryContexts = contentCatalog[$glossaryContexts]
    // Check if the terms have been cached
    const sharedKey = 'sharedTerms'
    if (!glossaryContexts[sharedKey]) {
      // Get the term files from the 'shared' component
      const termFiles = contentCatalog.findBy({ component: 'shared', module: 'terms', family: 'partial' })
      // Parse the term files (extension-utils/glossary-terms.js, shared with
      // aggregate-terms and doc-tools check-metadata).
      const termMap = new Map();

      const terms = termFiles.map(file => {
        const parsed = parseTermFile(file.contents, { path: file.path })
        if (!parsed) {
          logger.warn(`Skipping term ${file.path} due to missing 'term-name' and/or 'hover-text attributes'.`)
          return null
        }

        if (termMap.has(parsed.term)) {
          throw new Error(`Error: Duplicate term-name '${parsed.term}' found in ${file.src.fileUri || file.src.editUrl}.`);
        }

        termMap.set(parsed.term, true);

        const termObject = {
          term: parsed.term,
          def: parsed.def,
          category: parsed.category,
          altLabels: parsed.altLabels,
          pageTitle: parsed.pageTitle,
          content: parsed.content
        }

        if (parsed.link && parsed.link.trim() !== '') {
          termObject.link = parsed.link
        }

        return termObject
      }).filter(Boolean)

      // Store the terms in the cache
      glossaryContexts[sharedKey] = terms
    }
    const key = getKey(config.file.src)
    if (!glossaryContexts[key]) {
      glossaryContexts[key] = {
        gloss: glossaryContexts[sharedKey],
        self: undefined,
      }
    }
    const context = glossaryContexts[key]
    return {
      getContext: () => context,
    }
  }

  // Characters to replace by '-' in generated idprefix
  const IDRX = /[\/ _.-]+/g

  function termId(term) {
    // Remove brackets before replacing other characters
    const noBracketsTerm = term.replace(/[\[\]\(\)]/g, '') // Remove brackets
    return noBracketsTerm.toLowerCase().replace(IDRX, '-')
  }


  // The term a glossterm target names: its term-name exactly, otherwise its
  // term-name or one of its alt-labels, ignoring case, otherwise the term
  // whose ID the target spells (glossterm:seed-server[] for "seed server").
  // Older pages name a term by its file name, and their branches are not
  // edited any more.
  function findTerm (gloss, target) {
    const exact = gloss.find((candidate) => candidate.term === target)
    if (exact) return exact
    const key = labelKey(target)
    const id = termId(target)
    return gloss.find((candidate) => labelKey(candidate.term) === key) ||
      gloss.find((candidate) => (candidate.altLabels || []).some((alt) => labelKey(alt) === key)) ||
      gloss.find((candidate) => termId(candidate.term) === id)
  }

  const warned = new Set()
  function warnUndefined (file, term) {
    const where = file && file.src ? `${file.src.component}:${file.src.module}:${file.src.relative}` : ''
    const key = `${where}|${term}`
    if (warned.has(key)) return
    warned.add(key)
    const message = `glossterm:${term}[] has no glossary entry; add shared/modules/terms/partials/<term>.adoc or pass a definition`
    if (file && file.src) logger.warn({ file: file.src }, message)
    else logger.warn(message)
  }

  const TRX = /(<[a-z]+)([^>]*>.*)/

  function glossaryInlineMacro () {
    return function () {
      const self = this
      self.named('glossterm')
      //Specifying the regexp allows spaces in the term.
      self.$option('regexp', /glossterm:([^[]+)\[(|.*?[^\\])\]/)
      self.positionalAttributes(['definition', 'customText']); // Allows for specifying custom link text
      self.process(function (parent, target, attributes) {
        const term = attributes.term || target
        const customText = attributes.customText || term;
        const document = parent.document
        const context = vfs.getContext()
        const customLinkCandidate = context.gloss.find(candidate => 'link' in candidate && candidate.term === term);
        let customLink;
        if (customLinkCandidate) {
          customLink = customLinkCandidate.link;
        }
        var tooltip = document.getAttribute('glossary-tooltip')
        if (tooltip === 'true') tooltip = 'data-glossary-tooltip'
        if (tooltip && tooltip !== 'title' && !tooltipRendersHtml(tooltip)) {
          logger.warn(`glossary-tooltip attribute '${tooltip}' must be 'true', 'title', or start with 'data-`)
          tooltip = undefined
        }
        const logTerms = document.hasAttribute('glossary-log-terms')
        var definition;
        var pageTitle;
        // A term file's :hover-text: is raw source text, but the definition
        // passed inline as glossterm:term[definition] has already been through
        // Asciidoctor's inline substitutions, so the two need different escaping.
        var definitionIsHtml = false;
        const found = findTerm(context.gloss, term)
        if (found && !customLink && found.link) customLink = found.link
        if (found) {
          definition = found.def
          pageTitle = found.pageTitle
        } else {
          definition = attributes.definition;
          definitionIsHtml = !!definition;
          // A glossterm with no glossary entry and no inline definition
          // renders as plain text with a "not yet defined" tooltip. Say so at
          // build time, once per term per page, so the gap gets a term file.
          if (!definition) warnUndefined(config.file, term)
        }
        if (definition) {
          logTerms && logger.info(`${term}:: ${definition}`)
        } else if (tooltip) {
          definition = `${term} not yet defined`
        }
        const links = document.getAttribute('glossary-links', 'true') === 'true'
        var glossaryPage = document.getAttribute('glossary-page', '')
        if (glossaryPage.endsWith('.adoc')) {
          const page = config.contentCatalog.resolvePage(glossaryPage, config.file.src)
          if (page && config.config.attributes['site-url']) {
            glossaryPage = config.config.attributes['site-url'] + page.pub.url
          } else if (page) {
            glossaryPage = path.relative(path.dirname(config.file.pub.url), page.pub.url)
          }
        }
        const glossaryTermRole = document.getAttribute('glossary-term-role', 'glossary-term')
        const attrs = glossaryTermRole ? { role: glossaryTermRole } : {}
        var inline;
        const termExistsInContext = !!found;
        if ((termExistsInContext && links) || (links && customLink)) {
          inline = customLink
            ? self.createInline(parent, 'anchor', customText, { type: 'link', target: customLink, attributes: { ...attrs, window: '_blank', rel: 'noopener noreferrer' } })
            : self.createInline(parent, 'anchor', customText, { type: 'xref', target: `${glossaryPage}#${termId(pageTitle)}`, reftext: customText, attributes: attrs })
        } else {
          inline = self.createInline(parent, 'quoted', customText, { attributes: attrs })
        }
        if (tooltip) {
          const formattedDefinition = formatTooltipDefinition(definition, tooltip, definitionIsHtml)
          const a = inline.convert()
          const matches = a.match(TRX)
          if (matches) {
            return self.createInline(parent, 'quoted', `${matches[1]} ${tooltip}="${formattedDefinition}"${matches[2]}`)
          } else {
            return self.createInline(parent, 'quoted', `<span ${tooltip}="${formattedDefinition}">${a}</span>`)
          }
        }
        return inline
      })
    }
  }

  function doRegister (registry) {
    if (typeof registry.inlineMacro === 'function') {
      registry.inlineMacro(glossaryInlineMacro())
    } else {
      logger.warn('no \'inlineMacro\' method on alleged registry')
    }
  }

  if (typeof registry.register === 'function') {
    registry.register(function () {
      //Capture the global registry so processors can register more extensions.
      registry = this
      doRegister(registry)
    })
  } else {
    doRegister(registry)
  }
  return registry
}

module.exports.formatTooltipDefinition = formatTooltipDefinition
