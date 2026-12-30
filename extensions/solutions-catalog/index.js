'use strict'

/**
 * solutions-catalog: validates the `solutions` component, derives every
 * `page-solution-*` attribute, computes the docs <-> solutions content graph,
 * and publishes the catalog.
 *
 * Register directly before validate-attributes and after unpublish-pages and
 * add-git-dates:
 *
 *   antora:
 *     extensions:
 *       - require: '@redpanda-data/docs-extensions-and-macros/extensions/solutions-catalog/index'
 *         max_related: 3
 *         min_score: 0.6
 *         network_checks: auto
 *
 * Hooks
 *   contentClassified    structural fatals (landing page, overview per module,
 *                        reserved/duplicate module names, relationships.yml parses
 *                        and matches docs-data/solutions-relationships.schema.json)
 *   documentsConverted   collect records, normalize categories, validate (every
 *                        error collected, one throw), apply status (drafts are
 *                        unpublished unless include_drafts), compute
 *                        page-related-solutions for eligible doc pages, write
 *                        page-solution, page-solution-nav, prev/next, step
 *                        index/count, scalar mirrors, and the component attribute
 *                        `solutions-catalog` (set here, not at beforePublish,
 *                        because pages are composed before beforePublish fires)
 *   beforePublish        assets/data/solutions.json, assets/data/solutions-graph.json,
 *                        solutions/<slug>/agent-companion.md per built solution,
 *                        with its agent-companion-part-<n>.md files
 *                        (agent_companion), optional GitHub release check (network_checks)
 *
 * When the build has no `solutions` component every hook but beforeProcess is a
 * no-op, so the extension can ship to docs-site before the content source
 * exists. beforeProcess turns on asciidoc.sourcemap for the whole site, because
 * the component is not known yet at that point (see the comment there).
 */

const { raiseListenerLimit } = require('../util/raise-listener-limit')
const { createCategoryMap, normalizeCategories, parseCategoryList } = require('../../extension-utils/categories')
const { getDeploymentType } = require('../../extension-utils/deployment-type')
const { getTaxonomy, authoredCategories } = require('../../extension-utils/taxonomy')
const concepts = require('./concepts')
const collect = require('./collect')
const validate = require('./validate')
const relationships = require('./relationships')
const outputs = require('./outputs')
const companion = require('./agent-companion')
const recsIndex = require('./recs-index')

const ATTRIBUTE_NAME = 'solutions-catalog'
const ASSET_DIR = 'assets/data'
const CATALOG_FILENAME = 'solutions.json'
const GRAPH_FILENAME = 'solutions-graph.json'

// Components whose pages never receive recommendations. `labs` is retiring and
// its pages are themselves the kind of content solutions replace.
const EXCLUDED_DOC_COMPONENTS = ['solutions', 'home', 'shared', 'search', 'data-platform', 'self-managed', 'labs']
// Landing/umbrella/index layouts and roles: no article body to hang
// recommendations on, and section indexes match broad categories by accident.
const UMBRELLA_LAYOUTS = [
  'home', 'component-home-v3', 'data-platform', 'labs-home', 'labs-search', 'search', '404',
  'index', 'index-list', 'solutions-home', 'solution', 'solution-step', 'solution-production',
]

const DEFAULTS = Object.freeze({
  maxRelated: 3,
  // A category-only edge needs two shared subcategories (0.3 + 0.3): one broad
  // subcategory such as Clients is too weak in practice, and parent bonuses are
  // capped at 0.1 so they never carry an edge over the line on their own.
  minScore: 0.6,
  networkChecks: 'auto',
  includeDrafts: false,
  // TEMPORARY, preview only: with include_drafts on, mark each draft as
  // downloadable from its draft release, so a preview can test the signed-in
  // download flow before anything is published. Remove at go-live.
  draftDownloads: false,
  agentCompanion: true,
  // The solutions repository is private: readers read the code on the pages
  // and signed-in readers download it through the gated endpoint, so its
  // owner/name is not published unless a playbook says the repository is public.
  publicRepo: false,
  // Findings about Product Docs pages (a related doc that no longer resolves, a
  // fragment that matches no id there) and about the category list warn by
  // default, because those pages and that list change in other repositories and the site build would fail on someone
  // else's merge. The solutions repository's CI sets strict to make them fatal.
  strict: false,
})

/**
 * Normalize the playbook config. Antora camelCases keys (`max_related` arrives as
 * `maxRelated`), but both spellings are accepted so a hand-built config in tests
 * or a direct require works too.
 */
