'use strict'

/* Inline macro for referencing Redpanda configuration properties in prose.
 *
 * Example use in a page:
 *
 *   prop:cloud_storage_enabled[]
 *   prop:iceberg_enabled[link=true]
 *   prop:retention.ms[link=true,page=properties/topic-properties]
 *   prop:cloud_storage_enabled[link=true,page=cloud:reference:properties/cluster-properties]
 *   prop:write_caching_default[text=write caching]
 *
 * The property renders as a marked <code> element that the docs UI decorates
 * with a hover-documentation tooltip. Marking is opt-in: only properties
 * referenced through this macro get tooltips, so ambiguous words such as
 * `admin` or `rack` in unrelated contexts (Helm values, feature settings)
 * are never decorated by mistake.
 *
 * The macro's job is to check that a property is actually available to the
 * audience reading the page, and to link it only where a page documents it.
 *
 * WHICH PROPERTIES A COMPONENT MAY REFERENCE
 *
 * Property data exists for two doc sets today:
 *
 *   Self-managed (streaming) publishes its own redpanda-properties-<tag>.json
 *   per release, as a reference-module attachment. Every property in that
 *   release's file is available, and a page validates against the file for
 *   its OWN release series: a 25.3 page against 25.3 data, never against a
 *   neighbouring release, which would accept properties that release never
 *   had and flag removed ones as typos.
 *
 *   Cloud is managed streaming, so it has no property data of its own and
 *   always tracks the newest streaming file. A cluster property is available
 *   only when its cloud_supported field is not false; topic and broker
 *   properties are always available, because the Cloud control plane config
 *   that flag derives from describes cluster configuration only and has no
 *   opinion on the other scopes. A Cloud component is recognized by its
 *   env-cloud attribute.
 *
 * Any other component (connect, the agentic data plane, a preview site) has
 * no property data, and none is inferred for it: the macro warns once and
 * renders the property as plain inline code. Supporting a further doc set is
 * a deliberate addition here, not something guessed from a version number --
 * those components carry their own product versions, which say nothing about
 * which Redpanda properties exist.
 *
 * Unavailable and unknown names are reported according to property-validate.
 * Every warning names the dataset the page was checked against, so a typo is
 * distinguishable from an availability or release mismatch.
 *
 * LINKING
 *
 * With link=true the property also links to its reference page, but only when
 * a page in this component actually documents it. The page is discovered by
 * indexing which reference-module page documents each property, scanning
 * property headings in the partials each page includes and respecting include
 * tag filters such as tags=redpanda-cloud. Discovered links are therefore
 * component-relative and stay correct if properties are split across
 * different pages later: nothing is ever discovered across components, and no
 * page target is guessed from a property's scope, because a link the build
 * cannot verify would be a broken link.
 *
 * Use page= to set the target explicitly instead of discovering it -- an
 * override the build does not verify either way, so it may name any page that
 * documents the property, in this component or another: a bare name
 * (properties/topic-properties) stays module-relative within reference here,
 * while module:page or component:module:page points anywhere else.
 *
 * With helm-path=auto, pages rendered with the env-kubernetes attribute
 * display the property as its Helm values path (storage.tiered.config.*
 * for tiered storage properties, config.node.* for broker properties, and
 * config.cluster.* for other cluster properties), so single-sourced
 * content reads correctly for both Linux and Kubernetes audiences. This
 * replaces the config_ref macro's hardcoded storage.tiered.config prefix,
 * which mislabeled non-tiered properties.
 *
 * Document or site attributes:
 *
 *   property-validate     'warn' (default) to log problems, 'error' to fail
 *                         the build on an unknown name, 'off' to disable
 *                         validation and silence these warnings.
 *   property-ref-role     CSS class applied to the code element
 *                         (default: property-ref).
 *
 * PROPERTY VALUES: propval:
 *
 * The same registration also provides propval:<name>[<field>], which renders
 * one value from the property data as plain text, so prose such as "defaults
 * to 128 MiB" comes from the data instead of being typed by hand:
 *
 *   propval:log_segment_ms[default]              -> 2 weeks
 *   propval:log_segment_ms[default,format=raw]   -> 1209600000
 *   propval:log_segment_ms[min]                  -> 1 minute
 *   propval:cloud_storage_enabled[restart]       -> yes
 *
 * It uses exactly prop:'s dataset selection, validation modes, Cloud gating
 * and missing-data refusal (loadProperties, isAvailable, warnSeriesMissing),
 * and formats values with the reference generator's own helpers (see
 * extension-utils/property-values.js). Whenever no verified value exists, it
 * renders a visible placeholder such as <unknown default> and reports why,
 * because unlike a property name, a value has no safe fallback.
 *
 * Text values (description, examples, see-also) render inline only when they
 * are one paragraph. Anything longer takes the block form, on a line of its
 * own, which parses the AsciiDoc into the page:
 *
 *   propval::cleanup.policy[description]
 *
 * Example use in a playbook:
 *
 *   asciidoc:
 *     extensions:
 *     - '@redpanda-data/docs-extensions-and-macros/macros/prop'
 */

const { escapeHtml } = require('../extension-utils/html-utils')
const propertyValues = require('../extension-utils/property-values')
const valueDescriptions = require('../extension-utils/value-descriptions')
const datasets = require('../extension-utils/attachment-datasets')
const { deprecationAcknowledged } = require('../extension-utils/deprecation-ack')
const { noteIncludes } = require('../extension-utils/connect-links')
const { rpkvalInlineMacro, rpkvalBlockMacro } = require('./rpkval')
const { connectvalInlineMacro, connectvalBlockMacro } = require('./connectval')
const { rpkcmdInlineMacro } = require('./rpkcmd')
const { opflagInlineMacro, opflagvalInlineMacro } = require('./opflag')
const { connectInlineMacro } = require('./connect')
const { bloblInlineMacro } = require('./blobl')
const { bloblvalInlineMacro, bloblvalBlockMacro } = require('./bloblval')
const { metricInlineMacro } = require('./metric')
const { metricvalInlineMacro, metricvalBlockMacro } = require('./metricval')
const logger = require('@antora/logger')('prop-macro')

const {
  SURFACE_CLOUD,
  compareTags,
  isPrerelease,
  releaseSeries,
  isAttributeSet,
} = datasets

const $propertyRegistry = Symbol('$propertyRegistry')
// Release series a component version has no property data for, recorded at
// load time and reported by the macro on first actual use.
const $propertySeriesGap = Symbol('$propertySeriesGap')

const DEFAULT_ROLE = 'property-ref'
const PROPERTIES_JSON_RX = /^redpanda-properties-(v\d+\.\d+\.\d+(?:-[\w.]+)?)\.json$/