function resolveConfig (config = {}, env = process.env) {
  const pick = (camel, snake) => (config[camel] !== undefined ? config[camel] : config[snake])
  const maxRelated = Number(pick('maxRelated', 'max_related'))
  const minScore = Number(pick('minScore', 'min_score'))
  const networkChecks = pick('networkChecks', 'network_checks')
  const includeDraftsRaw = pick('includeDrafts', 'include_drafts')
  const draftDownloadsRaw = pick('draftDownloads', 'draft_downloads')
  const agentCompanionRaw = pick('agentCompanion', 'agent_companion')
  const publicRepoRaw = pick('publicRepo', 'public_repo')
  const strictRaw = pick('strict', 'strict')
  const envDrafts = env.SOLUTIONS_INCLUDE_DRAFTS
  const includeDrafts = includeDraftsRaw !== undefined
    ? isTrue(includeDraftsRaw)
    : envDrafts !== undefined ? isTrue(envDrafts) : DEFAULTS.includeDrafts
  const envDraftDownloads = env.SOLUTIONS_DRAFT_DOWNLOADS
  const draftDownloads = includeDrafts && (draftDownloadsRaw !== undefined
    ? isTrue(draftDownloadsRaw)
    : envDraftDownloads !== undefined ? isTrue(envDraftDownloads) : DEFAULTS.draftDownloads)
  return {
    maxRelated: Number.isInteger(maxRelated) && maxRelated >= 0 ? maxRelated : DEFAULTS.maxRelated,
    minScore: Number.isFinite(minScore) ? minScore : DEFAULTS.minScore,
    networkChecks: networkChecks === undefined ? DEFAULTS.networkChecks : normalizeTristate(networkChecks),
    includeDrafts,
    draftDownloads,
    agentCompanion: agentCompanionRaw === undefined ? DEFAULTS.agentCompanion : isTrue(agentCompanionRaw),
    publicRepo: publicRepoRaw === undefined ? DEFAULTS.publicRepo : isTrue(publicRepoRaw),
    strict: strictRaw !== undefined
      ? isTrue(strictRaw)
      : env.SOLUTIONS_STRICT !== undefined ? isTrue(env.SOLUTIONS_STRICT) : DEFAULTS.strict,
  }
}

function isTrue (value) {
  return value === true || String(value).trim().toLowerCase() === 'true'
}

function normalizeTristate (value) {
  if (value === true || value === 'true') return true
  if (value === false || value === 'false') return false
  return 'auto'
}

/** Decide whether to hit GitHub for the release check. */
function shouldRunNetworkChecks (setting, env = process.env, hasToken) {
  if (setting === true) return true
  if (setting === false) return false
  if (!env.CI) return false
  if (typeof hasToken === 'function') return hasToken()
  try {
    return require('../../cli-utils/github-token').hasGitHubToken()
  } catch {
    return false
  }
}

/** Each component's latest version, the only one whose pages get recommendations. */
function latestVersions (contentCatalog) {
  const latest = new Map()
  for (const c of contentCatalog.getComponents() || []) {
    latest.set(c.name, c.latest ? c.latest.version : (c.versions && c.versions[0] && c.versions[0].version))
  }
  return latest
}

/**
 * Doc pages that may receive page-related-solutions: published family pages in
 * the latest version of a product component, not a landing layout, not opted out.
 */
function eligibleDocPages (contentCatalog) {
  const latest = latestVersions(contentCatalog)
  return contentCatalog.findBy({ family: 'page' }).filter((page) => {
    if (!page.out || !page.src || !page.asciidoc) return false
    if (EXCLUDED_DOC_COMPONENTS.includes(page.src.component)) return false
    if (latest.get(page.src.component) !== page.src.version) return false
    const attrs = page.asciidoc.attributes || {}
    if (UMBRELLA_LAYOUTS.includes(attrs['page-layout']) || UMBRELLA_LAYOUTS.includes(attrs['page-role'])) return false
    if (attrs['page-exclude-related-solutions'] !== undefined && attrs['page-exclude-related-solutions'] !== 'false') return false
    return true
  })
}

/**
 * Add URLs to siteCatalog.unpublishedPages without duplicating them. Called at
 * documentsConverted, navigationBuilt, and beforePublish, so the list survives
 * unpublish-pages resetting the array if a playbook registers it later than
 * this extension.
 */
function ensureUnpublished (siteCatalog, urls) {
  if (!siteCatalog || !urls.length) return
  if (!Array.isArray(siteCatalog.unpublishedPages)) siteCatalog.unpublishedPages = []
  for (const url of urls) {
    if (!siteCatalog.unpublishedPages.includes(url)) siteCatalog.unpublishedPages.push(url)
  }
}

/** Every file of a module that Antora would publish: pages, attachments, images, aliases. */
function modulePublishables (contentCatalog, { component, version, module }) {
  const files = []
  for (const family of ['page', 'attachment', 'image', 'alias']) {
    files.push(...contentCatalog.findBy({ component, version, module, family }))
  }
  return files
}

function makeResolver (contentCatalog) {
  return (spec) => {
    if (typeof contentCatalog.resolveResource !== 'function') return null
    try {
      return contentCatalog.resolveResource(spec, {}, 'page', ['page']) || null
    } catch {
      return null
    }
  }
}

/**
 * Look a page up by its published URL path, for the link fragment check.
 * Built lazily on first use. `/x/` and `/x/index.html` find the same page.
 */
function makePageByUrl (contentCatalog) {
  let byUrl = null
  return (pathname) => {
    if (!byUrl) {
      byUrl = new Map()
      for (const page of contentCatalog.findBy({ family: 'page' }) || []) {
        if (page.pub && page.pub.url) byUrl.set(page.pub.url, page)
      }
    }
    return byUrl.get(pathname) || byUrl.get(String(pathname).replace(/index\.html$/, '')) || null
  }
}

function addAttributeToComponents (contentCatalog, name, value, logger) {
  const components = contentCatalog.getComponents() || []
  components.forEach((component) => {
    (component.versions || []).forEach((version) => {
      if (!version.asciidoc) version.asciidoc = { attributes: {} }
      if (!version.asciidoc.attributes) version.asciidoc.attributes = {}
      version.asciidoc.attributes[name] = value
    })
  })
  logger.debug(`Set component attribute "${name}" on ${components.length} components`)
}

/**
 * Verify the release `<slug>/<version>` carries `<slug>-<version>.zip`. Purely
 * informational: the release workflow creates both after the merge that changes
 * the version, so a missing release is expected on the PR that bumps it.
 */
async function checkReleases (records, logger, octokitClient) {
  let octokit = octokitClient
  if (!octokit) {
    try {
      octokit = require('../../cli-utils/octokit-client')
    } catch (err) {
      logger.warn(`solutions-catalog: release check skipped, Octokit unavailable: ${err.message}`)
      return
    }
  }
  for (const record of records) {
    if (record.status !== 'published' || !record.repo || !record.tag) continue
    const [owner, repo] = record.repo.split('/')
    try {
      const { data } = await octokit.rest.repos.getReleaseByTag({ owner, repo, tag: record.tag })
      const assets = (data && data.assets) || []
      if (!assets.some((a) => a.name === record.asset)) {
        logger.warn(`solutions-catalog: release ${record.repo}@${record.tag} exists but has no asset ${record.asset}; the download will 503 until it is uploaded`)
      }
    } catch (err) {
      if (err && err.status === 404) {
        logger.warn(`solutions-catalog: release ${record.repo}@${record.tag} not published yet; it appears after the next merge to main`)
      } else {
        logger.warn(`solutions-catalog: could not check release ${record.repo}@${record.tag}: ${err.message}`)
      }
    }
  }
}

/**
 * Generate one solution's agent companion from the sources captured at
 * contentClassified. Returns null, with a warning, when it cannot be built.
 *
 * A solution with no `page-solution-rule` still gets a companion, but it gives
 * an agent no invariants to apply, so it is reported: a warning while the
 * solution is a draft, and an entry in `errors` (fatal, like every other
 * catalog error) once it is published.
 *
 * @param {Object} record
 * @param {Object} sources - from collect.collectCompanionSources
 * @param {Object} logger
 * @param {Object} [options]
 * @param {(resourceId: string) => string|undefined} [options.titleOf] - target page title for empty xref text
 * @param {Array<string>} [options.errors] - collects the published zero-rules error
 * @param {string} [options.siteUrl] - the playbook's site URL, for the download commands and links; the generator's default when empty
 */