// The properties dataset as the shared loader sees it. The cache and gap
// Symbols are the ones prop: has always used, so the property-page-index
// extension sees the same cache layout, and every message is the wording
// prop: has always printed.
const PROPERTIES_KIND = {
  name: 'properties',
  module: 'reference',
  rx: PROPERTIES_JSON_RX,
  filePrefix: 'redpanda-properties-',
  label: 'property data',
  regenerate: "'npx doc-tools generate property-docs'",
  borrowWhen: ['env-cloud'],
  lenders: ['streaming', 'ROOT'],
  cacheSymbol: $propertyRegistry,
  gapSymbol: $propertySeriesGap,
  keyPrefix: '',
  invalidKey: 'noprops',
  // Must be a plain object of name -> entry. A string, number, or array parses
  // fine and would then make every prop: target look like a typo.
  validate: (data) => {
    const properties = data.properties
    return properties && typeof properties === 'object' && !Array.isArray(properties)
      ? true
      : "has no usable 'properties' object"
  },
  notObjectReason: "has no usable 'properties' object",
  decorate: (registry) => { registry.properties = registry.data.properties },
  logger,
  text: {
    log: 'prop macro',
    macro: 'prop:',
    attachment: 'property attachment',
    releaseNoun: 'properties',
    effect: (where) => `prop: targets${where} are therefore not validated and their tooltips carry no data`,
    generateSeries: (series) => `'npx doc-tools generate property-docs --tag v${series}.<patch>'`,
    noData: (component, version) =>
      `prop macro: no redpanda-properties-<tag>.json attachment found in any component's reference module for ${component || 'unknown component'}@${version || 'unversioned'}; ` +
      'prop: targets are not validated and their tooltips carry no data. Publish the property JSON as a reference-module attachment in this component or in streaming.',
  },
}

const $propertyPageIndex = Symbol('$propertyPageIndex')
// Two or more '=': a level-0 heading is the page title, which generates no
// anchor, so treating it as a property heading produced a link and a tooltip
// URL pointing at a fragment that does not exist on the page.
const HEADING_RX = /^={2,}\s+(\S+)\s*$/
const TAG_MARKER_RX = /^\/\/\s*(tag|end)::([\w-]+)\[\]\s*$/
const INCLUDE_RX = /^include::([^[]+)\[([^\]]*)\]/
// A reference page declaring the property collection it publishes.
const PROPERTY_SOURCE_RX = /^:page-property-source:[ \t]*(\S.*)$/m
// Claim strength: an explicit declaration beats a generated partial, which
// beats a bare heading that happens to match a property name.
const CLAIM_HEADING = 1
const CLAIM_PARTIAL = 2
const CLAIM_DECLARED = 3
// Delimited block fences: listing, literal, example, sidebar, quote, comment.
const DELIMITER_RX = /^(-{4,}|\.{4,}|={4,}|\*{4,}|_{4,}|\/{4,})$/

// What buildPageIndex indexes. prop: indexes property headings; metric:
// passes its own kind (extension-utils/metric-links.js) to index metric
// headings with the same scan.
//
//   symbol        Where the per-catalog index cache lives.
//   sourceRx      The page attribute that declares a page the reference.
//   pageIncludes  Also follow includes of whole pages, as a Cloud stub
//                 includes the page it single-sources.
//   conditionals  Skip headings inside ifdef/ifndef blocks that do not
//                 render for the indexed page.
const PROPERTY_PAGES = {
  symbol: $propertyPageIndex,
  log: 'prop macro',
  noun: 'property',
  plural: 'properties',
  sourceRx: PROPERTY_SOURCE_RX,
  logger,
}

/**
 * Extract property-style headings from AsciiDoc source together with the
 * include tags that enclose them.
 *
 * @param {string} source
 * @returns {{name: string, tags: string[]}[]}
 */
function extractHeadingsWithTags (source) {
  const headings = []
  const open = []
  const conditions = []
  for (const line of source.split('\n')) {
    if (trackConditional(line, conditions)) continue
    const marker = line.match(TAG_MARKER_RX)
    if (marker) {
      if (marker[1] === 'tag') open.push(marker[2])
      else {
        const at = open.lastIndexOf(marker[2])
        if (at !== -1) open.splice(at, 1)
      }
      continue
    }
    const heading = line.match(HEADING_RX)
    if (heading) {
      const entry = { name: heading[1], tags: [...open] }
      if (conditions.length) entry.conditions = [...conditions]
      headings.push(entry)
    }
  }
  return headings
}

// ifdef::env-cloud[], ifndef::a,b[], ifeval::[...] and endif::[] on a line of
// their own. The single-line form (ifdef::x[text]) opens nothing.
const CONDITIONAL_RX = /^(ifdef|ifndef|ifeval|endif)::([^[]*)\[(.*)\]\s*$/

/**
 * Keep a stack of the preprocessor conditionals open at a line. Returns true
 * when the line is a conditional directive.
 *
 * @param {string} line
 * @param {object[]} stack - Mutated: {negate, names, all}, or {unknown: true}
 *   for ifeval, which is never evaluated and counts as true.
 */
function trackConditional (line, stack) {
  const match = line.match(CONDITIONAL_RX)
  if (!match) return false
  const [, directive, target, content] = match
  if (directive === 'endif') stack.pop()
  else if (directive === 'ifeval') stack.push({ unknown: true })
  else if (!content.trim()) {
    const all = target.includes('+')
    stack.push({ negate: directive === 'ifndef', all, names: target.split(all ? '+' : ',').map((name) => name.trim()).filter(Boolean) })
  }
  return true
}

/**
 * Whether content inside these conditionals renders with these attributes.
 */
function conditionsHold (conditions, attributes) {
  return (conditions || []).every((condition) => {
    if (condition.unknown) return true
    const set = (name) => isAttributeSet(attributes[name])
    const defined = condition.all ? condition.names.every(set) : condition.names.some(set)
    return condition.negate ? !defined : defined
  })
}

// Attribute entries a page sets for itself (:env-serverless: true), over its
// component version's attributes.
function pageAttributes (source, componentAttributes) {
  const attributes = { ...componentAttributes }
  for (const match of source.matchAll(/^:(!?)([\w-]+)(!?):[ \t]*(.*)$/gm)) {
    if (match[1] || match[3]) delete attributes[match[2]]
    else attributes[match[2]] = match[4].trim()
  }
  return attributes
}

/**
 * Resolve an include target that names a page, such as
 * 'streaming:reference:public-metrics-reference.adoc' or
 * 'reference:page$public-metrics-reference.adoc', the way a Cloud stub
 * includes the page it single-sources.
 */
function parsePageTarget (target, pageSrc) {
  if (!/\.adoc$/.test(target) || /^[./]/.test(target)) return undefined
  const parts = target.replace(/^[^@:$]+@/, '').split(':')
  let relative = parts.pop()
  if (relative.includes('$')) {
    if (!relative.startsWith('page$')) return undefined
    relative = relative.slice('page$'.length)
  }
  if (parts.length > 2) return undefined
  const module = parts.pop() || pageSrc.module
  return { component: parts.pop() || pageSrc.component, module, relative }
}

/**
 * Evaluate an include tags= expression against the tags enclosing a heading.
 * Supports the forms used by the property pages: a semicolon-separated list
 * of tag names, each optionally negated with '!'.
 *
 * @param {string[]} headingTags
 * @param {string|undefined} expression
 * @returns {boolean} Whether the heading survives the include.
 */
function evaluateTagExpression (headingTags, expression) {
  if (!expression) return true
  // Asciidoctor accepts a quoted value, which is its documented way to write a
  // comma-separated list. Keeping the quotes made the first item look like a
  // positive tag named '"!deprecated', which matches nothing, so the page
  // indexed zero properties and every link on it silently disappeared.
  const unquoted = expression.trim().replace(/^(['"])([\s\S]*)\1$/, '$2')
  const items = unquoted.split(/[;,]/).map((item) => item.trim()).filter(Boolean)
  // '*' selects all tagged regions, '**' all content. Both mean "do not filter
  // on positive tags"; negations still apply.
  const wildcards = items.filter((item) => item === '*' || item === '**')
  if (wildcards.length) {
    const negated = items.filter((item) => item.startsWith('!')).map((item) => item.slice(1))
    return !negated.some((tag) => headingTags.includes(tag))
  }
  const positives = items.filter((item) => !item.startsWith('!'))
  const negatives = items.filter((item) => item.startsWith('!')).map((item) => item.slice(1))
  if (negatives.some((tag) => headingTags.includes(tag))) return false
  if (positives.length > 0) return positives.some((tag) => headingTags.includes(tag))
  return true
}

/**
 * Resolve an include target such as
 * 'streaming:reference:partial$properties/cluster-properties.adoc' into its
 * component, module, and relative path. Component and module default to the
 * including page's.
 */
function parsePartialTarget (target, pageSrc) {
  const at = target.indexOf('partial$')
  if (at === -1) return undefined
  const prefix = target.slice(0, at).replace(/:$/, '')
  const relative = target.slice(at + 'partial$'.length)
  const parts = prefix ? prefix.split(':') : []
  if (parts.length === 2) return { component: parts[0], module: parts[1], relative }
  if (parts.length === 1) return { component: pageSrc.component, module: parts[0], relative }
  return { component: pageSrc.component, module: pageSrc.module, relative }
}

/**
 * Build (and cache) the property -> page index for one component by scanning
 * the reference-module pages and the partials they include.
 *
 * @param {object} contentCatalog
 * @param {string} component
 * @param {object} properties - Known property names from the published JSON.
 * @returns {Map<string, string>} property name -> page path without .adoc
 */
function buildPageIndex (contentCatalog, component, properties, version, kind = PROPERTY_PAGES) {
  const cache = contentCatalog[kind.symbol] || (contentCatalog[kind.symbol] = {})
  const cacheKey = `${component}@${version || ''}`
  if (cache[cacheKey]) return cache[cacheKey]
  const index = new Map()
  const partialHeadings = new Map()
  // Antora replaces contents with converted HTML as it goes, but backs the
  // AsciiDoc up at src.contents first, so prefer that: it makes an index built
  // mid-conversion correct instead of merely reporting that it might be wrong.
  const sourceOf = (file) => ((file.src && file.src.contents) || file.contents || '').toString()
  const headingsFor = (file) => {
    if (!partialHeadings.has(file)) partialHeadings.set(file, extractHeadingsWithTags(sourceOf(file)))
    return partialHeadings.get(file)
  }
  // Restrict the index to the page's own component version, so a page on an
  // older docs branch never links into (or claims pages from) another version.
  const query = { component, module: 'reference', family: 'page' }
  if (version !== undefined && version !== '') query.version = version
  const pages = contentCatalog.findBy(query) || []
  // Antora replaces each page's contents with converted HTML as it goes, so
  // an index built lazily mid-conversion can miss includes on pages that
  // already converted. The property-page-index extension warms this cache
  // before conversion starts; warn when that safety net is absent.
  // Converted HTML starts with a tag. AsciiDoc that starts with '<<<' (a page
  // break) or '<<anchor>>' also starts with '<', and tripping on those told the
  // maintainer to register an extension that was often already running.
  const looksConverted = (candidate) => {
    if (candidate.src && candidate.src.contents) return false
    const head = candidate.contents.toString('utf8', 0, 200).trimStart()
    return head.startsWith('<') && !head.startsWith('<<') && /^<[a-zA-Z!/]/.test(head)
  }
  if (pages.some(looksConverted)) {
    kind.logger.warn(`${kind.log}: building the ${kind.noun} page index for ${component}@${version || 'any'} after conversion started; some pages are already HTML and their ${kind.plural} may not be indexed. Register '@redpanda-data/docs-extensions-and-macros/extensions/property-page-index' under antora.extensions to build the index up front.`)
  }
  // A page can declare that it is the reference for a named collection of
  // properties:
  //
  //   = Cluster Configuration Properties
  //   :page-property-source: cluster-properties
  //
  // Declared pages are authoritative and are visited first, so an ordinary page
  // that merely happens to carry a heading matching a property name -- 'admin',
  // 'rack' -- can never claim it from the reference page that documents it.
  // Sorting also removes the last of the catalog-order dependence: two pages
  // that both surface a property used to resolve by aggregation order, which is
  // stable for one checkout but not meaningful.
  const declarationOf = (page) => {
    const match = kind.sourceRx && sourceOf(page).match(kind.sourceRx)
    return match ? match[1].trim() : undefined
  }
  const ordered = pages
    .map((page) => ({ page, declared: declarationOf(page) }))
    .sort((a, b) =>
      Number(Boolean(b.declared)) - Number(Boolean(a.declared)) ||
      String(a.page.src.relative).localeCompare(String(b.page.src.relative)))
  // Which page claimed each property, so a conflict between two *declared*
  // sources can be reported rather than silently resolved.
  const claims = new Map()
  for (const { page, declared } of ordered) {
    const source = sourceOf(page)
    const pagePath = page.src.relative.replace(/\.adoc$/, '')
    const pageUrl = (page.pub && page.pub.url) || undefined
    // First claim wins. Declared pages come first, so a declaration always
    // beats inference; two declared pages claiming one property is an authoring
    // conflict worth reporting rather than resolving quietly.
    // Claims are ranked, not first-come. A declared page outranks everything; a
    // property heading pulled in from a generated partial outranks a bare
    // heading that merely happens to match a property name, which is how a page
    // titled '= admin' used to claim the admin broker property from the
    // reference page that documents it.
    const claim = (name, entry, strength) => {
      // Declaring a page raises its claims above every undeclared page, but
      // keeps the heading-versus-partial ordering within the page: a reference
      // page can both hand-write a section for a property and include the
      // generated partial that documents it.
      const rank = (declared ? CLAIM_DECLARED : 0) + strength
      const existing = claims.get(name)
      if (existing) {
        if (existing.rank > rank) return
        // A page claiming the same property twice is not a conflict between
        // sources, it is one page documenting it in two places.
        if (existing.page === pagePath) return
        if (existing.rank === rank) {
          // Same standing. Keep the first, and say so when both pages
          // explicitly declared themselves the source: that is an authoring
          // conflict, not something to resolve quietly.
          if (declared && existing.declared) {
            warnOnce(contentCatalog, `claim:${component}:${name}`,
              `prop macro: '${name}' is claimed by two declared property sources in ${component}: ${existing.page} (:page-property-source: ${existing.declared}) and ${pagePath} (:page-property-source: ${declared}). Links use ${existing.page}. Remove the declaration from whichever page is not the reference for it.`)
          }
          return
        }
      }
      claims.set(name, { page: pagePath, declared, rank })
      index.set(name, entry)
    }
    // Only a kind that asks for it reads preprocessor conditionals, with the
    // attributes of the page that renders the heading.
    const attributes = kind.conditionals
      ? pageAttributes(source, datasets.componentAttributes(contentCatalog, component, page.src.version))
      : undefined
    const conditions = []
    let inDelimitedBlock = false
    for (const line of source.split('\n')) {
      // Inside delimited blocks too: the preprocessor reads conditionals
      // before blocks are parsed, so one that wraps a single fence decides
      // where the block ends.
      if (attributes) {
        if (trackConditional(line, conditions)) continue
        if (!conditionsHold(conditions, attributes)) continue
      }
      // A property name inside a listing, literal, or comment block is sample
      // text, not documentation of that property. Indexing it handed the
      // property to a page that renders no anchor for it.
      if (DELIMITER_RX.test(line.trim())) {
        inDelimitedBlock = !inDelimitedBlock
        continue
      }
      if (inDelimitedBlock) continue
      const heading = line.match(HEADING_RX)
      if (heading && Object.prototype.hasOwnProperty.call(properties, heading[1])) {
        // First writer wins, as for partial-derived entries. Setting
        // unconditionally let any reference page whose title happens to be a
        // property name -- 'admin', 'rack' -- steal it from the reference page
        // that documents it, and a doctitle produces no anchor at all, so both
        // the link and the tooltip URL pointed at nothing.
        claim(heading[1], { page: pagePath, url: pageUrl }, CLAIM_HEADING)
        continue
      }
      const include = line.match(INCLUDE_RX)
      if (!include) continue
      let family = 'partial'
      let partialRef = parsePartialTarget(include[1].trim(), page.src)
      if (!partialRef && kind.pageIncludes) {
        family = 'page'
        partialRef = parsePageTarget(include[1].trim(), page.src)
      }
      if (!partialRef) continue
      // Match a quoted value first. An unquoted value ends at the next comma
      // because the attrlist is comma-separated -- but a quoted one may contain
      // commas, and that is AsciiDoc's documented way to write a comma-separated
      // tag list. Capturing up to the first comma regardless truncated
      // tags="!deprecated,!exclude-from-docs" to '"!deprecated', which matches
      // nothing, so the page indexed no properties and every link on it silently
      // disappeared. Asciidoctor honours the quoted form, so the index has to.
      const tagsMatch = include[2].match(/tags?=("[^"]*"|'[^']*'|[^,\]]*)/)
      const expression = tagsMatch && tagsMatch[1]
      const partials = contentCatalog.findBy({ component: partialRef.component, module: partialRef.module, family }) || []
      const matching = partials.filter((candidate) => candidate.src.relative === partialRef.relative)
      // Same-component includes resolve within the page's version; for
      // cross-component includes take whichever version the catalog has.
      // Resolve the partial the way Antora does. A same-component include is
      // pinned to the including page's version, so falling back to another
      // version's copy indexed foreign-release content against this page. A
      // version-less cross-component include resolves to that component's
      // latest version, not to whichever copy the catalog yielded first.
      let partial
      if (partialRef.component === page.src.component) {
        partial = matching.find((candidate) => candidate.src.version === page.src.version)
      } else {
        const lender = typeof contentCatalog.getComponent === 'function' &&
          contentCatalog.getComponent(partialRef.component)
        const latest = lender && lender.latest && lender.latest.version
        partial = matching.find((candidate) => candidate.src.version === latest) ||
          [...matching].sort((a, b) => String(b.src.version).localeCompare(String(a.src.version)))[0]
      }
      if (!partial) continue
      for (const entry of headingsFor(partial)) {
        if (!Object.prototype.hasOwnProperty.call(properties, entry.name)) continue
        if (!evaluateTagExpression(entry.tags, expression)) continue
        if (attributes && !conditionsHold(entry.conditions, attributes)) continue
        claim(entry.name, { page: pagePath, url: pageUrl }, CLAIM_PARTIAL)
      }
    }
  }
  cache[cacheKey] = index
  return index
}

/**
 * The anchor Asciidoctor generates for a property heading. With the docs'
 * idseparator '-', invalid id characters (dots) become hyphens while
 * underscores are valid and stay: '=== cloud_storage_enabled' gets the id
 * 'cloud_storage_enabled', '=== redpanda.storage.mode' gets
 * 'redpanda-storage-mode'.
 */
function propertyAnchor (name) {
  return name.replace(/\./g, '-')
}

// Helm values paths for setting properties on Kubernetes. Deterministic:
// tiered storage properties keep the chart's dedicated storage.tiered.config
// block (which also wires credentials), broker/node properties map to
// config.node, and every other cluster property maps to config.cluster --
// the path the docs recommend for all cluster properties.
function helmValuesPath (name, scope) {
  // Topic properties are not set in values.yaml at all -- they are set per topic
  // through the Kafka API, rpk, or a Topic resource -- so there is no Helm path
  // to show. Returning config.cluster.<name> for them produced a confident,
  // copy-pasteable key that does not exist, which is the exact failure the
  // config_ref macro's blanket prefixing had. Undefined means "no Helm path",
  // and the caller falls back to the plain property name.
  if (scope === 'topic') return undefined
  if (name.startsWith('cloud_storage_')) return `storage.tiered.config.${name}`
  if (scope === 'broker') return `config.node.${name}`
  return `config.cluster.${name}`
}

// Deduplicated per build on the content catalog (see warnOnce in
// extension-utils/attachment-datasets.js), through prop:'s own logger.
function warnOnce (contentCatalog, key, message) {
  return datasets.warnOnce(contentCatalog, key, message, logger)
}

/**
 * Load and cache the property data for one page's component and version, plus
 * which slice of it that component may reference. Returns undefined when the
 * component has no property data, which is the signal to render plain and warn.
 *
 * Two doc sets have property data:
 *
 *   A component that publishes its own redpanda-properties-<tag>.json (the
 *   self-managed docs) uses the file for its own release series, newest patch
 *   within it, and may reference every property in it. Matching by series
 *   rather than by newest tag matters because the main branch carries the
 *   previous series' file alongside its own, and a prerelease could land there
 *   too. A versioned page whose series has no file goes unvalidated with an
 *   explicit warning rather than borrowing a neighbouring release's data.
 *
 *   A Cloud component (env-cloud) is managed streaming: no data of its own, so
 *   it tracks the newest streaming (or ROOT) file, and may reference only the
 *   properties marked cloud_supported.
 *
 * Anything else gets nothing. Component versions elsewhere in the site carry
 * their own product versions, which say nothing about Redpanda releases, so no
 * dataset is inferred for them.
 */
function loadProperties (config) {
  const contentCatalog = config && config.contentCatalog
  if (!contentCatalog) return undefined
  const pageComponent = (config.file && config.file.src && config.file.src.component) || ''
  const pageVersion = (config.file && config.file.src && config.file.src.version) || ''
  return loadPropertiesFor(contentCatalog, pageComponent, pageVersion)
}

/**
 * Same as loadProperties, addressable by component and version so the
 * property-page-index extension can warm the caches before conversion.
 */
function loadPropertiesFor (contentCatalog, pageComponent, pageVersion) {
  return datasets.loadDatasetFor(contentCatalog, pageComponent, pageVersion, PROPERTIES_KIND)
}

/**
 * Whether a property is available to the audience this dataset was loaded for.
 *
 * On Cloud the answer comes from cloud_supported, but only where that field
 * means anything. It is derived from the Cloud control plane's install pack,
 * whose two sections describe CLUSTER configuration and contain no topic or
 * broker property at all -- so for those scopes a false value asserted
 * something its source cannot know. Cloud users set topic properties routinely
 * through the Kafka API and Console, a surface the control plane does not gate,
 * and Cloud publishes a topic properties reference of its own.
 *
 * So: gate only when the flag is explicitly false AND the property is cluster
 * scoped. Anything else counts as available, because nothing authoritative says
 * otherwise. The extractor no longer writes the field for other scopes, and
 * this also keeps already-published datasets correct, which assert false on
 * every topic and broker property.
 */
function isAvailable (registry, entry) {
  if (registry.surface !== SURFACE_CLOUD) return true
  if (entry.config_scope !== 'cluster') return true
  return entry.cloud_supported !== false
}

function warnSeriesMissing (contentCatalog, pageComponent, pageVersion) {
  const gaps = contentCatalog[$propertySeriesGap]
  if (!(gaps && gaps[`${pageComponent}@${pageVersion}`])) return false
  return datasets.warnDatasetMissing(contentCatalog, pageComponent, pageVersion, PROPERTIES_KIND)
}

function warnNoPropertyData (contentCatalog, component, version) {
  warnOnce(contentCatalog, `nodata:${component}@${version}`, PROPERTIES_KIND.text.noData(component, version))
}

/**
 * Report an unknown property name according to the property-validate mode.
 */
function reportUnknownProperty ({ name, mode, registry, filePath }) {
  if (mode === 'off') return
  // The same suggestions rpkcmd:, connect: and blobl: give: prefix matches,
  // then names within a small edit distance, so a dropped letter is caught too.
  const candidates = datasets.suggest(name.trim(), Object.keys(registry.properties))
  const hint = candidates.length ? ` Did you mean: ${candidates.join(', ')}?` : ''
  const where = filePath ? ` in ${filePath}` : ''
  const message = `prop:${name}[]${where}: '${name}' is not in the property data this page validates against (${describeDataset(registry)}). ` +
    `Either the name is misspelled or the property does not exist in that release.${hint}`
  if (mode === 'error') throw new Error(message)
  logger.warn(message)
}

/**
 * Which properties JSON a page was checked against. Named in every warning
 * so a reader can tell a typo apart from a release or component mismatch --
 * the same name can be valid in one series and absent from another.
 */
function describeDataset (registry) {
  return datasets.describeDataset({ kind: PROPERTIES_KIND, ...registry })
}

/**
 * Report a property that exists in Redpanda but is not available to this
 * component's audience. On Cloud that means cloud_supported is false: a real
 * property a Cloud reader cannot set, so it renders as plain code rather than
 * as a tooltip implying otherwise.
 */
function reportUnavailableProperty ({ name, component, registry, mode, filePath }) {
  if (mode === 'off') return
  const where = filePath ? ` in ${filePath}` : ''
  const which = component || 'this'
  logger.warn(
    `prop:${name}[]${where}: '${name}' is not available in the ${which} component, so it renders as plain code -- no link, and no tooltip. ` +
    `${describeDataset(registry)} marks it cloud_supported: false, meaning Redpanda has the property but this audience cannot set it. ` +
    'If that is wrong, fix cloud_supported in the property extractor; if it is right, reword the sentence and drop the macro.'
  )
}

/**
 * Report a mention of a deprecated property. Like a deprecated rpk command or
 * Connect component, it renders as written and never fails the build, but it
 * always warns: the property data names no replacement, so the writer decides
 * whether the sentence still belongs on the page.
 */
function reportDeprecatedProperty ({ name, registry, mode, filePath, linkRequested, linked }) {
  if (mode === 'off') return
  const where = filePath ? ` in ${filePath}` : ''
  const call = linkRequested ? `prop:${name}[link=true]` : `prop:${name}[]`
  logger.warn(
    `${call}${where}: '${name}' is deprecated in ${describeDataset(registry)}. It renders as written` +
    (linkRequested && !linked ? ', without a link, because the reference pages leave deprecated properties out' : '') +
    '. Remove the mention or say that the property is deprecated, and name the property that replaces it if there is one.'
  )
}

/**
 * Report an available property that no page in this component documents. The
 * tooltip still works, so this only matters when a link was explicitly asked
 * for -- there is nothing to link to.
 */
function reportUnpublishedProperty ({ name, registry, mode, filePath }) {
  if (mode === 'off') return
  const where = filePath ? ` in ${filePath}` : ''
  logger.warn(
    `prop:${name}[link=true]${where}: '${name}' is in ${describeDataset(registry)} but no reference page in this component renders a heading for it, so it keeps its tooltip and renders without a link. ` +
    'Every property reference page filters out the deprecated and exclude-from-docs include tags, and some include only selected category tags -- check which tags enclose this property in the generated partial. ' +
    'If it is meant to stay unpublished, drop link=true.'
  )
}

/**
 * Resolve a page= value into the resource ID prefix an xref needs, before the
 * trailing .adoc. A bare name (no colon) is module-relative within reference
 * in the page's own component, matching every page= value published today.
 * Qualifying it with a module (module:page) or a component and module
 * (component:module:page) points the link anywhere else the property is
 * documented: page= is never build-verified (buildPageIndex only runs when
 * page= is absent), so restricting its shape bought no safety, only
 * inflexibility.
 *
 * @param {string} page
 * @returns {string}
 */
function resolvePageTarget (page) {
  return page.includes(':') ? page : `reference:${page}`
}

// The enterprise: macro's hidden text marker (macros/enterprise.js), repeated
// here rather than imported because enterprise.js already requires this file.
// The Markdown export reads the marker class to write "(enterprise)".
const ENTERPRISE_PROPERTY_CLASS = 'is-enterprise-property'
const ENTERPRISE_TEXT_MARKER = '<span class="enterprise-feature-marker visually-hidden"> (Enterprise)</span>'

/**
 * Build the AsciiDoc content emitted for one macro instance. Exported for
 * unit testing.
 *
 * @param {object} opts
 * @param {string} opts.name - Property name.
 * @param {string} [opts.text] - Display text override.
 * @param {boolean} [opts.link] - Whether to link to the reference page. Ignored
 *   without a page: the macro never guesses a target.
 * @param {string} [opts.page] - Reference page. A bare name (no colon) is
 *   module-relative within reference in the current component; qualify it
 *   with a module (module:page) or a component and module
 *   (component:module:page) to point elsewhere. No .adoc.
 * @param {string} [opts.scope] - config_scope, used only for the Helm path.
 * @param {string} opts.role - CSS class for the code element.
 * @param {boolean} [opts.plain] - Render unmarked code (no tooltip, no link)
 *   because the build could not verify the property for this component.
 * @param {boolean} [opts.enterprise] - The property needs an Enterprise license.
 *   Adds the is-enterprise-property class and, after the code element, the
 *   same visually hidden " (Enterprise)" text the enterprise: macro emits, so
 *   the meaning is in the HTML text and not only in the docs UI's lock icon.
 * @returns {string}
 */
function buildPropContent ({ name, text, link, page, scope, role, helmPath = false, docUrl, plain = false, enterprise = false }) {
  const display = text || (helmPath && helmValuesPath(name, scope)) || name
  if (plain) return `<code>${display}</code>`
  const inner = link && page
    ? `xref:${resolvePageTarget(page)}.adoc#${propertyAnchor(name)}[${display}]`
    : display
  // Escape every interpolated attribute value. role comes from a site
  // attribute, docUrl from a page's published URL, and name from a dataset
  // key: an unescaped quote in any of them ends the attribute early and the
  // remainder becomes stray attributes on every marked property in the build.
  const docAttr = docUrl ? ` data-doc-url="${escapeHtml(docUrl)}"` : ''
  const classes = enterprise ? `${role} ${ENTERPRISE_PROPERTY_CLASS}` : role
  const marker = enterprise ? ENTERPRISE_TEXT_MARKER : ''
  // The marker follows the <code>, never sits inside it: the code text must
  // stay the exact property name a reader copies into a config file.
  return `<code class="${escapeHtml(classes)}" data-property-name="${escapeHtml(name)}"${docAttr}>${inner}</code>${marker}`
}

function propInlineMacro (config) {
  return function () {
    const self = this
    self.named('prop')
    self.process(function (parent, target, attributes) {
      const document = parent.getDocument()
      const name = target.trim()
      const mode = document.getAttribute('property-validate', 'warn')
      const filePath = config && config.file && config.file.src && config.file.src.path
      const component = (config && config.file && config.file.src && config.file.src.component) || ''
      const version = (config && config.file && config.file.src && config.file.src.version) || ''
      const linkRequested = attributes.link === 'true' || attributes.link === true

      // Anything that leaves the property unverified renders as plain inline
      // code: no marker, so the docs UI adds no tooltip. A tooltip the build
      // could not check is worse than none, and a marker with nothing behind it
      // would leave the UI guessing at a documentation link.
      // No Helm path here, deliberately: helmValuesPath needs the property's
      // config_scope to choose between config.node.* and config.cluster.*, and
      // on this path there is no verified entry to take it from. Emitting one
      // anyway printed a confident, copy-pasteable values.yaml path -- and the
      // wrong one for every broker property -- for a property the build could
      // not verify. Show the name instead.
      //
      // No macro substitution either: the content is a hand-built tag pair, so
      // a text= value containing xref:/image:/pass:[] would otherwise be
      // expanded inside it and could close or nest past the </code>.
      const plain = () => self.createInline(parent, 'quoted', buildPropContent({
        name,
        text: attributes.text,
        role: document.getAttribute('property-ref-role', DEFAULT_ROLE),
        plain: true,
      }))

      const registry = config && config.contentCatalog ? loadProperties(config) : undefined
      if (!registry) {
        // No dataset covers this component. Say so once and render plain.
        if (mode !== 'off' && config && config.contentCatalog) {
          if (!warnSeriesMissing(config.contentCatalog, component, version)) {
            warnNoPropertyData(config.contentCatalog, component, version)
          }
        }
        return plain()
      }

      // Own properties only: a bare index lookup makes toString, constructor
      // and valueOf validate as real properties and render marked.
      const entry = Object.prototype.hasOwnProperty.call(registry.properties, name)
        ? registry.properties[name]
        : undefined
      if (!entry) {
        reportUnknownProperty({ name, mode, registry, filePath })
        return plain()
      }
      if (!isAvailable(registry, entry)) {
        reportUnavailableProperty({ name, component, registry, mode, filePath })
        return plain()
      }
      // A deprecated property still renders as written, like a deprecated rpk
      // command or Connect component, but every mention warns: with or without
      // link=true, a page that recommends it is out of date.
      const deprecated = entry.is_deprecated === true
      const acknowledged = deprecated && deprecationAcknowledged(attributes)

      // Discover the page in THIS component that documents the property. A page
      // is never borrowed from another component, and never guessed from the
      // property's scope, because a link the build cannot verify is a broken
      // link. page= overrides discovery for the rare case a writer knows better.
      let discoveredPage = attributes.page
      let discoveredUrl
      if (!discoveredPage) {
        const index = buildPageIndex(config.contentCatalog, component, registry.properties, version)
        const found = index.get(name)
        if (found) {
          discoveredPage = found.page
          discoveredUrl = found.url
        } else if (linkRequested && (!deprecated || acknowledged)) {
          // A deprecated property is never on a reference page; its own
          // warning below already says so, so it does not warn twice.
          reportUnpublishedProperty({ name, registry, mode, filePath })
        }
      }
      if (deprecated && !acknowledged) reportDeprecatedProperty({ name, registry, mode, filePath, linkRequested, linked: Boolean(discoveredPage) })

      const content = buildPropContent({
        name,
        text: attributes.text,
        link: linkRequested && Boolean(discoveredPage),
        page: discoveredPage,
        scope: entry.config_scope,
        role: document.getAttribute('property-ref-role', DEFAULT_ROLE),
        helmPath: helmPathRequested(attributes, document),
        docUrl: discoveredUrl ? `${discoveredUrl}#${propertyAnchor(name)}` : undefined,
        // Cloud has no Enterprise Edition license, so a Cloud page never marks
        // one, exactly as the enterprise: macro renders plain text there.
        enterprise: entry.is_enterprise === true && !isAttributeSet(document.getAttribute('env-cloud')),
      })
      // Only request macro substitution when an xref actually needs resolving.
      // Applying it unconditionally let a text= value containing another macro
      // expand inside the hand-built <code> element, producing mis-nested or
      // unclosed markup.
      const options = linkRequested && discoveredPage ? { attributes: { subs: 'macros' } } : {}
      return self.createInline(parent, 'quoted', content, options)
    })
  }
}

const VALUE_ROLE = 'property-value'
const UNKNOWN_VALUE_ROLE = 'property-value-unknown'

/**
 * Build the HTML emitted for one propval: instance. Exported for unit testing.
 *
 * @param {object} opts
 * @param {string} opts.name - Property name.
 * @param {string} opts.field - Canonical (or as-written, for a placeholder) field.
 * @param {string} [opts.text] - The value, as plain text.
 * @param {string} [opts.html] - Pre-escaped markup, used instead of text.
 * @param {boolean} [opts.unknown] - Render the placeholder instead.
 * @returns {string}
 */
function buildPropvalContent ({ name, field, text, html, unknown = false }) {
  const attrs = `data-property="${escapeHtml(name)}" data-field="${escapeHtml(field)}"`
  if (unknown) {
    return `<span class="${VALUE_ROLE} ${UNKNOWN_VALUE_ROLE}" ${attrs}>${escapeHtml(`<unknown ${field}>`)}</span>`
  }
  return `<span class="${VALUE_ROLE}" ${attrs}>${html !== undefined ? html : escapeHtml(text)}</span>`
}

function suggestionHint (name, registry) {
  const candidates = datasets.suggest(String(name).trim(), Object.keys(registry.properties))
  return candidates.length ? ` Did you mean: ${candidates.join(', ')}?` : ''
}

/**
 * Resolve one propval: call to its value, or to the reason there is none.
 * Shares every decision with prop: -- the dataset (loadProperties), the
 * availability gate (isAvailable) -- so a value is shown exactly where prop:
 * would mark the name, and nowhere else. Exported for unit testing and for
 * the migrate-property-values report.
 *
 * @param {string} [opts.filePath] - Named in the message, when known.
 * @param {boolean} [opts.block] - The call is the block form, propval::.
 * @returns {{ok: true, text: string, html?: string, rich?: object, registry: object, field: string} |
 *           {ok: false, kind: string, message: string, registry?: object, field: string}}
 */
function resolvePropertyValue ({ registry, name, field: requested, format, component, filePath, block = false }) {
  const field = propertyValues.normalizeField(requested)
  const call = `propval${block ? '::' : ':'}${name}[${requested}]${filePath ? ` in ${filePath}` : ''}`
  if (!field) {
    return { ok: false, kind: 'unsupported-field', field: requested, message: propertyValues.FIELD_SET.unsupportedMessage(call, requested) }
  }
  if (!registry) {
    return { ok: false, kind: 'no-data', field, message: `${call}: this page has no property data to read '${field}' from (see the prop macro warning for this component version), so it renders <unknown ${field}> rather than a value from another release.` }
  }
  const entry = Object.prototype.hasOwnProperty.call(registry.properties, name) ? registry.properties[name] : undefined
  if (!entry || typeof entry !== 'object') {
    return { ok: false, kind: 'unknown-property', field, registry, message: `${call}: '${name}' is not in the property data this page validates against (${describeDataset(registry)}). Either the name is misspelled or the property does not exist in that release.${suggestionHint(name, registry)}` }
  }
  if (!isAvailable(registry, entry)) {
    return { ok: false, kind: 'unavailable', field, registry, message: `${call}: '${name}' is not available in the ${component || 'this'} component: ${describeDataset(registry)} marks it cloud_supported: false, so no value is shown to readers who cannot set it.` }
  }
  if (registry.surface === SURFACE_CLOUD && propertyValues.FIELDS[field].cloudHidden) {
    return { ok: false, kind: 'cloud-hidden', field, registry, message: `${call}: the property reference does not state '${field}' for Cloud (Cloud configures it, and the reference renders it only outside env-cloud), so this Cloud page renders <unknown ${field}>. Put the sentence in an ifndef::env-cloud[] block, or use a field the Cloud reference shows, such as cloud-access.` }
  }
  const value = propertyValues.fieldValue(entry, field, { format, cloud: registry.surface === SURFACE_CLOUD })
  if (!value.ok && value.reason === 'imprecise') {
    return { ok: false, kind: 'imprecise', field, registry, message: `${call}: the ${field} of '${name}' in ${describeDataset(registry)} is an integer larger than JavaScript represents exactly, so the build cannot render it without changing digits and renders <unknown ${field}>. State the value in prose by hand.` }
  }
  if (!value.ok) {
    return { ok: false, kind: 'missing-field', field, registry, message: `${call}: '${name}' has no ${field} in ${describeDataset(registry)}, so it renders <unknown ${field}>.` }
  }
  return { ok: true, field, registry, text: value.text, html: value.html, rich: value.rich, call }
}

// Kinds that fail the build in error mode, like an unknown prop: name. So do
// cloud-hidden and unavailable: they appear only in the Cloud build of
// single-sourced prose, where a warning alone would let the placeholder ship.
// Everything else is reported and rendered as the placeholder.
const PROPVAL_THROW_KINDS = ['unknown-property', 'missing-field', 'unsupported-field', 'cloud-hidden', 'unavailable', 'needs-block', 'block-form-inline']

/**
 * Resolve one propval: or propval:: call on a page: its dataset, format and
 * value, which the inline and block forms share.
 */
function propvalCall (config, parent, target, attributes, { block = false } = {}) {
  const document = parent.getDocument()
  const name = String(target).trim()
  const mode = document.getAttribute('property-validate', 'warn')
  const filePath = config && config.file && config.file.src && config.file.src.path
  const component = (config && config.file && config.file.src && config.file.src.component) || ''
  const version = (config && config.file && config.file.src && config.file.src.version) || ''
  const requested = String(attributes.field || 'default').trim()
  let format = String(attributes.format || propertyValues.FORMAT_HUMAN).trim().toLowerCase()
  const where = filePath ? ` in ${filePath}` : ''
  if (format !== propertyValues.FORMAT_HUMAN && format !== propertyValues.FORMAT_RAW) {
    logger.warn(`propval:${name}[${requested}]${where}: format=${format} is not supported; use format=raw for the exact value. Rendering the human-readable value.`)
    format = propertyValues.FORMAT_HUMAN
  }
  // propval::x[] inside a sentence reaches the inline macro with the second
  // colon at the start of the target.
  if (!block && name.startsWith(':')) {
    const field = propertyValues.normalizeField(requested) || requested
    return { mode, name: name.slice(1), result: { ok: false, kind: 'block-form-inline', field, message: `propval:${name}[${requested}]${where}: propval:: is the block form, which renders only on a line of its own. In a sentence, write propval:${name.slice(1)}[${requested}].` } }
  }

  const contentCatalog = config && config.contentCatalog
  const registry = contentCatalog ? loadProperties(config) : undefined
  if (!registry && contentCatalog && mode !== 'off') {
    // The same once-per-component-version diagnostic prop: emits.
    if (!warnSeriesMissing(contentCatalog, component, version)) warnNoPropertyData(contentCatalog, component, version)
  }
  const result = resolvePropertyValue({ registry, name, field: requested, format, component, filePath, block })
  // A value read from a deprecated property still renders, as connectval:
  // does for a deprecated component or field, but warns unless the call asks
  // whether it is deprecated.
  if (result.ok && mode !== 'off' && result.field !== 'deprecated' && !deprecationAcknowledged(attributes)) {
    const entry = registry.properties[name]
    if (entry && entry.is_deprecated === true) {
      logger.warn(`${result.call}: '${name}' is deprecated in ${describeDataset(registry)}. The value renders, but a page that states it is out of date. Remove the sentence or say that the property is deprecated, and name the property that replaces it if there is one.`)
    }
  }
  return { mode, name, result }
}

// A placeholder is reported even in off mode: off means "do not check
// names", but a value cannot fall back to anything, and a silent
// <unknown default> would reach readers unnoticed.
function reportPropval (mode, result) {
  if (mode === 'error' && PROPVAL_THROW_KINDS.includes(result.kind)) throw new Error(result.message)
  logger.warn(result.message)
}

function propvalInlineMacro (config) {
  return function () {
    const self = this
    self.named('propval')
    self.positionalAttributes(['field'])
    self.process(function (parent, target, attributes) {
      const { mode, name, result } = propvalCall(config, parent, target, attributes)
      if (result.ok && result.rich) {
        // A text value renders inline only when it is one paragraph.
        const html = valueDescriptions.richInlineHtml(parent, result.rich)
        if (html !== undefined) return self.createInline(parent, 'quoted', buildPropvalContent({ name, field: result.field, html }))
        reportPropval(mode, { kind: 'needs-block', message: `${result.call}: the ${result.field} value of '${name}' is more than one paragraph, which has no inline form, so it renders <unknown ${result.field}>. Use the block form on a line of its own: propval::${name}[${result.field}].` })
        return self.createInline(parent, 'quoted', buildPropvalContent({ name, field: result.field, unknown: true }))
      }
      if (result.ok) {
        return self.createInline(parent, 'quoted', buildPropvalContent({ name, field: result.field, text: result.text, html: result.html }))
      }
      reportPropval(mode, result)
      return self.createInline(parent, 'quoted', buildPropvalContent({ name, field: result.field, unknown: true }))
    })
  }
}

/**
 * propval::<name>[<field>], the block form, for a value longer than one
 * paragraph such as a description. A text value is parsed into the page as
 * AsciiDoc; any other value renders as a paragraph of its own.
 */
function propvalBlockMacro (config) {
  return function () {
    const self = this
    self.named('propval')
    self.positionalAttributes(['field'])
    self.process(function (parent, target, attributes) {
      const { mode, name, result } = propvalCall(config, parent, target, attributes, { block: true })
      if (result.ok && result.rich) return valueDescriptions.richBlock(self, parent, result.rich, `${VALUE_ROLE} ${VALUE_ROLE}-${result.field}`)
      if (result.ok) return valueDescriptions.htmlParagraph(self, parent, buildPropvalContent({ name, field: result.field, text: result.text, html: result.html }))
      reportPropval(mode, result)
      return valueDescriptions.htmlParagraph(self, parent, buildPropvalContent({ name, field: result.field, unknown: true }))
    })
  }
}

/**
 * helm-path=auto displays the property as its Helm values path on pages
 * rendered with env-kubernetes, so single-sourced content reads correctly for
 * both Linux and Kubernetes audiences (the successor to the config_ref macro's
 * hardcoded storage.tiered.config prefixing).
 */
function helmPathRequested (attributes, document) {
  // isAttributeSet, not a bare !== undefined: Antora yields the string 'false'
  // for `env-kubernetes: false` in antora.yml, and a bare presence check read
  // that as "Kubernetes page", so a Linux page in a component that explicitly
  // turned the attribute off still told readers to set a values.yaml key.
  return attributes['helm-path'] === 'auto' && isAttributeSet(document.getAttribute('env-kubernetes'))
}

function register (registry, config = {}) {
  // Antora registers extensions for each page before converting it: keep
  // the connect pages a Cloud stub includes before its source becomes HTML,
  // so connect: and blobl: can find the stub from a page converted later.
  noteIncludes(config && config.file)
  if (typeof registry.register === 'function') {
    registry.register(function () {
      this.inlineMacro(propInlineMacro(config))
      this.inlineMacro(propvalInlineMacro(config))
      this.inlineMacro(rpkvalInlineMacro(config))
      this.inlineMacro(connectvalInlineMacro(config))
      this.inlineMacro(rpkcmdInlineMacro(config))
      this.inlineMacro(connectInlineMacro(config))
      this.inlineMacro(bloblInlineMacro(config))
      this.inlineMacro(bloblvalInlineMacro(config))
      this.inlineMacro(opflagInlineMacro(config))
      this.inlineMacro(opflagvalInlineMacro(config))
      this.inlineMacro(metricInlineMacro(config))
      this.inlineMacro(metricvalInlineMacro(config))
      this.blockMacro(propvalBlockMacro(config))
      this.blockMacro(rpkvalBlockMacro(config))
      this.blockMacro(connectvalBlockMacro(config))
      this.blockMacro(bloblvalBlockMacro(config))
      this.blockMacro(metricvalBlockMacro(config))
    })
  } else if (typeof registry.inlineMacro === 'function') {
    registry.inlineMacro(propInlineMacro(config))
    registry.inlineMacro(propvalInlineMacro(config))
    registry.inlineMacro(rpkvalInlineMacro(config))
    registry.inlineMacro(connectvalInlineMacro(config))
    registry.inlineMacro(rpkcmdInlineMacro(config))
    registry.inlineMacro(connectInlineMacro(config))
    registry.inlineMacro(bloblInlineMacro(config))
    registry.inlineMacro(bloblvalInlineMacro(config))
    registry.inlineMacro(opflagInlineMacro(config))
    registry.inlineMacro(opflagvalInlineMacro(config))
    registry.inlineMacro(metricInlineMacro(config))
    registry.inlineMacro(metricvalInlineMacro(config))
    if (typeof registry.blockMacro === 'function') {
      registry.blockMacro(propvalBlockMacro(config))
      registry.blockMacro(rpkvalBlockMacro(config))
      registry.blockMacro(connectvalBlockMacro(config))
      registry.blockMacro(bloblvalBlockMacro(config))
      registry.blockMacro(metricvalBlockMacro(config))
    }
  } else {
    logger.warn("no 'inlineMacro' method on alleged registry")
  }
  return registry
}

module.exports.register = register
module.exports.buildPropContent = buildPropContent
module.exports.resolvePageTarget = resolvePageTarget
module.exports.propertyAnchor = propertyAnchor
module.exports.helmValuesPath = helmValuesPath
module.exports.loadPropertiesFor = loadPropertiesFor
module.exports.compareTags = compareTags
module.exports.isAttributeSet = isAttributeSet
module.exports.isPrerelease = isPrerelease
module.exports.releaseSeries = releaseSeries
module.exports.extractHeadingsWithTags = extractHeadingsWithTags
module.exports.evaluateTagExpression = evaluateTagExpression
module.exports.buildPageIndex = buildPageIndex
module.exports.isAvailable = isAvailable
module.exports.describeDataset = describeDataset
module.exports.buildPropvalContent = buildPropvalContent
module.exports.resolvePropertyValue = resolvePropertyValue
module.exports.PROPERTIES_KIND = PROPERTIES_KIND
module.exports.PROPERTIES_JSON_RX = PROPERTIES_JSON_RX