function buildCompanion (record, sources, logger, { titleOf, urlOf, errors, siteUrl } = {}) {
  const overview = record.overview
  if (!sources || !overview || !overview.out || !overview.out.path) return null
  let result
  try {
    // include::partial$ lines resolve against this module's captured partials.
    const resolveInclude = companion.partialResolver(sources.partials || {}, { module: record.module || record.id })
    const download = { gated: record.download === 'authenticated' && record.status !== 'draft', version: record.version, verified: Boolean(record.verified) }
    result = companion.generateAgentCompanion({ slug: record.id, pages: sources.pages, verifyScript: sources.verifyScript, siteUrl, titleOf, urlOf, resolveInclude, download })
  } catch (err) {
    logger.warn(`solutions-catalog: ${record.id}: agent companion not generated: ${err.message}`)
    return null
  }
  if (result.leaks.length) logger.warn(`solutions-catalog: ${record.id}: AsciiDoc left in the agent companion (${result.leaks.join(', ')})`)
  for (const warning of result.warnings || []) logger.warn(`solutions-catalog: ${warning}`)
  if (!result.rules.some((r) => r.rule)) {
    const message = `${record.id}: no step sets page-solution-rule, so the agent companion has no Rules, Design contract rules, or Acceptance for an agent to apply`
    if (record.status === 'published' && errors) errors.push(message)
    else logger.warn(`solutions-catalog: ${message}`)
  }
  const dir = overview.out.path.replace(/[^/]*$/, '')
  const base = (record.url || `/${dir}`).replace(/[^/]*$/, '')
  // The part files are published beside the core file, at the URLs its How to use this lists.
  const parts = (result.parts || []).map((p) => ({ path: `${dir}${p.fileName}`, url: `${base}${p.fileName}`, markdown: p.markdown }))
  return { id: record.id, path: `${dir}${companion.FILE_NAME}`, url: `${base}${companion.FILE_NAME}`, markdown: result.markdown, parts }
}

/**
 * Title of the page a resource ID names, resolved from inside a solution
 * module the way Antora resolves that solution's own xrefs.
 */
function makeTitleOf (contentCatalog, record) {
  return (resourceId) => {
    if (typeof contentCatalog.resolveResource !== 'function') return undefined
    try {
      const page = contentCatalog.resolveResource(resourceId, { component: collect.COMPONENT, version: record.componentVersion, module: record.module }, 'page', ['page'])
      const title = page && page.asciidoc && collect.plainTitle(page.asciidoc.doctitle)
      return title || undefined
    } catch {
      return undefined
    }
  }
}

/** Published site-relative path of the page a resource ID names, resolved the same way. */
function makeUrlOf (contentCatalog, record) {
  return (resourceId) => {
    if (typeof contentCatalog.resolveResource !== 'function') return undefined
    try {
      const page = contentCatalog.resolveResource(resourceId, { component: collect.COMPONENT, version: record.componentVersion, module: record.module }, 'page', ['page'])
      return (page && page.pub && page.pub.url) || undefined
    } catch {
      return undefined
    }
  }
}

// No default for the parameter itself: Antora (generator-context.js) calls a
// register function whose .length is 0 with no arguments, and a defaulted
// parameter does not count toward .length, so `({ config = {} } = {})` never
// receives the playbook entry's settings. A destructured parameter without a
// default has .length 1, and Antora then passes { config, playbook }.
module.exports.register = function ({ config = {} }) {
  raiseListenerLimit(this)
  const logger = this.getLogger('solutions-catalog-extension')
  const settings = resolveConfig(config)
  const state = {
    relationshipsData: null,
    catalog: null,
    graph: null,
    docConcepts: null,
    records: [],
    draftUrls: [],
    facetsFile: null,
    // Raw AsciiDoc per solution module, captured at contentClassified for the
    // agent companion, and the generated companions waiting for beforePublish.
    companionSources: new Map(),
    companions: [],
    // included page key -> keys of the pages in other components that include
    // it, read from sources at contentClassified (see collectSingleSourcedTwins)
    twins: new Map(),
    // module -> whole-file example includes of its pages, read from sources at
    // contentClassified (see collectFullIncludes)
    fullIncludes: new Map(),
  }
  let validator = null
  const getValidator = () => (validator = validator || relationships.createRelationshipsValidator())

  this.on('contentClassified', ({ contentCatalog }) => {
    const collected = collect.collectSolutions(contentCatalog)
    if (!collected) {
      logger.debug('No solutions component in this build; solutions-catalog is idle')
      return
    }
    const errors = validate.validateStructure(collected)

    state.facetsFile = collected.facetsFile || null
    // Page sources are only AsciiDoc until conversion, so the single-sourcing
    // map that lets Cloud twins inherit explicit edges is read now.
    state.twins = collect.collectSingleSourcedTwins(contentCatalog)
    state.fullIncludes = collect.collectFullIncludes(contentCatalog)

    if (collected.relationshipsFile) {
      try {
        state.relationshipsData = relationships.parseRelationships(collected.relationshipsFile.contents)
        const check = getValidator()
        if (!check(state.relationshipsData)) {
          for (const e of check.errors || []) errors.push(`relationships.yml${e.instancePath || ''} ${e.message}`)
        }
      } catch (err) {
        errors.push(`relationships.yml could not be parsed: ${err.message}`)
      }
    } else {
      logger.warn('solutions-catalog: ROOT/partials/relationships.yml not found; building with no editorial relationships')
      state.relationshipsData = { relationships: [] }
    }

    if (errors.length) throw new Error(validate.formatErrors(errors))

    // Last hook where page contents are still AsciiDoc.
    if (settings.agentCompanion) state.companionSources = collect.collectCompanionSources(contentCatalog)
  })

  this.on('documentsConverted', ({ contentCatalog, siteCatalog, playbook }) => {
    if (!contentCatalog.getComponent(collect.COMPONENT)) return
    // The docs taxonomy, when the docs repo has it: facet values validate
    // against it, recommendations score over its concept IDs, and its
    // deployment IDs name the per-platform verification runs. Without it,
    // categories, solution-facets.yml, and the fallback platforms work as before.
    const taxonomy = getTaxonomy({ contentCatalog, siteCatalog, logger })
    const collected = collect.collectSolutions(contentCatalog, { taxonomy })

    const validCategories = siteCatalog && siteCatalog.attributeFile && siteCatalog.attributeFile['page-valid-categories']
    const categoryMap = validCategories ? createCategoryMap(validCategories) : null
    if (!categoryMap) logger.warn('solutions-catalog: page-valid-categories is unavailable; category validation and category edges are skipped')
    // The industry and use-case vocabulary. Absent means those two axes go
    // unvalidated, matching how an unavailable category list is handled: a
    // missing vocabulary should not fail every build, only stop enforcing.
    const facetVocab = state.facetsFile ? validate.parseFacetVocab(state.facetsFile.contents) : null
    if (!facetVocab && !taxonomy) {
      logger.warn('solutions-catalog: ROOT/partials/solution-facets.yml is missing or unparseable; page-solution-industries and page-solution-use-cases are not validated')
    }

    const resolveDoc = makeResolver(contentCatalog)
    const pageByUrl = makePageByUrl(contentCatalog)
    const solutionIds = new Set(collected.solutions.map((s) => s.id))
    const errors = []
    const warnings = []

    if (collected.landing) {
      const landingLayout = collected.landing.asciidoc && collected.landing.asciidoc.attributes['page-layout']
      if (landingLayout !== collect.LAYOUTS.home) errors.push(`solutions: ROOT/pages/index.adoc must set :page-layout: ${collect.LAYOUTS.home} (found "${landingLayout || ''}")`)
    }

    const isCloudPage = (page) => Boolean(page && page.asciidoc) && getDeploymentType(page.asciidoc.attributes) === 'Redpanda Cloud'
    const cloudTwinsOf = (key) => [...(state.twins.get(key) || [])].filter((twinKey) => isCloudPage(resolveDoc(twinKey)))
    for (const record of collected.solutions) {
      collect.resolveRelatedDocLines(record, pageByUrl)
      const result = validate.validateSolution(record, {
        categoryMap, facetVocab, taxonomy, resolveDoc, solutionIds, pageByUrl, umbrellaLayouts: UMBRELLA_LAYOUTS, isCloudPage, cloudTwinsOf,
        fullIncludes: state.fullIncludes.get(record.module) || [],
        strict: settings.strict,
      })
      errors.push(...result.errors)
      warnings.push(...result.warnings)
    }
    warnings.push(...validate.validateCatalog(collected.solutions))

    const rel = validate.validateRelationships(state.relationshipsData || { relationships: [] }, {
      validate: getValidator(), solutionIds, resolveDoc, keyOf: collect.pageKey,
    })
    errors.push(...rel.errors)
    warnings.push(...rel.warnings)

    if (errors.length) throw new Error(validate.formatErrors(errors))
    warnings.forEach((w) => logger.warn(`solutions-catalog: ${w}`))
    if (rel.pendingCount) logger.info(`solutions-catalog: ${rel.pendingCount} pending relationship${rel.pendingCount === 1 ? '' : 's'} awaiting review (ignored by the build)`)

    // Status: drafts vanish unless include_drafts. When included they behave as
    // published for every output (catalog, JSON, graph, recommendations, nav)
    // so a preview shows the real landing page; `status` stays 'draft' and the
    // record carries `draft: true` so the UI can show a Draft chip. Deprecated
    // solutions publish but are never recommended.
    const active = []
    let draftsBuilt = 0
    for (const record of collected.solutions) {
      record.draft = record.status === 'draft'
      if (record.status === 'draft' && !settings.includeDrafts) {
        // The whole module goes: pages, their aliases, and the attachments and
        // images only those pages reference.
        const files = modulePublishables(contentCatalog, { component: collect.COMPONENT, version: collected.version, module: record.module })
        for (const file of files) {
          if (file.pub && file.pub.url && (file.src.family === 'page' || file.src.family === 'alias')) state.draftUrls.push(file.pub.url)
          delete file.out
        }
        ensureUnpublished(siteCatalog, state.draftUrls)
        logger.info(`solutions-catalog: ${record.id} is a draft; unpublished with its attachments, images, and aliases (set SOLUTIONS_INCLUDE_DRAFTS=true to build it)`)
        continue
      }
      if (record.status === 'draft') {
        draftsBuilt++
        if (settings.draftDownloads) record.draftDownloads = true
      }
      active.push(record)
    }
    if (draftsBuilt) logger.warn(`solutions-catalog: building ${draftsBuilt} draft solution${draftsBuilt === 1 ? '' : 's'} because include_drafts is on`)
    if (draftsBuilt && settings.draftDownloads) logger.warn('solutions-catalog: drafts are downloadable from their draft releases because draft_downloads is on (preview only)')
    if (!active.some((r) => (r.status === 'published' || r.draft) && r.featured)) logger.warn('solutions-catalog: no published solution is featured')

    // Explicit related docs, resolved to keys and display items. A rejected
    // relationship wins over an authored explicit link in both directions: the
    // doc gets no recommendation and the overview drops the doc from
    // relatedDocs. Authors see a warning so the disagreement gets resolved in
    // one place rather than silently.
    const rejectedPairs = new Set(rel.entries.filter((e) => e.status === 'rejected').map((e) => `${e.solutionId} ${e.docKey}`))
    const activeById = new Map(active.map((r) => [r.id, r]))
    for (const record of active) {
      record.relatedDocKeys = new Set()
      record.relatedDocs = []
      // Reader-facing reasons, from the overview's Related docs sentences.
      record.relatedDocWhy = new Map()
      for (const line of record.relatedDocLines || []) {
        if (line.key && !record.relatedDocWhy.has(line.key)) record.relatedDocWhy.set(line.key, line.text)
      }
      // Cloud twin key -> the related doc it single-sources
      record.relatedDocTwins = new Map()
      const runsOnCloud = relationships.runsOnCloud(record, taxonomy)
      for (const ref of record.relatedDocRefs) {
        const page = resolveDoc(collect.stripVersion(ref))
        if (!page) continue
        const key = collect.pageKey(page)
        // unpublish-pages removes `out` and keeps the URL: linking it would
        // publish a dead link.
        if (!page.out) {
          logger.warn(`solutions-catalog: ${record.id}: page-solution-related-docs lists ${key} but the page is unpublished; the link is dropped`)
          continue
        }
        if (rejectedPairs.has(`${record.id} ${key}`)) {
          logger.warn(`solutions-catalog: ${record.id}: page-solution-related-docs lists ${key} but relationships.yml rejects the pair; the rejection wins and the link is dropped`)
          continue
        }
        record.relatedDocKeys.add(key)
        record.relatedDocs.push({ id: key, title: collect.plainTitle(page.asciidoc && page.asciidoc.doctitle), url: page.pub && page.pub.url, provenance: 'explicit' })
        // A solution that runs on Cloud reaches Cloud readers through the
        // Cloud page that single-sources this one. The twin gets the explicit
        // edge (and the same reason), but not a second entry in relatedDocs:
        // the overview lists each doc once.
        if (!runsOnCloud) continue
        for (const twinKey of cloudTwinsOf(key)) {
          if (record.relatedDocKeys.has(twinKey) || rejectedPairs.has(`${record.id} ${twinKey}`)) continue
          record.relatedDocKeys.add(twinKey)
          record.relatedDocTwins.set(twinKey, key)
          if (record.relatedDocWhy.has(key) && !record.relatedDocWhy.has(twinKey)) record.relatedDocWhy.set(twinKey, record.relatedDocWhy.get(key))
        }
      }
      record.relatedSolutions = record.relatedSolutionIds
        .map((id) => activeById.get(id))
        .filter(Boolean)
        .map((r) => ({ id: r.id, title: r.title, url: r.url }))
    }

    // Recommendations on Product Docs pages
    const docs = eligibleDocPages(contentCatalog).map((page) => {
      const attrs = page.asciidoc.attributes || {}
      const raw = parseCategoryList(attrs['page-categories'])
      const categories = categoryMap ? normalizeCategories(raw, categoryMap).categories : raw
      const docConcepts = taxonomy
        ? concepts.docConcepts(taxonomy, { categories: authoredCategories(attrs), categoryMap })
        : null
      return { key: collect.pageKey(page), page, url: page.pub && page.pub.url, categories, authoredCategories: authoredCategories(attrs), concepts: docConcepts, deployment: getDeploymentType(attrs) }
    })
    const graphInput = categoryMap ? docs : docs.map((d) => ({ ...d, categories: [] }))
    const { related, edges, warnings: rankWarnings } = relationships.computeRelatedSolutions({
      docs: graphInput,
      solutions: active,
      relationships: rel.entries,
      categoryMap,
      taxonomy,
      maxRelated: settings.maxRelated,
      minScore: settings.minScore,
    })
    for (const w of rankWarnings || []) logger.warn(`solutions-catalog: ${w}`)
    let decorated = 0
    for (const doc of docs) {
      const items = related.get(doc.key)
      if (!items || !items.length) continue
      doc.page.asciidoc.attributes['page-related-solutions'] = JSON.stringify(items)
      decorated++
    }

    // Category coverage report: which of each solution's categories reach doc
    // pages, and how many eligible pages carry no categories at all.
    const coverage = relationships.computeCoverage({ docs, solutions: active, categoryMap, taxonomy })
    for (const [slug, entry] of Object.entries(coverage.solutions)) {
      logger.info(relationships.formatCoverageLine(slug, entry))
      // A category no eligible page carries is one the solution can never be
      // recommended through: say so where authors look, not only at info.
      if (entry.zeroMatch.length) {
        logger.warn(`solutions-catalog: ${slug}: page-categories ${entry.zeroMatch.join(', ')} match${entry.zeroMatch.length === 1 ? 'es' : ''} no eligible doc page; no recommendation can come from ${entry.zeroMatch.length === 1 ? 'it' : 'them'}`)
      }
    }
    logger.info(`solutions-catalog: ${decorated} doc pages decorated, ${coverage.uncategorizedEligiblePages} eligible doc pages without categories`)

    // Agent companions, generated here so the record can link one only when it
    // exists; published at beforePublish.
    state.companions = []
    const companionErrors = []
    for (const record of active) {
      const built = buildCompanion(record, state.companionSources.get(record.module), logger, {
        titleOf: makeTitleOf(contentCatalog, record),
        urlOf: makeUrlOf(contentCatalog, record),
        errors: companionErrors,
        siteUrl: playbook && playbook.site && playbook.site.url,
      })
      if (!built) continue
      record.agentCompanion = built.url
      state.companions.push(built)
    }
    if (companionErrors.length) throw new Error(validate.formatErrors(companionErrors))

    // Page attributes and the catalog
    const homeUrl = collected.landing && collected.landing.pub && collected.landing.pub.url
    const publicRecords = []
    for (const record of active) {
      const steps = outputs.buildSteps(record)
      const publicRecord = outputs.buildPublicRecord(record, { steps, relatedDocs: record.relatedDocs, relatedSolutions: record.relatedSolutions, publicRepo: settings.publicRepo, taxonomy })
      const nav = outputs.buildNav(publicRecord, { homeUrl })
      outputs.applyPageAttributes(record, publicRecord, nav)
      publicRecords.push(publicRecord)
    }

    const siteUrl = (playbook && playbook.site && playbook.site.url) || ''
    const generatedAt = new Date().toISOString()
    state.records = active
    state.catalog = outputs.buildCatalog(publicRecords, { siteUrl, generatedAt, categoryLeaves: new Map(active.map((r) => [r.id, r.categoryLeaves || r.categories])), taxonomy })
    state.graph = outputs.buildGraph(edges, { siteUrl, generatedAt, maxRelated: settings.maxRelated, minScore: settings.minScore, coverage })
    // The scoring inputs, for `doc-tools recommendations-diff` (recs-index.js).
    // Concept scoring needs the taxonomy, so there is no index without it.
    state.docConcepts = taxonomy
      ? recsIndex.buildDocConceptsIndex({
        docs: docs.map((d) => ({ ...d, title: collect.plainTitle(d.page.asciidoc && d.page.asciidoc.doctitle) })),
        solutions: active,
        relationships: rel.entries,
        settings: { maxRelated: settings.maxRelated, minScore: settings.minScore },
        latestVersions: Object.fromEntries(latestVersions(contentCatalog)),
        siteUrl,
        generatedAt,
      })
      : null
    addAttributeToComponents(contentCatalog, ATTRIBUTE_NAME, JSON.stringify(state.catalog), logger)

    logger.info(`solutions-catalog: ${state.catalog.solutions.length} solution${state.catalog.solutions.length === 1 ? '' : 's'} in the catalog, ${edges.length} graph edges`)
  })

  // Block source locations are how add-solution-file-provenance knows which
  // example file a snippet came from, and Antora only attaches them when
  // asciidoc.sourcemap is set. Turn it on here rather than asking every
  // consuming playbook to remember: without it the provenance attributes, and
  // so the download allowlist, are silently empty.
  this.on('beforeProcess', ({ siteAsciiDocConfig }) => {
    if (siteAsciiDocConfig && !siteAsciiDocConfig.sourcemap) {
      siteAsciiDocConfig.sourcemap = true
      logger.debug('solutions-catalog: enabled asciidoc sourcemap for snippet provenance')
    }
  })

  this.on('navigationBuilt', ({ siteCatalog }) => {
    ensureUnpublished(siteCatalog, state.draftUrls)
  })

  this.on('beforePublish', async ({ siteCatalog, playbook }) => {
    ensureUnpublished(siteCatalog, state.draftUrls)
    if (!state.catalog) return
    const siteUrl = (playbook && playbook.site && playbook.site.url) || ''
    if (siteUrl && !state.catalog.siteUrl) {
      state.catalog.siteUrl = siteUrl
      state.graph.siteUrl = siteUrl
    }
    siteCatalog.addFile({ contents: outputs.toJsonBuffer(state.catalog), out: { path: `${ASSET_DIR}/${CATALOG_FILENAME}` } })
    siteCatalog.addFile({ contents: outputs.toJsonBuffer(state.graph), out: { path: `${ASSET_DIR}/${GRAPH_FILENAME}` } })
    logger.info(`solutions-catalog: published ${ASSET_DIR}/${CATALOG_FILENAME} and ${ASSET_DIR}/${GRAPH_FILENAME}`)
    if (state.docConcepts) {
      if (siteUrl && !state.docConcepts.siteUrl) state.docConcepts.siteUrl = siteUrl
      siteCatalog.addFile({ contents: outputs.toJsonBuffer(state.docConcepts), out: { path: `${ASSET_DIR}/${recsIndex.INDEX_FILENAME}` } })
      logger.info(`solutions-catalog: published ${ASSET_DIR}/${recsIndex.INDEX_FILENAME} (${state.docConcepts.docs.length} doc pages)`)
    }
    for (const { path, markdown, parts = [] } of state.companions) {
      for (const file of [{ path, markdown }, ...parts]) {
        siteCatalog.addFile({ contents: Buffer.from(file.markdown, 'utf8'), out: { path: file.path } })
      }
    }
    if (state.companions.length) logger.info(`solutions-catalog: published ${state.companions.length} agent companion${state.companions.length === 1 ? '' : 's'}`)

    if (shouldRunNetworkChecks(settings.networkChecks)) {
      await checkReleases(state.records, logger)
    }
  })
}

module.exports.ATTRIBUTE_NAME = ATTRIBUTE_NAME
module.exports.ASSET_DIR = ASSET_DIR
module.exports.CATALOG_FILENAME = CATALOG_FILENAME
module.exports.GRAPH_FILENAME = GRAPH_FILENAME
module.exports.DOC_CONCEPTS_FILENAME = recsIndex.INDEX_FILENAME
module.exports.EXCLUDED_DOC_COMPONENTS = EXCLUDED_DOC_COMPONENTS
module.exports.UMBRELLA_LAYOUTS = UMBRELLA_LAYOUTS
module.exports.DEFAULTS = DEFAULTS
module.exports.resolveConfig = resolveConfig
module.exports.shouldRunNetworkChecks = shouldRunNetworkChecks
module.exports.eligibleDocPages = eligibleDocPages
module.exports.checkReleases = checkReleases
module.exports.ensureUnpublished = ensureUnpublished
