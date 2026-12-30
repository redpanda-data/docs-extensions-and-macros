'use strict'

const fs = require('fs')
const path = require('path')
const yaml = require('js-yaml')

const extension = require('../../extensions/solutions-catalog/index')
const collect = require('../../extensions/solutions-catalog/collect')
const validate = require('../../extensions/solutions-catalog/validate')
const relationships = require('../../extensions/solutions-catalog/relationships')
const { createCategoryMap } = require('../../extension-utils/categories')
const outputs = require('../../extensions/solutions-catalog/outputs')

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'solutions')
const VALID_CATEGORIES = yaml.load(fs.readFileSync(path.join(FIXTURES, 'valid-categories.yml'), 'utf8'))['page-valid-categories']
const RELATIONSHIPS_YML = fs.readFileSync(path.join(FIXTURES, 'relationships.yml'), 'utf8')
const RELATIONSHIPS_INVALID_YML = fs.readFileSync(path.join(FIXTURES, 'relationships-invalid.yml'), 'utf8')

const ORIGIN = 'https://github.com/redpanda-data/solutions.git'

// ---------------------------------------------------------------------------
// Fixture builders. Pages mirror the shape Antora hands to extensions at
// documentsConverted: src (with origin), asciidoc.attributes, converted HTML in
// contents, out, pub.
// ---------------------------------------------------------------------------

function urlFor (component, version, module, relative) {
  const stem = relative.replace(/\.adoc$/, '')
  const segments = [component]
  if (version) segments.push(version)
  if (module !== 'ROOT') segments.push(module)
  if (stem !== 'index') segments.push(stem)
  return `/${segments.join('/')}/`
}

function makePage ({ component = 'solutions', version = '', module, relative, attrs = {}, html = '', title, originUrl = ORIGIN }) {
  const url = urlFor(component, version, module, relative)
  return {
    src: { component, version, module, relative, family: 'page', origin: { url: originUrl } },
    asciidoc: { doctitle: title || relative.replace(/\.adoc$/, ''), attributes: { ...attrs } },
    contents: Buffer.from(html),
    out: { path: `${url.slice(1)}index.html` },
    pub: { url },
  }
}

function makeAttachment ({ component = 'solutions', version = '', module, relative, text }) {
  const url = `/${[component, version, module].filter(Boolean).join('/')}/_attachments/${relative}`
  return {
    src: { component, version, module, relative, family: 'attachment' },
    ...(text === undefined ? {} : { contents: Buffer.from(text) }),
    out: { path: url.slice(1) },
    pub: { url },
  }
}

// What the monorepo's Doc Detective runner commits after a passing full run.
const MANIFEST = {
  suite: 'doc-detective',
  specs: 11,
  steps: 50,
  commands: 34,
  checks: 23,
  media: 2,
  verify_script: 'PASS (9/9)',
  redpanda_version: 'v26.2.2',
  run_at: '2026-09-14T09:12:00Z',
}

function makeAlias ({ component = 'solutions', version = '', module, relative, target }) {
  const url = urlFor(component, version, module, relative)
  return {
    src: { component, version, module, relative, family: 'alias' },
    rel: target,
    out: { path: `${url.slice(1)}index.html` },
    pub: { url },
  }
}

// An example resource: a file under solutions/<slug>/ reached through the
// module's examples symlink. Never published, so no out or pub.
function makeExample ({ component = 'solutions', version = '', module, relative, text = '' }) {
  return {
    src: { component, version, module, relative, family: 'example' },
    contents: Buffer.from(text),
  }
}

// A code block as add-solution-file-provenance stamps it.
const SNIPPET_HTML = (file) =>
  `<div class="listingblock sol-snippet" data-solution-file="${file}"><div class="content"><pre>x</pre></div></div>`

function makePartial ({ component = 'solutions', version = '', module = 'ROOT', relative, text }) {
  return {
    src: { component, version, module, relative, family: 'partial' },
    contents: Buffer.from(text),
  }
}

const OVERVIEW_HTML = (title, extra = '') =>
  `<article class="doc"><h1>${title}</h1><p>Lede.</p>` +
  '<h2 id="architecture">Architecture</h2><p>Diagram.</p>' +
  '<h2 id="prerequisites">Prerequisites</h2><p>Docker.</p>' +
  `${extra}</article>`

const STEP_HTML = (title, verify = '<h2 id="verify">Verify the result</h2><p>rpk topic list</p>') =>
  `<article class="doc"><h1>${title}</h1><p>Do the thing.</p>${verify}</article>`

// The old home of the production topics: an h2 "Production considerations"
// with one h3 per topic, at the end of the last step. Now only a warning.
const PRODUCTION_TOPICS = ['Brokers and replication', 'Security', 'Partitions', 'Consumer scaling', 'Data retention']
const prodId = (t) => `prod-${t.toLowerCase().replace(/\W+/g, '-')}`
const PRODUCTION_SECTION = (topics = PRODUCTION_TOPICS) =>
  '<div class="sect1"><h2 id="production-considerations">Production considerations</h2><div class="sectionbody">' +
  '<div class="paragraph"><p>This solution runs on a single broker.</p></div>' +
  topics.map((t) => `<div class="sect2"><h3 id="${prodId(t)}">${t}</h3><div class="paragraph"><p>Detail.</p></div></div>`).join('') +
  '</div></div>'
const LAST_STEP_HTML = (title, extra = '') =>
  `<article class="doc"><h1>${title}</h1><p>Do the thing.</p><h2 id="verify">Verify the result</h2><p>rpk topic list</p>${extra}` +
  '<p><a href="../take-to-production/" class="xref page">Take it to production</a> lists what to change.</p></article>'
// pages/take-to-production.adoc as Asciidoctor renders it: an intro, then
// partial$production/_all.adoc included with leveloffset=-1, so every
// [#prod-<topic>] === Topic is an h2 section.
const PRODUCTION_PAGE_HTML = (topics = PRODUCTION_TOPICS) =>
  '<article class="doc"><h1>Take it to production</h1><div class="paragraph"><p>The local stack runs on a single broker.</p></div>' +
  topics.map((t) => `<div class="sect1"><h2 id="${prodId(t)}">${t}</h2><div class="sectionbody"><div class="paragraph"><p>Detail.</p></div></div></div>`).join('') +
  '</article>'

const OVERVIEW_ATTRS = {
  'page-layout': 'solution',
  'page-topic-type': 'solution',
  description: 'Build a live leaderboard from game events.',
  'page-solution-version': 'v1.2.3',
  // Retired attributes an older page may still set: ignored, never an error.
  'page-solution-difficulty': 'intermediate',
  'page-solution-duration': '45',
  'page-solution-status': 'published',
  'page-solution-featured': '',
  'page-solution-download': 'authenticated',
  'page-solution-platforms': 'self-managed, cloud',
  'page-solution-technologies': 'Go, Protobuf',
  'page-categories': 'Stream Processing, Clients',
  'page-solution-steps': 'start-environment, build-leaderboard, verify-end-to-end',
  'page-solution-related-docs': 'streaming:develop:consumer-offsets.adoc',
  'page-git-modified-date': '2026-09-01',
}

/**
 * A complete, valid solution: overview + three steps, one example file the
 * overview shows in full, and verification.json as its only attachment.
 * `mutate` can edit the overview attrs / html / steps before pages are built.
 */
function makeSolution (id, { attrs = {}, steps, overviewHtml, stepHtml, productionHtml = PRODUCTION_PAGE_HTML(), production = true, title, verification = JSON.stringify(MANIFEST), examples = ['docker-compose.yml'], attachments = [] } = {}) {
  const overviewAttrs = { ...OVERVIEW_ATTRS, ...attrs }
  const stepIds = steps || collect.parseList(overviewAttrs['page-solution-steps'])
  const overview = makePage({
    module: id,
    relative: 'index.adoc',
    title: title || `Solution ${id}`,
    attrs: overviewAttrs,
    html: overviewHtml || OVERVIEW_HTML(title || `Solution ${id}`, SNIPPET_HTML('docker-compose.yml')),
  })
  const stepPages = stepIds.map((stepId, i) => makePage({
    module: id,
    relative: `${stepId}.adoc`,
    title: `Step ${stepId}`,
    attrs: { 'page-layout': 'solution-step', description: `Step ${stepId}`, },
    html: (stepHtml && stepHtml[stepId]) || (i === stepIds.length - 1 ? LAST_STEP_HTML(`Step ${stepId}`) : STEP_HTML(`Step ${stepId}`)),
  }))
  // The Take it to production page, last so pages.slice(1, -1) are the steps.
  const productionPage = production && makePage({
    module: id,
    relative: 'take-to-production.adoc',
    title: 'Take it to production',
    attrs: { 'page-layout': 'solution-production', description: 'What to change before production.' },
    html: productionHtml,
  })
  return {
    pages: [overview, ...stepPages, ...(productionPage ? [productionPage] : [])],
    attachments: [
      ...attachments.map((relative) => makeAttachment({ module: id, relative })),
      ...(verification === null ? [] : [makeAttachment({ module: id, relative: 'verification.json', text: verification })]),
    ],
    examples: examples.map((relative) => makeExample({ module: id, relative })),
  }
}

function makeLanding () {
  return makePage({ module: 'ROOT', relative: 'index.adoc', title: 'Redpanda Solutions', attrs: { 'page-layout': 'solutions-home', description: 'Landing' }, html: '<div class="hero"></div>' })
}

function makeDoc ({ component = 'streaming', version = '26.2', module = 'develop', relative = 'consumer-offsets.adoc', attrs = {}, title } = {}) {
  return makePage({
    component, version, module, relative,
    title: title || relative,
    attrs: { 'page-categories': 'Stream Processing, Clients', ...attrs },
    html: `<article class="doc"><h1>${title || relative}</h1></article>`,
    originUrl: 'https://github.com/redpanda-data/docs.git',
  })
}

function makeComponents (extra = []) {
  const solutionsVersion = { version: '', asciidoc: { attributes: {} } }
  const streaming262 = { version: '26.2', asciidoc: { attributes: {} } }
  const streaming261 = { version: '26.1', asciidoc: { attributes: {} } }
  return [
    { name: 'solutions', title: 'Solutions', latest: solutionsVersion, versions: [solutionsVersion] },
    { name: 'streaming', title: 'Streaming', latest: streaming262, versions: [streaming262, streaming261] },
    { name: 'home', title: 'Home', latest: { version: '', asciidoc: { attributes: {} } }, versions: [{ version: '', asciidoc: { attributes: {} } }] },
    ...extra,
  ]
}

function makeCatalog ({ pages = [], attachments = [], partials = [], components = makeComponents() }) {
  const files = [...pages, ...attachments, ...partials]
  const matches = (file, criteria) => Object.entries(criteria).every(([k, v]) => v === undefined || file.src[k] === v)
  return {
    getComponents: () => components,
    getComponent: (name) => components.find((c) => c.name === name),
    getFiles: () => files,
    findBy: (criteria) => files.filter((f) => matches(f, criteria)),
    resolveResource: (spec, _ctx, defaultFamily = 'page') => {
      const m = String(spec).match(/^(?:([^@:]+)@)?([^:]+):([^:]*):(.+)$/)
      if (!m) return undefined
      const [, , component, module, relative] = m
      return files.find((f) => f.src.family === defaultFamily && f.src.component === component && f.src.module === (module || 'ROOT') && f.src.relative === relative)
    },
  }
}

function createContext (config = {}) {
  const handlers = {}
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  const ctx = {
    getLogger: () => logger,
    on: (event, handler) => { handlers[event] = handler },
  }
  extension.register.call(ctx, { config })
  return { ctx, handlers, logger }
}

/**
 * Register through Antora's real GeneratorContext, from a playbook entry, the
 * way a build does. Antora picks how to call register from its .length, so
 * this is what catches a signature that never receives the settings.
 */
async function createAntoraContext (config = {}) {
  const GeneratorContext = require(path.join(path.dirname(require.resolve('@antora/site-generator')), 'generator-context.js'))
  const ctx = new GeneratorContext(module)
  const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
  ctx.getLogger = () => logger
  const entry = { require: path.join(__dirname, '..', '..', 'extensions', 'solutions-catalog', 'index.js'), ...config }
  await GeneratorContext.start(ctx, { dir: path.join(__dirname, '..', '..'), antora: { extensions: [entry] } })
  const handlers = {}
  for (const event of ['contentClassified', 'documentsConverted', 'navigationBuilt', 'beforePublish']) {
    const [listener] = ctx.rawListeners(event)
    if (listener) handlers[event] = (vars) => listener.call(ctx, vars)
  }
  return { ctx, handlers, logger }
}

/**
 * Register and run the three hooks over the given content. Returns everything a
 * test may want to inspect. Throws whatever the extension throws.
 */
async function run ({
  solutions = [makeSolution('leaderboard')],
  landing = makeLanding(),
  docs = [makeDoc()],
  relationshipsText = RELATIONSHIPS_YML,
  facetsText = null,
  components,
  config = {},
  env = {},
  hooks = ['contentClassified', 'documentsConverted', 'navigationBuilt', 'beforePublish'],
  beforeNavigationBuilt,
  afterContentClassified,
  siteUrl = 'https://docs.redpanda.com',
  // '<module>/<relative>' -> AsciiDoc source: the page holds it at
  // contentClassified and its converted HTML from documentsConverted on, as
  // in a real build.
  sources = {},
  // A parsed docs taxonomy for siteCatalog.taxonomy; null is a build without
  // taxonomy.yml.
  taxonomy = null,
  // Register through Antora's GeneratorContext instead of calling register.
  viaAntora = false,
} = {}) {
  const pages = [...(landing ? [landing] : []), ...solutions.flatMap((s) => s.pages), ...docs]
  const attachments = [...solutions.flatMap((s) => s.attachments), ...solutions.flatMap((s) => s.examples || [])]
  const partials = [
    ...(relationshipsText === null ? [] : [makePartial({ relative: 'relationships.yml', text: relationshipsText })]),
    ...(facetsText === null ? [] : [makePartial({ relative: 'solution-facets.yml', text: facetsText })]),
  ]
  const catalog = makeCatalog({ pages, attachments, partials, components })
  const siteCatalog = { attributeFile: { 'page-valid-categories': VALID_CATEGORIES }, unpublishedPages: [], addFile: jest.fn(), taxonomy }
  const playbook = { site: { url: siteUrl } }

  const savedEnv = { ...process.env }
  // Defaults must not depend on the shell that runs the tests.
  delete process.env.SOLUTIONS_STRICT
  delete process.env.SOLUTIONS_INCLUDE_DRAFTS
  Object.assign(process.env, env)
  try {
    // No live release check from the harness: with CI and a GitHub token in
    // the environment, `auto` would call GitHub.
    const harnessConfig = { network_checks: false, ...config }
    const { handlers, logger } = viaAntora ? await createAntoraContext(harnessConfig) : createContext(harnessConfig)
    const html = new Map()
    for (const page of pages) {
      const source = sources[`${page.src.module}/${page.src.relative}`]
      if (source === undefined) continue
      html.set(page, page.contents)
      page.contents = Buffer.from(source)
    }
    if (hooks.includes('contentClassified')) await handlers.contentClassified({ contentCatalog: catalog, siteCatalog, playbook })
    if (afterContentClassified) afterContentClassified(catalog)
    for (const [page, contents] of html) page.contents = contents
    if (hooks.includes('documentsConverted')) await handlers.documentsConverted({ contentCatalog: catalog, siteCatalog, playbook })
    if (beforeNavigationBuilt) beforeNavigationBuilt(siteCatalog)
    if (hooks.includes('navigationBuilt')) await handlers.navigationBuilt({ contentCatalog: catalog, siteCatalog, playbook })
    if (hooks.includes('beforePublish')) await handlers.beforePublish({ contentCatalog: catalog, siteCatalog, playbook })
    return { catalog, siteCatalog, logger, pages, docs, solutions }
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in savedEnv)) delete process.env[k]
    Object.assign(process.env, savedEnv)
  }
}

const attr = (page, name) => page.asciidoc.attributes[name]
const json = (page, name) => JSON.parse(attr(page, name))
const addedFile = (siteCatalog, name) => {
  const call = siteCatalog.addFile.mock.calls.find(([f]) => f.out.path.endsWith(name))
  return call ? JSON.parse(call[0].contents.toString('utf8')) : undefined
}

// ---------------------------------------------------------------------------

describe('solutions-catalog: happy path', () => {
  let result, overview, steps, doc

  beforeAll(async () => {
    result = await run()
    overview = result.solutions[0].pages[0]
    steps = result.solutions[0].pages.slice(1, -1)
    doc = result.docs[0]
  })

  test('writes page-solution with derived id, tag, asset, and no private repo', () => {
    const record = json(overview, 'page-solution')
    expect(record.id).toBe('leaderboard')
    // The repository is private by default, so its name is not published.
    expect(record.repo).toBeUndefined()
    expect(record.tag).toBe('leaderboard/v1.2.3')
    expect(record.asset).toBe('leaderboard-v1.2.3.zip')
    expect(record.version).toBe('v1.2.3')
    expect(record.download).toBe('authenticated')
    expect(record.featured).toBe(true)
    expect(record).not.toHaveProperty('duration')
    // verification.json is the only attachment, and it is evidence, so the
    // compatibility list is empty; files is the build-along list.
    expect(record.attachments).toEqual([])
    expect(record.files).toEqual(['docker-compose.yml'])
    expect(record.lastModified).toBe('2026-09-01')
  })

  test('orders steps by page-solution-steps, not alphabetically', () => {
    const record = json(overview, 'page-solution')
    expect(record.steps.map((s) => s.id)).toEqual(['start-environment', 'build-leaderboard', 'verify-end-to-end'])
    expect(record.steps.map((s) => s.order)).toEqual([1, 2, 3])
    expect(record.steps[0]).not.toHaveProperty('duration')
    expect(record.steps[0].url).toBe('/solutions/leaderboard/start-environment/')
  })

  test('adds parent categories and rewrites page-categories', () => {
    const record = json(overview, 'page-solution')
    expect(record.categories).toEqual(['Stream Processing', 'Clients', 'Development'])
    expect(attr(overview, 'page-categories')).toBe('Stream Processing, Clients, Development')
  })

  test('resolves explicit related docs with provenance', () => {
    const record = json(overview, 'page-solution')
    expect(record.relatedDocs).toEqual([
      { id: 'streaming:develop:consumer-offsets.adoc', title: 'consumer-offsets.adoc', url: '/streaming/26.2/develop/consumer-offsets/', provenance: 'explicit' },
    ])
  })

  test('strips inline markup from titles before they enter JSON', async () => {
    const solution = makeSolution('leaderboard', { title: 'Use <code>rpk</code> &amp; friends' })
    solution.pages[1].asciidoc.doctitle = 'Start <em>fast</em>'
    const doc = makeDoc({ title: 'Consumer <code>offsets</code>' })
    const other = makeSolution('other', { title: 'Other <b>one</b>', attrs: { 'page-solution-related-docs': undefined, 'page-categories': 'rpk' } })
    delete other.pages[0].asciidoc.attributes['page-solution-related-docs']
    solution.pages[0].asciidoc.attributes['page-solution-related-solutions'] = 'other'
    const res = await run({ solutions: [solution, other], docs: [doc] })
    const record = json(solution.pages[0], 'page-solution')
    expect(record.title).toBe('Use rpk & friends')
    expect(record.steps[0].title).toBe('Start fast')
    expect(record.relatedDocs[0].title).toBe('Consumer offsets')
    expect(record.relatedSolutions[0].title).toBe('Other one')
    expect(json(solution.pages[0], 'page-solution-nav').overview.title).toBe('Use rpk & friends')
    expect(attr(solution.pages[1], 'page-solution-prev-title')).toBe('Use rpk & friends')
    expect(json(doc, 'page-related-solutions')[0].title).toBe('Use rpk & friends')
    expect(addedFile(res.siteCatalog, 'solutions.json').solutions.find((s) => s.id === 'leaderboard').title).toBe('Use rpk & friends')
  })

  test('writes nav, prev/next, step index and count on every page', () => {
    const nav = json(overview, 'page-solution-nav')
    expect(nav.home).toEqual({ title: 'Solutions', url: '/solutions/' })
    expect(nav.overview.url).toBe('/solutions/leaderboard/')
    expect(nav.steps).toHaveLength(3)

    expect(attr(overview, 'page-solution-step-index')).toBe('0')
    expect(attr(overview, 'page-solution-step-count')).toBe('3')
    expect(attr(overview, 'page-solution-next-url')).toBe('/solutions/leaderboard/start-environment/')
    expect(attr(overview, 'page-solution-prev-url')).toBeUndefined()

    const byId = Object.fromEntries(steps.map((p) => [collect.stepIdOf(p), p]))
    expect(attr(byId['start-environment'], 'page-solution-step-index')).toBe('1')
    expect(attr(byId['start-environment'], 'page-solution-prev-url')).toBe('/solutions/leaderboard/')
    expect(attr(byId['start-environment'], 'page-solution-prev-title')).toBe('Solution leaderboard')
    expect(attr(byId['start-environment'], 'page-solution-next-url')).toBe('/solutions/leaderboard/build-leaderboard/')
    expect(attr(byId['build-leaderboard'], 'page-solution-step-index')).toBe('2')
    expect(attr(byId['verify-end-to-end'], 'page-solution-step-index')).toBe('3')
    expect(attr(byId['verify-end-to-end'], 'page-solution-prev-url')).toBe('/solutions/leaderboard/build-leaderboard/')
    // The last step's next is the Take it to production page.
    expect(attr(byId['verify-end-to-end'], 'page-solution-next-url')).toBe('/solutions/leaderboard/take-to-production/')
    expect(json(byId['verify-end-to-end'], 'page-solution-nav')).toEqual(nav)
  })

  test('mirrors overview scalars onto step pages', () => {
    const step = steps[0]
    expect(attr(step, 'page-solution-id')).toBe('leaderboard')
    expect(attr(step, 'page-solution-step-id')).toBe('start-environment')
    expect(attr(step, 'page-solution-version')).toBe('v1.2.3')
    expect(attr(step, 'page-solution-difficulty')).toBeUndefined()
    expect(json(step, 'page-solution')).not.toHaveProperty('difficulty')
    expect(attr(step, 'page-solution-duration')).toBeUndefined()
    expect(json(step, 'page-solution')).not.toHaveProperty('duration')
    expect(attr(step, 'page-solution-status')).toBe('published')
    expect(attr(step, 'page-solution-download')).toBe('authenticated')
    expect(attr(step, 'page-solution-featured')).toBe('true')
    expect(attr(step, 'page-solution-technologies')).toBe('Go, Protobuf')
    expect(attr(step, 'page-solution-platforms')).toBe('self-managed, cloud')
    expect(attr(step, 'page-solution-asset')).toBe('leaderboard-v1.2.3.zip')
    expect(attr(step, 'page-solution-repo')).toBeUndefined()
    // the step keeps its own description
    expect(attr(step, 'description')).toBe('Step start-environment')
    expect(attr(step, 'page-solution-description')).toBe(OVERVIEW_ATTRS.description)
  })

  test('decorates the related doc with page-related-solutions (explicit wins)', () => {
    const recs = json(doc, 'page-related-solutions')
    expect(recs).toHaveLength(1)
    expect(recs[0]).toMatchObject({
      id: 'leaderboard',
      url: '/solutions/leaderboard/',
      provenance: 'explicit',
      score: 1,
      technologies: ['Go', 'Protobuf'],
    })
  })

  test('publishes solutions.json and solutions-graph.json with the expected shape', () => {
    const catalog = addedFile(result.siteCatalog, 'assets/data/solutions.json')
    expect(catalog.siteUrl).toBe('https://docs.redpanda.com')
    expect(typeof catalog.generatedAt).toBe('string')
    expect(catalog.solutions.map((s) => s.id)).toEqual(['leaderboard'])
    // Every facet is empty here, and that is the rule working rather than a
    // gap: this fixture has one solution, so every value it carries is a value
    // every solution carries, and ticking any of them would return the same
    // single card. The two-solution case below is where the facets appear.
    expect(catalog.facets).toEqual({
      industries: [], useCases: [], categories: [], technologies: [], platforms: [],
    })

    const graph = addedFile(result.siteCatalog, 'assets/data/solutions-graph.json')
    expect(graph.settings).toEqual({ maxRelated: 3, minScore: 0.6 })
    expect(graph.edges).toEqual([
      expect.objectContaining({ doc: 'streaming:develop:consumer-offsets.adoc', solution: 'leaderboard', provenance: 'explicit', score: 1, shown: true, rank: 1 }),
    ])
  })

  test('logs a coverage report and writes it into the graph', () => {
    const info = result.logger.info.mock.calls.map((c) => c[0])
    // Stream Processing and Clients are subcategories, Development is their parent.
    expect(info).toContain('solutions-catalog: leaderboard reach: Stream Processing=1 (sub), Clients=1 (sub), Development=1 (top); zero-match: none')
    expect(info).toContain('solutions-catalog: 1 doc pages decorated, 0 eligible doc pages without categories')

    const graph = addedFile(result.siteCatalog, 'assets/data/solutions-graph.json')
    expect(graph.coverage).toEqual({
      solutions: {
        leaderboard: {
          categories: {
            'Stream Processing': { pages: 1, level: 'sub' },
            Clients: { pages: 1, level: 'sub' },
            Development: { pages: 1, level: 'top' },
          },
          zeroMatch: [],
        },
      },
      uncategorizedEligiblePages: 0,
      uncategorizedSample: [],
    })
  })

  test('sets the solutions-catalog attribute on every component version', () => {
    for (const component of result.catalog.getComponents()) {
      for (const version of component.versions) {
        const value = version.asciidoc.attributes['solutions-catalog']
        expect(typeof value).toBe('string')
        expect(JSON.parse(value).solutions[0].id).toBe('leaderboard')
      }
    }
  })

  test('warns about the pending relationship instead of using it', () => {
    const info = result.logger.info.mock.calls.map((c) => c[0]).join('\n')
    expect(info).toMatch(/1 pending relationship/)
  })
})

describe('solutions-catalog: playbook settings through Antora', () => {
  // Antora calls a register function with .length 0 with no arguments, so a
  // signature like `({ config = {} } = {})` silently dropped every setting.
  test('min_score and max_related from the playbook entry reach the graph', async () => {
    const result = await run({ viaAntora: true, config: { min_score: 0.9, max_related: 1, network_checks: false } })
    expect(addedFile(result.siteCatalog, 'assets/data/solutions-graph.json').settings).toEqual({ maxRelated: 1, minScore: 0.9 })
  })

  test('without settings, the defaults apply', async () => {
    const result = await run({ viaAntora: true })
    expect(addedFile(result.siteCatalog, 'assets/data/solutions-graph.json').settings).toEqual({ maxRelated: 3, minScore: 0.6 })
  })
})

describe('solutions-catalog: non-solution modules', () => {
  // `examples` holds public tutorial code published as attachments for Product
  // Docs pages. Like ROOT it is not a solution: no validation, no index.adoc
  // requirement, and it never reaches the catalog, nav, or graph.
  function examplesModule ({ withPage = false } = {}) {
    const attachments = [makeAttachment({ module: 'examples', relative: 'quickstart/docker-compose.yml' })]
    const pages = withPage
      ? [makePage({ module: 'examples', relative: 'quickstart.adoc', title: 'Quickstart code', attrs: { 'page-categories': 'Clients' }, html: '<article class="doc"><h1>Quickstart code</h1></article>' })]
      : []
    return { pages, attachments }
  }

  test('examples is a reserved id and a non-solution module', () => {
    expect(collect.RESERVED_IDS).toContain('examples')
    expect(collect.NON_SOLUTION_MODULES).toEqual(['ROOT', 'examples'])
  })

  test('an attachments-only examples module passes every hook untouched', async () => {
    const result = await run({ solutions: [makeSolution('leaderboard'), examplesModule()] })
    const catalog = addedFile(result.siteCatalog, 'solutions.json')
    expect(catalog.solutions.map((s) => s.id)).toEqual(['leaderboard'])
    const graph = addedFile(result.siteCatalog, 'solutions-graph.json')
    expect(graph.edges.some((e) => e.solution === 'examples')).toBe(false)
  })

  test('an examples module with pages but no index.adoc is not validated as a solution', async () => {
    const examples = examplesModule({ withPage: true })
    const result = await run({ solutions: [makeSolution('leaderboard'), examples] })
    const page = examples.pages[0]
    expect(page.out).toBeDefined()
    expect(attr(page, 'page-solution')).toBeUndefined()
    expect(attr(page, 'page-solution-nav')).toBeUndefined()
    expect(attr(page, 'page-related-solutions')).toBeUndefined()
    const nav = json(result.solutions[0].pages[0], 'page-solution-nav')
    expect(nav.steps.map((s) => s.id)).not.toContain('quickstart')
    expect(addedFile(result.siteCatalog, 'solutions.json').solutions.map((s) => s.id)).toEqual(['leaderboard'])
  })

  test('no solution can point at examples as a related solution', async () => {
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-related-solutions': 'examples' } })
    await expect(run({ solutions: [solution, examplesModule()] })).rejects.toThrow(/entry "examples" is not a solution/)
  })

  test('a relationships.yml entry for examples is orphaned, not an edge', async () => {
    const text = 'relationships:\n  - solution: examples\n    doc: streaming:develop:consumer-offsets.adoc\n    status: approved\n'
    const result = await run({ solutions: [makeSolution('leaderboard'), examplesModule()], relationshipsText: text })
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/orphaned, solution "examples"/)
    expect(addedFile(result.siteCatalog, 'solutions-graph.json').edges.some((e) => e.solution === 'examples')).toBe(false)
  })
})

describe('solutions-catalog: idle without a solutions component', () => {
  test('every hook is a no-op', async () => {
    const components = makeComponents().filter((c) => c.name !== 'solutions')
    const result = await run({ solutions: [], landing: null, relationshipsText: null, components })
    expect(result.siteCatalog.addFile).not.toHaveBeenCalled()
    expect(attr(result.docs[0], 'page-related-solutions')).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------

describe('solutions-catalog: structural fatals (contentClassified)', () => {
  test('missing landing page', async () => {
    await expect(run({ landing: null, hooks: ['contentClassified'] })).rejects.toThrow(/landing page ROOT\/pages\/index\.adoc is missing/)
  })

  // `examples` is reserved by being a non-solution module (see the dedicated
  // describe): it never reaches this check, so it is excluded here.
  test.each(collect.RESERVED_IDS.filter((id) => !collect.NON_SOLUTION_MODULES.includes(id)))('reserved module name %s', async (id) => {
    await expect(run({ solutions: [makeSolution(id)], hooks: ['contentClassified'] })).rejects.toThrow(/is reserved/)
  })

  test('module without an overview', async () => {
    const solution = makeSolution('orphan')
    solution.pages = solution.pages.slice(1) // drop index.adoc
    await expect(run({ solutions: [solution], hooks: ['contentClassified'] })).rejects.toThrow(/orphan: module has no pages\/index\.adoc overview/)
  })

  test('runs on pages that have no asciidoc yet (as Antora provides them at contentClassified)', async () => {
    const strip = (solution) => { for (const p of solution.pages) delete p.asciidoc; return solution }
    const landing = makeLanding(); delete landing.asciidoc
    await expect(run({ solutions: [strip(makeSolution('download'))], landing, hooks: ['contentClassified'] })).rejects.toThrow(/download: module name is reserved/)
    const ok = strip(makeSolution('leaderboard'))
    await expect(run({ solutions: [ok], landing, docs: [], hooks: ['contentClassified'] })).resolves.toBeTruthy()
  })

  test('module name that is not a slug', async () => {
    await expect(run({ solutions: [makeSolution('Not_A_Slug')], hooks: ['contentClassified'] })).rejects.toThrow(/lower-case slug/)
  })

  test('relationships.yml that fails the schema', async () => {
    await expect(run({ relationshipsText: RELATIONSHIPS_INVALID_YML, hooks: ['contentClassified'] })).rejects.toThrow(/relationships\.yml\/relationships\/0\/status must be equal to one of the allowed values/)
  })

  test('relationships.yml that is not YAML', async () => {
    await expect(run({ relationshipsText: 'relationships: [\n  - {', hooks: ['contentClassified'] })).rejects.toThrow(/could not be parsed/)
  })

  test('a missing relationships.yml only warns', async () => {
    const result = await run({ relationshipsText: null })
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/relationships\.yml not found/)
  })
})

describe('solutions-catalog: metadata fatals (documentsConverted)', () => {
  const cases = [
    ['missing description', { description: undefined }, /description is required/],
    ['missing version', { 'page-solution-version': undefined }, /page-solution-version is required/],
    ['malformed version', { 'page-solution-version': '1.2.3' }, /must match vX\.Y\.Z/],
    ['bad status', { 'page-solution-status': 'live' }, /page-solution-status must be one of/],
    ['bad download', { 'page-solution-download': 'maybe' }, /page-solution-download must be one of/],
    ['bad platform', { 'page-solution-platforms': 'mainframe' }, /page-solution-platforms contains unknown values: mainframe/],
    ['missing technologies', { 'page-solution-technologies': undefined }, /page-solution-technologies is required/],
    ['missing categories', { 'page-categories': undefined }, /page-categories is required/],
    ['deprecated without superseded-by', { 'page-solution-status': 'deprecated' }, /page-solution-superseded-by is required when status is deprecated/],
    ['overview layout', { 'page-layout': 'default' }, /pages\/index\.adoc must set :page-layout: solution/],
    ['related doc not fully qualified', { 'page-solution-related-docs': 'consumer-offsets.adoc' }, /must be a fully qualified page ID/],
    ['related doc in the component unresolved', { 'page-solution-related-docs': 'solutions:ROOT:nope.adoc' }, /does not resolve to a page/],
    ['related solution unknown', { 'page-solution-related-solutions': 'ghost' }, /page-solution-related-solutions entry "ghost" is not a solution/],
    ['related solution is itself', { 'page-solution-related-solutions': 'leaderboard' }, /must not list the solution itself/],
    ['steps missing', { 'page-solution-steps': undefined }, /page-solution-steps is required/],
    ['steps list index', { 'page-solution-steps': 'index, start-environment, build-leaderboard, verify-end-to-end' }, /must not list index/],
  ]

  test.each(cases)('%s', async (_name, attrs, rx) => {
    const overrides = {}
    for (const [k, v] of Object.entries(attrs)) overrides[k] = v
    const solution = makeSolution('leaderboard', { attrs: overrides, steps: collect.parseList(OVERVIEW_ATTRS['page-solution-steps']) })
    // undefined attrs must actually be absent, not the string "undefined"
    for (const [k, v] of Object.entries(attrs)) if (v === undefined) delete solution.pages[0].asciidoc.attributes[k]
    await expect(run({ solutions: [solution] })).rejects.toThrow(rx)
  })

  test('an unpublished step is fatal', async () => {
    const solution = makeSolution('leaderboard')
    delete solution.pages[1].out
    await expect(run({ solutions: [solution] })).rejects.toThrow(/pages\/start-environment\.adoc is listed in page-solution-steps but is unpublished/)
  })

  test('an unpublished related doc is dropped with a warning', async () => {
    const solution = makeSolution('leaderboard')
    const doc = makeDoc()
    delete doc.out
    const result = await run({ solutions: [solution], docs: [doc] })
    expect(json(solution.pages[0], 'page-solution').relatedDocs).toEqual([])
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/lists streaming:develop:consumer-offsets\.adoc but the page is unpublished/)
  })

  test('an unresolved Product Docs related doc warns by default and is fatal with strict', async () => {
    const solution = () => makeSolution('leaderboard', { attrs: { 'page-solution-related-docs': 'streaming:develop:nope.adoc' } })
    const result = await run({ solutions: [solution()] })
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/leaderboard: page-solution-related-docs entry "streaming:develop:nope\.adoc" does not resolve to a page/)
    await expect(run({ solutions: [solution()], config: { strict: true } })).rejects.toThrow(/streaming:develop:nope\.adoc" does not resolve to a page/)
    await expect(run({ solutions: [solution()], env: { SOLUTIONS_STRICT: 'true' } })).rejects.toThrow(/does not resolve to a page/)
  })

  test.each([
    ['an unknown category', { 'page-categories': 'Clients, Gaming' }, /page-categories contains unknown values: Gaming/],
    ['a category in technologies', { 'page-solution-technologies': 'Go, Schema Registry' }, /page-solution-technologies lists Schema Registry, which is a category; put it in page-categories instead/],
  ])('%s warns by default and is fatal with strict', async (_name, attrs, rx) => {
    const solution = () => makeSolution('leaderboard', { attrs })
    const result = await run({ solutions: [solution()] })
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(rx)
    await expect(run({ solutions: [solution()], config: { strict: true } })).rejects.toThrow(rx)
  })

  test('step layout must be solution-step', async () => {
    const solution = makeSolution('leaderboard')
    solution.pages[1].asciidoc.attributes['page-layout'] = 'default'
    await expect(run({ solutions: [solution] })).rejects.toThrow(/step start-environment must set :page-layout: solution-step/)
  })

  test('duration attributes are retired: no value is an error, and none is required', async () => {
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-duration': '45m' } })
    solution.pages[1].asciidoc.attributes['page-solution-step-duration'] = 'five'
    await expect(run({ solutions: [solution] })).resolves.toBeTruthy()
    await expect(run({ solutions: [makeSolution('leaderboard', { attrs: { 'page-solution-duration': undefined } })] })).resolves.toBeTruthy()
  })

  test('landing layout must be solutions-home', async () => {
    const landing = makeLanding()
    landing.asciidoc.attributes['page-layout'] = 'default'
    await expect(run({ landing })).rejects.toThrow(/ROOT\/pages\/index\.adoc must set :page-layout: solutions-home/)
  })

  test('duplicate relationship pair', async () => {
    const text = RELATIONSHIPS_YML + '\n  - solution: leaderboard\n    doc: streaming:develop:consumer-offsets.adoc\n    status: rejected\n'
    await expect(run({ relationshipsText: text })).rejects.toThrow(/duplicate pair leaderboard <-> streaming:develop:consumer-offsets\.adoc/)
  })

  test('collects every error into one throw', async () => {
    const solution = makeSolution('leaderboard', { attrs: { description: undefined, 'page-solution-version': 'nope' } })
    let message
    try { await run({ solutions: [solution] }) } catch (err) { message = err.message }
    expect(message).toMatch(/2 errors/)
    expect(message).toMatch(/description is required/)
    expect(message).toMatch(/must match vX\.Y\.Z/)
  })
})

describe('solutions-catalog: step bijection', () => {
  test('a listed step with no page is fatal', async () => {
    const solution = makeSolution('leaderboard', { steps: ['start-environment', 'build-leaderboard'] })
    await expect(run({ solutions: [solution] })).rejects.toThrow(/lists "verify-end-to-end" but pages\/verify-end-to-end\.adoc does not exist/)
  })

  test('a page not listed in page-solution-steps is fatal', async () => {
    const solution = makeSolution('leaderboard')
    solution.pages.push(makePage({ module: 'leaderboard', relative: 'extra.adoc', attrs: { 'page-layout': 'solution-step' }, html: STEP_HTML('Extra') }))
    await expect(run({ solutions: [solution] })).rejects.toThrow(/pages\/extra\.adoc exists but is not listed in page-solution-steps/)
  })

  test('a step listed twice is fatal', async () => {
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-steps': 'start-environment, start-environment, build-leaderboard, verify-end-to-end' }, steps: ['start-environment', 'build-leaderboard', 'verify-end-to-end'] })
    await expect(run({ solutions: [solution] })).rejects.toThrow(/lists "start-environment" more than once/)
  })
})

describe('solutions-catalog: section checks on converted HTML', () => {
  test.each(['Architecture', 'Prerequisites'])('published overview without h2 %s', async (missing) => {
    const html = OVERVIEW_HTML('Solution leaderboard', '<a href="_attachments/verification.json">c</a>').replace(`>${missing}</h2>`, '>Something else</h2>')
    const solution = makeSolution('leaderboard', { overviewHtml: html })
    await expect(run({ solutions: [solution] })).rejects.toThrow(new RegExp(`missing an h2 "${missing}"`))
  })

  test('heading text is normalized (case, whitespace, trailing punctuation)', async () => {
    const html = OVERVIEW_HTML('x').replace('>Prerequisites</h2>', '>  PREREQUISITES\n :  </h2>')
    const solution = makeSolution('leaderboard', { overviewHtml: html })
    await expect(run({ solutions: [solution] })).resolves.toBeTruthy()
  })

  test('published step without a Verify section is fatal', async () => {
    const solution = makeSolution('leaderboard', { stepHtml: { 'build-leaderboard': STEP_HTML('b', '<h2 id="check">Check the result</h2>') } })
    await expect(run({ solutions: [solution] })).rejects.toThrow(/published step build-leaderboard needs an h2\/h3 starting with "Verify"/)
  })

  test('a [.solution-verify] block satisfies the step check', async () => {
    const solution = makeSolution('leaderboard', { stepHtml: { 'build-leaderboard': STEP_HTML('b', '<div class="paragraph solution-verify"><p>rpk topic list</p></div>') } })
    await expect(run({ solutions: [solution] })).resolves.toBeTruthy()
  })

  test('an h3 starting with Verify satisfies the step check', async () => {
    const solution = makeSolution('leaderboard', { stepHtml: { 'build-leaderboard': STEP_HTML('b', '<h3 id="v">Verify: leaderboard updates</h3>') } })
    await expect(run({ solutions: [solution] })).resolves.toBeTruthy()
  })

  test('draft solutions skip the section checks', async () => {
    const solution = makeSolution('leaderboard', {
      attrs: { 'page-solution-status': 'draft' },
      overviewHtml: '<article class="doc"><h1>x</h1></article>',
      stepHtml: { 'build-leaderboard': STEP_HTML('b', '') },
    })
    await expect(run({ solutions: [solution], config: { include_drafts: true } })).resolves.toBeTruthy()
  })

  test('a link to a missing attachment is fatal', async () => {
    const solution = makeSolution('leaderboard', { overviewHtml: OVERVIEW_HTML('x', '<a href="_attachments/missing.env">env</a>') })
    await expect(run({ solutions: [solution] })).rejects.toThrow(/index\.adoc links to attachment "missing\.env" which does not exist/)
  })

  test('a relative attachment link from a step resolves against the step URL', async () => {
    // /solutions/leaderboard/build-leaderboard/ + ../_attachments/f -> /solutions/leaderboard/_attachments/f
    const ok = makeSolution('leaderboard', { stepHtml: { 'build-leaderboard': STEP_HTML('b') .replace('</article>', '<a href="../_attachments/verification.json">c</a></article>') } })
    await expect(run({ solutions: [ok] })).resolves.toBeTruthy()
    const bad = makeSolution('leaderboard', { stepHtml: { 'build-leaderboard': STEP_HTML('b').replace('</article>', '<a href="../_attachments/nope.yml">c</a></article>') } })
    await expect(run({ solutions: [bad] })).rejects.toThrow(/build-leaderboard\.adoc links to attachment "nope\.yml" which does not exist/)
  })

  test('links to another module\'s or component\'s attachments, or off-site, are not checked', async () => {
    const extra = '<a href="/solutions/other-solution/_attachments/theirs.yml">a</a>' +
      '<a href="../../streaming/26.2/get-started/_attachments/docker-compose/redpanda.yml">b</a>' +
      '<a href="https://example.com/solutions/leaderboard/_attachments/external.yml">c</a>' +
      '<a href="../examples/_attachments/quickstart/docker-compose.yml">d</a>'
    const solution = makeSolution('leaderboard', { overviewHtml: OVERVIEW_HTML('x', extra) })
    await expect(run({ solutions: [solution] })).resolves.toBeTruthy()
  })

  test('attachmentPrefixOf and attachmentLinkTargets', () => {
    expect(validate.attachmentPrefixOf('/solutions/leaderboard/')).toBe('/solutions/leaderboard/_attachments/')
    const html = '<a href="../_attachments/a%20b.yml">1</a><a href="/solutions/leaderboard/_attachments/c.yml#x">2</a><a href="/solutions/zzz/_attachments/d.yml">3</a><a href="mailto:x@y">4</a>'
    expect(validate.attachmentLinkTargets(html, { pageUrl: '/solutions/leaderboard/step/', attachmentPrefix: '/solutions/leaderboard/_attachments/' })).toEqual(['a b.yml', 'c.yml'])
    expect(validate.attachmentLinkTargets(html, {})).toEqual([])
  })
})

describe('solutions-catalog: Take it to production', () => {
  const warningsOf = (result) => result.logger.warn.mock.calls.map((c) => c[0]).join('\n')
  const NOTE = (link = '<a href="../take-to-production/#prod-security" class="xref page">Take it to production: security</a>') =>
    '<h2 id="in-production">In production</h2><div class="openblock production-note"><div class="title">In production</div>' +
    `<div class="content"><div class="paragraph"><p>Turn on SASL. For the full picture, see ${link}.</p></div></div></div>`

  test('the overview and the last step no longer need a Production considerations section', async () => {
    await expect(run()).resolves.toBeTruthy()
    expect(validate.REQUIRED_OVERVIEW_H2).toEqual(['architecture', 'prerequisites'])
  })

  test('the production page is not a step and needs no place in page-solution-steps', async () => {
    const result = await run()
    const record = json(result.solutions[0].pages[0], 'page-solution')
    expect(record.steps.map((s) => s.id)).toEqual(['start-environment', 'build-leaderboard', 'verify-end-to-end'])
    expect(record.production).toEqual({ title: 'Take it to production', url: '/solutions/leaderboard/take-to-production/' })
    const collected = collect.collectSolutions(result.catalog)
    expect(collected.solutions[0].production.src.relative).toBe('take-to-production.adoc')
    expect(collected.solutions[0].steps.map((s) => s.id)).not.toContain('take-to-production')
  })

  test('listing the production page in page-solution-steps is fatal', async () => {
    const solution = makeSolution('leaderboard', {
      attrs: { 'page-solution-steps': 'start-environment, build-leaderboard, verify-end-to-end, take-to-production' },
      steps: ['start-environment', 'build-leaderboard', 'verify-end-to-end'],
    })
    await expect(run({ solutions: [solution] })).rejects.toThrow(/page-solution-steps must not list take-to-production/)
  })

  test('a published solution without the production page is fatal', async () => {
    const solution = makeSolution('leaderboard', { production: false })
    await expect(run({ solutions: [solution] })).rejects.toThrow(/pages\/take-to-production\.adoc is missing/)
  })

  test('the production page must set its layout', async () => {
    const solution = makeSolution('leaderboard')
    solution.pages[solution.pages.length - 1].asciidoc.attributes['page-layout'] = 'solution-step'
    await expect(run({ solutions: [solution] })).rejects.toThrow(/take-to-production\.adoc must set :page-layout: solution-production \(found "solution-step"\)/)
  })

  test('a page with the production layout under another name is fatal', async () => {
    const solution = makeSolution('leaderboard', { production: false })
    solution.pages.push(makePage({ module: 'leaderboard', relative: 'production.adoc', attrs: { 'page-layout': 'solution-production' }, html: PRODUCTION_PAGE_HTML() }))
    await expect(run({ solutions: [solution] })).rejects.toThrow(/pages\/production\.adoc sets :page-layout: solution-production; the production page must be pages\/take-to-production\.adoc/)
  })

  test('fewer than five prod- topics is fatal once published', async () => {
    const solution = makeSolution('leaderboard', { productionHtml: PRODUCTION_PAGE_HTML(PRODUCTION_TOPICS.slice(0, 4)) })
    await expect(run({ solutions: [solution] })).rejects.toThrow(/take-to-production\.adoc has 4 production topics \(h2 with an id starting prod-\); it needs at least 5/)
  })

  test('productionPageTopics counts h2 sections whose id starts with prod-', () => {
    const html = '<h2 id="prod-a">A</h2><div><h2 id="prod-b">B</h2></div><h2 id="related">Related</h2><h3 id="prod-c">not a topic</h3>'
    expect(validate.productionPageTopics(html)).toEqual(['a', 'b'])
    expect(validate.productionPageTopics('<h2>Verify</h2>')).toEqual([])
  })

  test('without the .sect1 wrapper the h3s up to the next h2 count', () => {
    const html = '<h2>Production considerations</h2><h3>a</h3><div><h3>b</h3></div><h2>Clean up</h2><h3>not a topic</h3>'
    expect(validate.productionTopics(html)).toEqual(['a', 'b'])
    expect(validate.productionTopics('<h2>Verify</h2>')).toBeNull()
  })

  test('a draft gets warnings, and the build goes on', async () => {
    const draft = makeSolution('sandbox', {
      attrs: { 'page-solution-status': 'draft' },
      production: false,
      stepHtml: { 'build-leaderboard': STEP_HTML('b', NOTE('nowhere')) },
    })
    const result = await run({ solutions: [makeSolution('live'), draft], config: { include_drafts: true } })
    expect(warningsOf(result)).toMatch(/sandbox: pages\/take-to-production\.adoc is missing/)
    expect(warningsOf(result)).toMatch(/sandbox: build-leaderboard\.adoc has 1 \[\.production-note\] block with no link to its topic on take-to-production\.adoc/)
  })

  test('a production note must link to its topic', async () => {
    const linked = makeSolution('leaderboard', { stepHtml: { 'build-leaderboard': STEP_HTML('b', NOTE() + '<h2 id="verify">Verify</h2>') } })
    await expect(run({ solutions: [linked] })).resolves.toBeTruthy()
    const unlinked = makeSolution('leaderboard', { stepHtml: { 'build-leaderboard': STEP_HTML('b', NOTE('the last step') + '<h2 id="verify">Verify</h2>') } })
    await expect(run({ solutions: [unlinked] })).rejects.toThrow(/build-leaderboard\.adoc has 1 \[\.production-note\] block with no link/)
  })

  test('an h2 Production considerations anywhere is a warning pointing at the production page', async () => {
    const solution = makeSolution('leaderboard', {
      overviewHtml: OVERVIEW_HTML('x', PRODUCTION_SECTION()),
      stepHtml: {
        'build-leaderboard': STEP_HTML('b') + PRODUCTION_SECTION(),
        'verify-end-to-end': LAST_STEP_HTML('v', PRODUCTION_SECTION()),
      },
      productionHtml: PRODUCTION_PAGE_HTML().replace('</article>', PRODUCTION_SECTION() + '</article>'),
    })
    const result = await run({ solutions: [solution] })
    for (const pageId of ['index', 'build-leaderboard', 'verify-end-to-end', 'take-to-production']) {
      expect(warningsOf(result)).toContain(`leaderboard: ${pageId}.adoc has an h2 "Production considerations"; the production topics belong on take-to-production.adoc, as h2 sections`)
    }
  })

  test('the production page gets the solution attributes, and sits after the last step', async () => {
    const result = await run()
    const pages = result.solutions[0].pages
    const production = pages[pages.length - 1]
    const last = pages[pages.length - 2]
    expect(json(production, 'page-solution').id).toBe('leaderboard')
    expect(json(production, 'page-solution-nav')).toEqual(json(pages[0], 'page-solution-nav'))
    expect(json(production, 'page-solution-nav').production).toEqual({ title: 'Take it to production', url: '/solutions/leaderboard/take-to-production/' })
    expect(attr(production, 'page-solution-step-count')).toBe('3')
    expect(attr(production, 'page-solution-id')).toBe('leaderboard')
    expect(attr(production, 'page-solution-step-id')).toBeUndefined()
    expect(attr(production, 'page-solution-step-index')).toBeUndefined()
    expect(attr(production, 'page-solution-prev-url')).toBe('/solutions/leaderboard/verify-end-to-end/')
    expect(attr(production, 'page-solution-prev-title')).toBe('Step verify-end-to-end')
    expect(attr(production, 'page-solution-next-url')).toBeUndefined()
    expect(attr(last, 'page-solution-next-url')).toBe('/solutions/leaderboard/take-to-production/')
    expect(attr(last, 'page-solution-next-title')).toBe('Take it to production')
    // It keeps its own description.
    expect(attr(production, 'description')).toBe('What to change before production.')
  })

  test('without a production page the last step has no next and nav.production is null', async () => {
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' }, production: false })
    await run({ solutions: [makeSolution('live'), draft], config: { include_drafts: true } })
    const last = draft.pages[draft.pages.length - 1]
    expect(attr(last, 'page-solution-next-url')).toBeUndefined()
    expect(json(last, 'page-solution').production).toBeNull()
    expect(json(last, 'page-solution-nav').production).toBeNull()
  })

  test('the production page is a draft\'s page too, and is unpublished with it', async () => {
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' } })
    delete draft.pages[0].asciidoc.attributes['page-solution-related-docs']
    await run({ solutions: [makeSolution('live'), draft] })
    expect(draft.pages[draft.pages.length - 1].src.relative).toBe('take-to-production.adoc')
    expect(draft.pages[draft.pages.length - 1].out).toBeUndefined()
  })

  test('take-to-production is a reserved module name', () => {
    expect(collect.RESERVED_IDS).toContain('take-to-production')
    expect(collect.LAYOUTS.production).toBe('solution-production')
  })

  test('the production page is an umbrella layout, so it never gets recommendations', () => {
    expect(extension.UMBRELLA_LAYOUTS).toContain('solution-production')
  })
})

// ---------------------------------------------------------------------------

describe('solutions-catalog: status handling', () => {
  test('drafts are unpublished by default', async () => {
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft', 'page-solution-related-docs': undefined } })
    delete draft.pages[0].asciidoc.attributes['page-solution-related-docs']
    const result = await run({ solutions: [makeSolution('leaderboard'), draft] })
    for (const page of draft.pages) expect(page.out).toBeUndefined()
    expect(result.siteCatalog.unpublishedPages).toEqual(expect.arrayContaining(['/solutions/sandbox/', '/solutions/sandbox/start-environment/']))
    const catalog = addedFile(result.siteCatalog, 'solutions.json')
    expect(catalog.solutions.map((s) => s.id)).toEqual(['leaderboard'])
    const graph = addedFile(result.siteCatalog, 'solutions-graph.json')
    expect(graph.edges.some((e) => e.solution === 'sandbox')).toBe(false)
    expect(attr(draft.pages[0], 'page-solution')).toBeUndefined()
    expect(json(result.docs[0], 'page-related-solutions').map((r) => r.id)).toEqual(['leaderboard'])
    expect(JSON.parse(result.catalog.getComponent('home').versions[0].asciidoc.attributes['solutions-catalog']).solutions.map((s) => s.id)).toEqual(['leaderboard'])
  })

  test.each([
    ['config include_drafts', { config: { include_drafts: true } }],
    ['env SOLUTIONS_INCLUDE_DRAFTS', { env: { SOLUTIONS_INCLUDE_DRAFTS: 'true' } }],
  ])('drafts build with %s and are first-class everywhere, keeping status draft', async (_name, options) => {
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' } })
    const result = await run({ solutions: [draft], ...options })
    for (const page of draft.pages) expect(page.out).toBeDefined()
    expect(result.siteCatalog.unpublishedPages).toEqual([])

    // page-solution and nav on the draft's own pages
    const record = json(draft.pages[0], 'page-solution')
    expect(record.status).toBe('draft')
    expect(record.draft).toBe(true)
    expect(attr(draft.pages[0], 'page-solution-status')).toBe('draft')
    expect(json(draft.pages[1], 'page-solution-nav').steps).toHaveLength(3)

    // catalog JSON and component attribute
    const catalog = addedFile(result.siteCatalog, 'solutions.json')
    expect(catalog.solutions.map((s) => [s.id, s.status, s.draft])).toEqual([['sandbox', 'draft', true]])
    // Empty because a one-solution catalog has nothing to narrow, not
    // because drafts are treated differently: they are counted like any other.
    expect(catalog.facets.platforms).toEqual([])
    const attrCatalog = JSON.parse(result.catalog.getComponent('home').versions[0].asciidoc.attributes['solutions-catalog'])
    expect(attrCatalog.solutions[0].id).toBe('sandbox')

    // recommendations and graph
    expect(json(result.docs[0], 'page-related-solutions')[0]).toMatchObject({ id: 'sandbox', provenance: 'explicit' })
    const graph = addedFile(result.siteCatalog, 'solutions-graph.json')
    expect(graph.edges[0]).toMatchObject({ solution: 'sandbox', shown: true, rank: 1 })

    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/building 1 draft solution/)
  })

  test('an included draft can be a related solution and a featured one', async () => {
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft', 'page-solution-featured': '' } })
    const live = makeSolution('leaderboard', { attrs: { 'page-solution-featured': 'false', 'page-solution-related-solutions': 'sandbox' } })
    const result = await run({ solutions: [live, draft], config: { include_drafts: true } })
    expect(json(live.pages[0], 'page-solution').relatedSolutions.map((s) => s.id)).toEqual(['sandbox'])
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).not.toMatch(/no published solution is featured/)
  })

  test('published records carry draft: false', async () => {
    const result = await run()
    expect(json(result.solutions[0].pages[0], 'page-solution').draft).toBe(false)
    expect(addedFile(result.siteCatalog, 'solutions.json').solutions[0].draft).toBe(false)
  })

  test('deprecated solutions publish, appear in the catalog, and are excluded from recommendations', async () => {
    const old = makeSolution('old-way', { attrs: { 'page-solution-status': 'deprecated', 'page-solution-superseded-by': 'leaderboard' } })
    const result = await run({ solutions: [makeSolution('leaderboard'), old] })
    expect(old.pages[0].out).toBeDefined()
    const catalog = addedFile(result.siteCatalog, 'solutions.json')
    expect(catalog.solutions.find((s) => s.id === 'old-way')).toMatchObject({ status: 'deprecated', supersededBy: 'leaderboard' })
    const recs = json(result.docs[0], 'page-related-solutions')
    expect(recs.map((r) => r.id)).toEqual(['leaderboard'])
    const edge = addedFile(result.siteCatalog, 'solutions-graph.json').edges.find((e) => e.solution === 'old-way')
    expect(edge.shown).toBe(false)
    expect(edge.reason).toMatch(/status is deprecated/)
  })

  test('warns when no published solution is featured, and omits page-solution-featured', async () => {
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-featured': 'false' } })
    const result = await run({ solutions: [solution] })
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/no published solution is featured/)
    for (const page of solution.pages) expect(attr(page, 'page-solution-featured')).toBeUndefined()
    expect(json(solution.pages[0], 'page-solution').featured).toBe(false)
  })

  test('drafts take their attachments, images, and aliases with them, and the list survives a reset', async () => {
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' } })
    delete draft.pages[0].asciidoc.attributes['page-solution-related-docs']
    const alias = makeAlias({ module: 'sandbox', relative: 'old-name.adoc', target: draft.pages[0] })
    const image = { src: { component: 'solutions', version: '', module: 'sandbox', relative: 'arch.svg', family: 'image' }, out: { path: 'x' }, pub: { url: '/solutions/sandbox/_images/arch.svg' } }
    draft.attachments.push(alias, image)
    const result = await run({
      solutions: [makeSolution('leaderboard'), draft],
      // unpublish-pages registered after us would do exactly this
      beforeNavigationBuilt: (siteCatalog) => { siteCatalog.unpublishedPages = [] },
    })
    for (const file of [...draft.pages, ...draft.attachments]) expect(file.out).toBeUndefined()
    expect(result.siteCatalog.unpublishedPages).toEqual(expect.arrayContaining(['/solutions/sandbox/', '/solutions/sandbox/start-environment/', '/solutions/sandbox/old-name/']))
    expect(new Set(result.siteCatalog.unpublishedPages).size).toBe(result.siteCatalog.unpublishedPages.length)
    // attachments and images are files, not pages: not in the unpublished URL list
    expect(result.siteCatalog.unpublishedPages).not.toContain('/solutions/sandbox/_attachments/verification.json')
    // a live solution's files are untouched
    for (const file of result.solutions[0].attachments) expect(file.out).toBeDefined()
  })

  test('archive-attachments skips a draft\'s unpublished attachments instead of crashing the build', async () => {
    // Regression: with drafts off, solutions-catalog deletes `out` from every
    // file of a draft module, and archive-attachments (beforePublish) read
    // `attachment.out.path` on each one and threw a TypeError.
    const archiveAttachments = require('../../extensions/archive-attachments')
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' } })
    delete draft.pages[0].asciidoc.attributes['page-solution-related-docs']
    const live = makeSolution('leaderboard')
    for (const a of [...live.attachments, ...draft.attachments]) if (!a.contents) a.contents = Buffer.from('services: {}\n')
    const result = await run({ solutions: [live, draft] })
    for (const file of draft.attachments) expect(file.out).toBeUndefined()

    const handlers = {}
    const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }
    archiveAttachments.register.call(
      { getLogger: () => logger, on: (event, handler) => { handlers[event] = handler } },
      { config: { data: { archives: [{ component: 'solutions', output_archive: 'solutions.tar.gz', file_patterns: ['**/_attachments/**'] }] } } }
    )
    const siteCatalog = { addFile: jest.fn() }
    await expect(handlers.beforePublish({ contentCatalog: result.catalog, siteCatalog })).resolves.toBeUndefined()
    expect(logger.error).not.toHaveBeenCalled()
    const archives = siteCatalog.addFile.mock.calls.map(([f]) => f.out.path)
    expect(archives).toContain('solutions.tar.gz')

    // The archive holds the live solution's files and none of the draft's.
    const tar = require('tar')
    const os = require('os')
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sol-archive-'))
    try {
      const buf = siteCatalog.addFile.mock.calls.find(([f]) => f.out.path === 'solutions.tar.gz')[0].contents
      const file = path.join(dir, 'a.tar.gz')
      fs.writeFileSync(file, buf)
      const entries = []
      await tar.t({ file, onentry: (e) => entries.push(e.path) })
      expect(entries.join('\n')).toMatch(/verification\.json/)
      expect(entries.join('\n')).not.toMatch(/sandbox/)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  test('ensureUnpublished is idempotent and tolerates a missing array', () => {
    const siteCatalog = {}
    extension.ensureUnpublished(siteCatalog, ['/a/', '/b/'])
    extension.ensureUnpublished(siteCatalog, ['/b/', '/c/'])
    expect(siteCatalog.unpublishedPages).toEqual(['/a/', '/b/', '/c/'])
    extension.ensureUnpublished(siteCatalog, [])
    expect(siteCatalog.unpublishedPages).toEqual(['/a/', '/b/', '/c/'])
  })
})

// ---------------------------------------------------------------------------

describe('solutions-catalog: recommendation ranking', () => {
  // One doc, three solutions with different signals.
  const REL = [
    'relationships:',
    '  - solution: approved-one',
    '    doc: streaming:develop:consumer-offsets.adoc',
    '    status: approved',
    '    source: editor',
    '    confidence: 0.95',
    '    reason: editor said so',
  ].join('\n')

  test('explicit > editor-approved > category', async () => {
    const explicit = makeSolution('explicit-one', { attrs: { 'page-categories': 'rpk' } })
    const approved = makeSolution('approved-one', { attrs: { 'page-categories': 'rpk', 'page-solution-related-docs': undefined } })
    delete approved.pages[0].asciidoc.attributes['page-solution-related-docs']
    const category = makeSolution('category-one', { attrs: { 'page-solution-related-docs': undefined } })
    delete category.pages[0].asciidoc.attributes['page-solution-related-docs']

    const result = await run({ solutions: [category, approved, explicit], relationshipsText: REL })
    const recs = json(result.docs[0], 'page-related-solutions')
    expect(recs.map((r) => [r.id, r.provenance, r.score])).toEqual([
      ['explicit-one', 'explicit', 1],
      ['approved-one', 'editor-approved', 0.95],
      ['category-one', 'category', 0.7],
    ])
    expect(recs[1].reason).toMatch(/editor said so/)
    expect(recs[2].reason).toBe('shares categories Stream Processing, Clients (and the parent category Development)')
  })

  test('approved score has a 0.9 floor', () => {
    const { related } = relationships.computeRelatedSolutions({
      docs: [{ key: 'd', url: '/d/', categories: [], deployment: '' }],
      solutions: [{ id: 's', title: 'S', url: '/s/', status: 'published', featured: false, categories: [], platforms: ['self-managed'], technologies: [], relatedDocKeys: new Set() }],
      relationships: [{ solutionId: 's', docKey: 'd', status: 'approved', confidence: 0.4, reason: '' }],
      categoryMap: null,
    })
    expect(related.get('d')[0].score).toBe(0.9)
  })

  test('parent-only overlap stays below the threshold and is never shown', async () => {
    const doc = makeDoc({ attrs: { 'page-categories': 'Development' } })
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-related-docs': undefined } })
    delete solution.pages[0].asciidoc.attributes['page-solution-related-docs']
    const result = await run({ solutions: [solution], docs: [doc], relationshipsText: 'relationships: []' })
    expect(attr(doc, 'page-related-solutions')).toBeUndefined()
    const [edge] = addedFile(result.siteCatalog, 'solutions-graph.json').edges
    expect(edge).toMatchObject({ provenance: 'category', score: 0.1, shown: false })
    expect(edge.reason).toMatch(/below 0\.6/)
  })

  test('one shared subcategory is not enough; two are', async () => {
    const one = makeDoc({ relative: 'one.adoc', attrs: { 'page-categories': 'Clients' } })
    const two = makeDoc({ relative: 'two.adoc', attrs: { 'page-categories': 'Clients, Stream Processing' } })
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-related-docs': undefined } })
    delete solution.pages[0].asciidoc.attributes['page-solution-related-docs']
    const result = await run({ solutions: [solution], docs: [one, two], relationshipsText: 'relationships: []' })
    // Clients (0.3) + parent Development (0.1) = 0.4: hidden
    expect(attr(one, 'page-related-solutions')).toBeUndefined()
    const hidden = addedFile(result.siteCatalog, 'solutions-graph.json').edges.find((e) => e.doc.endsWith('one.adoc'))
    expect(hidden).toMatchObject({ provenance: 'category', score: 0.4, shown: false })
    // two subcategories (0.6) + parent (0.1) = 0.7: shown
    expect(json(two, 'page-related-solutions')[0]).toMatchObject({ provenance: 'category', score: 0.7 })
  })

  test('leaves score 0.3, parents with children 0.1 and capped, total capped at 0.85', () => {
    const map = createCategoryMap([
      { category: 'P', subcategories: [{ category: 'a' }, { category: 'b' }] },
      { category: 'Q', subcategories: [{ category: 'c' }] },
      { category: 'R', subcategories: [{ category: 'd' }] },
      { category: 'Leaf' },
    ])
    const score = (cats) => relationships.categoryScore(cats, cats, map).score
    expect(score(['a', 'b', 'c', 'd', 'P'])).toBe(0.85)
    // three shared parents still add only 0.1
    expect(score(['a', 'P', 'Q', 'R'])).toBe(0.4)
    expect(score(['P', 'Q', 'R'])).toBe(0.1)
    // a top-level category with no subcategories is a leaf, worth a full 0.3
    expect(score(['Leaf'])).toBe(0.3)
    expect(score(['Leaf', 'a'])).toBe(0.6)
    expect(relationships.categoryScore(['Leaf'], ['Leaf'], map).sharedLeaves).toEqual(['Leaf'])
    expect(relationships.categoryScore(['P'], ['P'], map).sharedParents).toEqual(['P'])
    // with no map every match counts as specific
    expect(relationships.categoryScore(['x', 'y'], ['x', 'y'], null).score).toBe(0.6)
    expect(relationships.DEFAULT_MIN_SCORE).toBe(0.6)
  })

  test('a childless top-level category reaches its pages (two leaves clear the threshold)', async () => {
    // Schema Registry and rpk are top-level with no subcategories: two of them
    // are two leaves, 0.3 + 0.3, with no parent involved at all.
    const solution = makeSolution('registry-migration', { attrs: { 'page-categories': 'Schema Registry, rpk', 'page-solution-related-docs': undefined } })
    delete solution.pages[0].asciidoc.attributes['page-solution-related-docs']
    const both = makeDoc({ relative: 'schema-reg/both.adoc', attrs: { 'page-categories': 'Schema Registry, rpk' } })
    const alone = makeDoc({ relative: 'schema-reg/alone.adoc', attrs: { 'page-categories': 'Schema Registry' } })
    const result = await run({ solutions: [solution], docs: [both, alone], relationshipsText: 'relationships: []' })

    const shown = json(both, 'page-related-solutions')[0]
    expect(shown).toMatchObject({ id: 'registry-migration', provenance: 'category', score: 0.6 })
    expect(shown.reason).toBe('shares categories Schema Registry, rpk')

    // one leaf on its own is still too weak
    expect(attr(alone, 'page-related-solutions')).toBeUndefined()
    const hidden = addedFile(result.siteCatalog, 'solutions-graph.json').edges.find((e) => e.doc.endsWith('alone.adoc'))
    expect(hidden).toMatchObject({ provenance: 'category', score: 0.3, shown: false })
    expect(hidden.reason).toMatch(/^shares categories Schema Registry; hidden: score 0\.3 below 0\.6$/)
  })

  test('a childless top-level category plus a subcategory also shows', async () => {
    // Schema Registry (leaf) + Clients (leaf) + the auto-added parent
    // Development (0.1) = 0.7.
    const solution = makeSolution('registry-migration', { attrs: { 'page-categories': 'Schema Registry, Clients', 'page-solution-related-docs': undefined } })
    delete solution.pages[0].asciidoc.attributes['page-solution-related-docs']
    const doc = makeDoc({ attrs: { 'page-categories': 'Schema Registry, Clients' } })
    await run({ solutions: [solution], docs: [doc], relationshipsText: 'relationships: []' })
    const rec = json(doc, 'page-related-solutions')[0]
    expect(rec.score).toBe(0.7)
    expect(rec.reason).toBe('shares categories Schema Registry, Clients (and the parent category Development)')
  })

  test('sharing only parents with children stays hidden however many there are', async () => {
    // Solution and doc sit in the same two areas but name different children,
    // so only the auto-added parents overlap: 0.1 total.
    const solution = makeSolution('leaderboard', { attrs: { 'page-categories': 'Clients, Pipelines', 'page-solution-related-docs': undefined } })
    delete solution.pages[0].asciidoc.attributes['page-solution-related-docs']
    const doc = makeDoc({ attrs: { 'page-categories': 'Stream Processing, Connectors' } })
    const result = await run({ solutions: [solution], docs: [doc], relationshipsText: 'relationships: []' })
    expect(attr(doc, 'page-related-solutions')).toBeUndefined()
    const [edge] = addedFile(result.siteCatalog, 'solutions-graph.json').edges
    expect(edge).toMatchObject({ provenance: 'category', score: 0.1, shown: false })
    expect(edge.reason).toBe('shares only the parent categories Development, Redpanda Connect; hidden: score 0.1 below 0.6')
  })

  test('shows at most max_related, in deterministic order', async () => {
    const solutions = ['alpha', 'bravo', 'charlie', 'delta'].map((id) => {
      const s = makeSolution(id, { attrs: { 'page-solution-featured': 'false', 'page-git-modified-date': '2026-01-01' } })
      delete s.pages[0].asciidoc.attributes['page-solution-related-docs']
      return s
    })
    const result = await run({ solutions, relationshipsText: 'relationships: []' })
    const recs = json(result.docs[0], 'page-related-solutions')
    // equal score, none featured, equal dates: title asc decides
    expect(recs.map((r) => r.id)).toEqual(['alpha', 'bravo', 'charlie'])
    const edges = addedFile(result.siteCatalog, 'solutions-graph.json').edges
    const delta = edges.find((e) => e.solution === 'delta')
    expect(delta.shown).toBe(false)
    expect(delta.reason).toMatch(/rank 4 exceeds max_related 3/)
    expect(edges.filter((e) => e.shown).map((e) => e.rank)).toEqual([1, 2, 3])
  })

  test('max_related is configurable', async () => {
    const solutions = ['alpha', 'bravo'].map((id) => {
      const s = makeSolution(id)
      delete s.pages[0].asciidoc.attributes['page-solution-related-docs']
      return s
    })
    const result = await run({ solutions, relationshipsText: 'relationships: []', config: { max_related: 1 } })
    expect(json(result.docs[0], 'page-related-solutions')).toHaveLength(1)
  })

  test('tie-breaks: score, then featured, then lastModified desc, then title asc', async () => {
    const mk = (id, attrs) => {
      const s = makeSolution(id, { attrs })
      delete s.pages[0].asciidoc.attributes['page-solution-related-docs']
      return s
    }
    const solutions = [
      mk('zulu', { 'page-solution-featured': 'false', 'page-git-modified-date': '2026-03-01' }),
      mk('yankee', { 'page-solution-featured': 'false', 'page-git-modified-date': '2026-03-01' }),
      mk('xray', { 'page-solution-featured': 'false', 'page-git-modified-date': '2026-05-01' }),
      mk('whiskey', { 'page-solution-featured': 'true', 'page-git-modified-date': '2025-01-01' }),
    ]
    const result = await run({ solutions, relationshipsText: 'relationships: []', config: { max_related: 10 } })
    const recs = json(result.docs[0], 'page-related-solutions')
    // whiskey: featured. xray: newest. yankee before zulu: title asc.
    expect(recs.map((r) => r.id)).toEqual(['whiskey', 'xray', 'yankee', 'zulu'])
  })

  test('rejected relationships suppress the edge and keep it in the graph with shown:false', async () => {
    const solution = makeSolution('leaderboard')
    delete solution.pages[0].asciidoc.attributes['page-solution-related-docs']
    const text = 'relationships:\n  - solution: leaderboard\n    doc: streaming:develop:consumer-offsets.adoc\n    status: rejected\n    reason: not really related\n'
    const result = await run({ solutions: [solution], relationshipsText: text })
    expect(attr(result.docs[0], 'page-related-solutions')).toBeUndefined()
    const [edge] = addedFile(result.siteCatalog, 'solutions-graph.json').edges
    expect(edge).toMatchObject({ provenance: 'rejected', shown: false, rank: null })
    // The entry's own reason is editorial and stays out of the public graph.
    expect(edge.reason).toBe('rejected in relationships.yml')
  })

  test('rejected beats explicit in both directions and warns', async () => {
    const text = 'relationships:\n  - solution: leaderboard\n    doc: streaming:develop:consumer-offsets.adoc\n    status: rejected\n    reason: wrong page\n'
    const result = await run({ relationshipsText: text })
    expect(attr(result.docs[0], 'page-related-solutions')).toBeUndefined()
    expect(json(result.solutions[0].pages[0], 'page-solution').relatedDocs).toEqual([])
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/leaderboard: page-solution-related-docs lists streaming:develop:consumer-offsets\.adoc but relationships\.yml rejects the pair/)
    const [edge] = addedFile(result.siteCatalog, 'solutions-graph.json').edges
    expect(edge).toMatchObject({ provenance: 'rejected', shown: false })
  })

  test('pending relationships are ignored entirely', async () => {
    const solution = makeSolution('leaderboard', { attrs: { 'page-categories': 'rpk' } })
    delete solution.pages[0].asciidoc.attributes['page-solution-related-docs']
    const text = 'relationships:\n  - solution: leaderboard\n    doc: streaming:develop:consumer-offsets.adoc\n    status: pending\n    source: ml\n    confidence: 0.99\n'
    const result = await run({ solutions: [solution], relationshipsText: text })
    expect(attr(result.docs[0], 'page-related-solutions')).toBeUndefined()
    expect(addedFile(result.siteCatalog, 'solutions-graph.json').edges).toEqual([])
  })

  test('orphaned relationships warn and are dropped', async () => {
    const text = 'relationships:\n  - solution: ghost\n    doc: streaming:develop:consumer-offsets.adoc\n    status: approved\n  - solution: leaderboard\n    doc: streaming:develop:missing.adoc\n    status: approved\n'
    const result = await run({ relationshipsText: text })
    const warnings = result.logger.warn.mock.calls.map((c) => c[0]).join('\n')
    expect(warnings).toMatch(/orphaned, solution "ghost"/)
    expect(warnings).toMatch(/orphaned, doc "streaming:develop:missing\.adoc"/)
  })
})

describe('solutions-catalog: platform filter', () => {
  test('applies to category edges only', async () => {
    const cloudDoc = makeDoc({ component: 'cloud', version: '', module: 'develop', relative: 'cloud-page.adoc', attrs: { 'page-cloud': true } })
    const cloudVersion = { version: '', asciidoc: { attributes: {} } }
    const components = makeComponents([{ name: 'cloud', title: 'Cloud', latest: cloudVersion, versions: [cloudVersion] }])

    const selfManagedOnly = makeSolution('sm-category', { attrs: { 'page-solution-platforms': 'self-managed' } })
    delete selfManagedOnly.pages[0].asciidoc.attributes['page-solution-related-docs']
    const selfManagedExplicit = makeSolution('sm-explicit', { attrs: { 'page-solution-platforms': 'self-managed', 'page-solution-related-docs': 'cloud:develop:cloud-page.adoc', 'page-categories': 'rpk' } })
    const both = makeSolution('both', { attrs: { 'page-solution-related-docs': undefined } })
    delete both.pages[0].asciidoc.attributes['page-solution-related-docs']

    const result = await run({ solutions: [selfManagedOnly, selfManagedExplicit, both], docs: [cloudDoc], components, relationshipsText: 'relationships: []' })
    const recs = json(cloudDoc, 'page-related-solutions')
    expect(recs.map((r) => r.id)).toEqual(['sm-explicit', 'both'])
    const hidden = addedFile(result.siteCatalog, 'solutions-graph.json').edges.find((e) => e.solution === 'sm-category')
    expect(hidden.shown).toBe(false)
    expect(hidden.reason).toMatch(/Redpanda Cloud page, solution platforms self-managed/)
  })

  test('Kubernetes docs need a Kubernetes path, Linux and Docker docs need self-managed; unmarked docs match everything', () => {
    expect(relationships.platformCompatible('Kubernetes', ['cloud'])).toBe(false)
    // A Kubernetes page needs a solution with its own Kubernetes path; Self-Managed alone is not enough.
    expect(relationships.platformCompatible('Kubernetes', ['self-managed'])).toBe(false)
    expect(relationships.platformCompatible('Kubernetes', ['self-managed', 'kubernetes'])).toBe(true)
    expect(relationships.platformCompatible('Linux', ['self-managed'])).toBe(true)
    expect(relationships.platformCompatible('Docker', ['self-managed', 'cloud'])).toBe(true)
    expect(relationships.platformCompatible('Redpanda Cloud', ['self-managed'])).toBe(false)
    expect(relationships.platformCompatible('', ['cloud'])).toBe(true)
  })
})

describe('solutions-catalog: coverage report', () => {
  test('counts zero-match categories, uncategorized pages, and caps the sample at 20', async () => {
    // rpk matches no doc; Iceberg matches one; 25 eligible pages carry no categories at all.
    const solution = makeSolution('leaderboard', { attrs: { 'page-categories': 'rpk, Iceberg', 'page-solution-related-docs': undefined } })
    delete solution.pages[0].asciidoc.attributes['page-solution-related-docs']
    const docs = [makeDoc({ relative: 'iceberg.adoc', attrs: { 'page-categories': 'Iceberg' } })]
    for (let i = 0; i < 25; i++) {
      const d = makeDoc({ relative: `plain-${String(i).padStart(2, '0')}.adoc` })
      delete d.asciidoc.attributes['page-categories']
      docs.push(d)
    }
    const result = await run({ solutions: [solution], docs, relationshipsText: 'relationships: []' })
    const info = result.logger.info.mock.calls.map((c) => c[0])
    expect(info).toContain('solutions-catalog: leaderboard reach: rpk=0 (top), Iceberg=1 (sub), Deployment=1 (top); zero-match: rpk')
    expect(info).toContain('solutions-catalog: 0 doc pages decorated, 25 eligible doc pages without categories')
    const { coverage } = addedFile(result.siteCatalog, 'solutions-graph.json')
    expect(coverage.solutions.leaderboard.zeroMatch).toEqual(['rpk'])
    expect(coverage.uncategorizedEligiblePages).toBe(25)
    expect(coverage.uncategorizedSample).toHaveLength(20)
    expect(coverage.uncategorizedSample[0]).toBe('/streaming/26.2/develop/plain-00/')
  })

  test('covers included drafts and skips unpublished ones', async () => {
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' } })
    const excluded = await run({ solutions: [makeSolution('leaderboard'), draft] })
    expect(Object.keys(addedFile(excluded.siteCatalog, 'solutions-graph.json').coverage.solutions)).toEqual(['leaderboard'])
    const included = await run({ solutions: [makeSolution('leaderboard'), makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' } })], config: { include_drafts: true } })
    expect(Object.keys(addedFile(included.siteCatalog, 'solutions-graph.json').coverage.solutions).sort()).toEqual(['leaderboard', 'sandbox'])
  })

  test('computeCoverage and formatCoverageLine are pure', () => {
    const map = { categories: new Set(['Development']), subcategories: new Set(['Clients']) }
    const coverage = relationships.computeCoverage({
      docs: [
        { url: '/a/', categories: ['Clients', 'Development'] },
        { url: '/b/', categories: ['Development'] },
        { url: '/c/', categories: [] },
      ],
      solutions: [{ id: 's', categories: ['Clients', 'Development', 'Ghost'] }],
      categoryMap: map,
      sampleSize: 1,
    })
    expect(coverage.solutions.s.categories).toEqual({
      Clients: { pages: 1, level: 'sub' },
      Development: { pages: 2, level: 'top' },
      Ghost: { pages: 0, level: 'sub' },
    })
    expect(coverage.solutions.s.zeroMatch).toEqual(['Ghost'])
    expect(coverage.uncategorizedEligiblePages).toBe(1)
    expect(coverage.uncategorizedSample).toEqual(['/c/'])
    expect(relationships.formatCoverageLine('s', coverage.solutions.s)).toBe('solutions-catalog: s reach: Clients=1 (sub), Development=2 (top), Ghost=0 (sub); zero-match: Ghost')
    expect(relationships.formatCoverageLine('e', { categories: {}, zeroMatch: [] })).toBe('solutions-catalog: e reach: none; zero-match: none')
  })
})

describe('solutions-catalog: eligible doc pages', () => {
  test('excludes umbrella layouts, utility components, old versions, unpublished pages, and opt-outs', async () => {
    const docs = [
      makeDoc({ relative: 'ok.adoc' }),
      makeDoc({ relative: 'old.adoc', version: '26.1' }),
      makeDoc({ relative: 'landing.adoc', attrs: { 'page-layout': 'component-home-v3' } }),
      makeDoc({ relative: 'role.adoc', attrs: { 'page-role': 'home' } }),
      makeDoc({ relative: 'section-index.adoc', attrs: { 'page-layout': 'index' } }),
      makeDoc({ relative: 'index-list.adoc', attrs: { 'page-role': 'index-list' } }),
      makeDoc({ relative: 'optout.adoc', attrs: { 'page-exclude-related-solutions': '' } }),
      makeDoc({ component: 'home', version: '', module: 'ROOT', relative: 'index.adoc' }),
      makeDoc({ component: 'labs', version: '', module: 'clients', relative: 'docker-go.adoc' }),
    ]
    const unpublished = makeDoc({ relative: 'gone.adoc' })
    delete unpublished.out
    docs.push(unpublished)
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-related-docs': 'streaming:develop:ok.adoc' } })
    const labsVersion = { version: '', asciidoc: { attributes: {} } }
    const components = makeComponents([{ name: 'labs', title: 'Labs', latest: labsVersion, versions: [labsVersion] }])
    const result = await run({ solutions: [solution], docs, components, relationshipsText: 'relationships: []' })
    const decorated = docs.filter((d) => attr(d, 'page-related-solutions')).map((d) => d.src.relative)
    expect(decorated).toEqual(['ok.adoc'])
    // ineligible pages get no edge at all, not even a hidden one
    const edgeDocs = addedFile(result.siteCatalog, 'solutions-graph.json').edges.map((e) => e.doc)
    expect(edgeDocs).toEqual(['streaming:develop:ok.adoc'])
  })

  test('regression: the demo-build audit (labs, index pages, one broad subcategory are noise)', async () => {
    // Models the 39-edge audit of the gaming solution: only explicit links and
    // pages sharing two or more subcategories were relevant.
    const gaming = makeSolution('multiplayer-gaming', {
      attrs: {
        'page-categories': 'Producers, Consumer Groups, Topics and Partitions, Schema Registry, Retention and Compaction, Pipelines',
        'page-solution-related-docs': 'streaming:develop:consumer-offsets.adoc',
      },
    })
    const docs = [
      makeDoc({ relative: 'consumer-offsets.adoc', attrs: { 'page-categories': 'rpk' } }),                       // explicit
      makeDoc({ relative: 'manage-topics/config-topics.adoc', attrs: { 'page-categories': 'Topics and Partitions, Retention and Compaction, Producers' } }), // 3 shared
      makeDoc({ relative: 'produce-data/configure-producers.adoc', attrs: { 'page-categories': 'Producers, Topics and Partitions' } }),           // 2 shared
      makeDoc({ relative: 'kafka-clients.adoc', attrs: { 'page-categories': 'Clients' } }),                      // parent only
      makeDoc({ relative: 'k-manage-topics.adoc', module: 'manage', attrs: { 'page-categories': 'Topics and Partitions, Redpanda Connect', 'env-kubernetes': true } }), // 1 sub + 2 parents
      makeDoc({ relative: 'produce-data/index.adoc', attrs: { 'page-layout': 'index', 'page-categories': 'Producers, Topics and Partitions, Consumer Groups' } }),    // index layout
      makeDoc({ component: 'labs', version: '', module: 'clients', relative: 'docker-go.adoc', attrs: { 'page-categories': 'Producers, Consumer Groups, Topics and Partitions' } }), // labs
    ]
    const labsVersion = { version: '', asciidoc: { attributes: {} } }
    const components = makeComponents([{ name: 'labs', title: 'Labs', latest: labsVersion, versions: [labsVersion] }])
    const result = await run({ solutions: [gaming], docs, components, relationshipsText: 'relationships: []' })

    const shown = docs.filter((d) => attr(d, 'page-related-solutions')).map((d) => d.src.relative).sort()
    expect(shown).toEqual(['consumer-offsets.adoc', 'manage-topics/config-topics.adoc', 'produce-data/configure-producers.adoc'])

    const edges = addedFile(result.siteCatalog, 'solutions-graph.json').edges
    const byDoc = Object.fromEntries(edges.map((e) => [e.doc.split(':').pop(), e]))
    expect(byDoc['consumer-offsets.adoc']).toMatchObject({ provenance: 'explicit', score: 1, shown: true })
    expect(byDoc['manage-topics/config-topics.adoc']).toMatchObject({ provenance: 'category', score: 0.85, shown: true })
    expect(byDoc['produce-data/configure-producers.adoc']).toMatchObject({ provenance: 'category', score: 0.7, shown: true })
    expect(byDoc['kafka-clients.adoc']).toMatchObject({ provenance: 'category', score: 0.1, shown: false })
    expect(byDoc['k-manage-topics.adoc']).toMatchObject({ provenance: 'category', score: 0.4, shown: false })
    // Hidden first because the solution has no Kubernetes path (score 0.4 is also below 0.6).
    expect(byDoc['k-manage-topics.adoc'].reason).toMatch(/Kubernetes page, solution platforms self-managed, cloud/)
    // labs and index pages are not eligible: no edge at all
    expect(byDoc['produce-data/index.adoc']).toBeUndefined()
    expect(byDoc['docker-go.adoc']).toBeUndefined()
    expect(edges).toHaveLength(5)
  })
})

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------

describe('solutions-catalog: verification manifest', () => {
  const warningsOf = (result) => result.logger.warn.mock.calls.map((c) => c[0]).join('\n')
  const EXPECTED = {
    suite: 'doc-detective',
    specs: 11,
    steps: 50,
    commands: 34,
    checks: 23,
    media: 2,
    verifyScript: 'PASS (9/9)',
    redpandaVersion: 'v26.2.2',
    runAt: '2026-09-14T09:12:00Z',
  }

  test('reaches page-solution, solutions.json, and the component attribute', async () => {
    const solution = makeSolution('leaderboard')
    const result = await run({ solutions: [solution] })
    expect(json(solution.pages[0], 'page-solution').verified).toEqual(EXPECTED)
    expect(addedFile(result.siteCatalog, 'solutions.json').solutions[0].verified).toEqual(EXPECTED)
    const attrCatalog = JSON.parse(result.catalog.getComponent('home').versions[0].asciidoc.attributes['solutions-catalog'])
    expect(attrCatalog.solutions[0].verified).toEqual(EXPECTED)
    expect(warningsOf(result)).not.toMatch(/verification\.json/)
  })

  test('mirrors the date and version as scalars on the overview and every step page', async () => {
    const solution = makeSolution('leaderboard')
    await run({ solutions: [solution] })
    for (const page of solution.pages) {
      expect(attr(page, 'page-solution-verified-at')).toBe('2026-09-14T09:12:00Z')
      expect(attr(page, 'page-solution-verified-version')).toBe('v26.2.2')
    }
  })

  test('the manifest is evidence, not a reader attachment', async () => {
    const solution = makeSolution('leaderboard')
    await run({ solutions: [solution] })
    const record = json(solution.pages[0], 'page-solution')
    expect(record.attachments).toEqual([])
    expect(record.verified).toBeDefined()
  })

  test('no manifest means no key, and a published solution says so', async () => {
    const solution = makeSolution('leaderboard', { verification: null })
    const result = await run({ solutions: [solution] })
    const record = json(solution.pages[0], 'page-solution')
    expect('verified' in record).toBe(false)
    expect(attr(solution.pages[0], 'page-solution-verified-at')).toBeUndefined()
    expect(addedFile(result.siteCatalog, 'solutions.json').solutions[0].verified).toBeUndefined()
    expect(warningsOf(result)).toMatch(/leaderboard: no verification\.json attachment; readers get no verification evidence/)
  })

  test('a draft without a manifest is not nagged', async () => {
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' }, verification: null })
    const result = await run({ solutions: [draft], config: { include_drafts: true } })
    expect(warningsOf(result)).not.toMatch(/no verification\.json attachment/)
  })

  test.each([
    ['malformed JSON', '{not json', /could not be read \(/],
    ['a JSON array', '[]', /could not be read \(not a JSON object\)/],
    ['an object with no known fields', '{"foo":1}', /could not be read \(no known fields\)/],
  ])('%s means no key plus a warning naming the file', async (_name, text, expected) => {
    const solution = makeSolution('leaderboard', { verification: text })
    const result = await run({ solutions: [solution] })
    expect('verified' in json(solution.pages[0], 'page-solution')).toBe(false)
    expect(warningsOf(result)).toMatch(/leaderboard: verification\.json/)
    expect(warningsOf(result)).toMatch(expected)
    // The unreadable file is reported once, not also as a missing one.
    expect(warningsOf(result)).not.toMatch(/no verification\.json attachment/)
  })

  test('warns when run_at is not an ISO timestamp, and keeps the manifest', async () => {
    const solution = makeSolution('leaderboard', { verification: JSON.stringify({ ...MANIFEST, run_at: 'last Tuesday' }) })
    const result = await run({ solutions: [solution] })
    expect(json(solution.pages[0], 'page-solution').verified.runAt).toBe('last Tuesday')
    expect(warningsOf(result)).toMatch(/verification\.json run_at "last Tuesday" is not an ISO 8601 timestamp/)
  })

  test('warns when run_at is not a string, without stopping the build', async () => {
    const solution = makeSolution('leaderboard', { verification: JSON.stringify({ ...MANIFEST, run_at: { toString: null } }) })
    const result = await run({ solutions: [solution] })
    expect(warningsOf(result)).toMatch(/verification\.json run_at must be an ISO 8601 timestamp string/)
    expect(json(solution.pages[0], 'page-solution').verified.specs).toBe(11)
    expect(attr(solution.pages[0], 'page-solution-verified-at')).toBeUndefined()
  })

  test('warns when run_at is absent', async () => {
    const { run_at: _omit, ...noRunAt } = MANIFEST
    const solution = makeSolution('leaderboard', { verification: JSON.stringify(noRunAt) })
    const result = await run({ solutions: [solution] })
    expect(json(solution.pages[0], 'page-solution').verified.specs).toBe(11)
    expect(attr(solution.pages[0], 'page-solution-verified-at')).toBeUndefined()
    expect(warningsOf(result)).toMatch(/verification\.json has no run_at/)
  })

  test('a zero count is evidence and survives', async () => {
    const solution = makeSolution('leaderboard', { verification: JSON.stringify({ ...MANIFEST, media: 0 }) })
    await run({ solutions: [solution] })
    expect(json(solution.pages[0], 'page-solution').verified.media).toBe(0)
  })

  const TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
  const STACK = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

  test('carries platforms, content_rev, and stack_sha256 through to the record', async () => {
    const extra = { platforms: ['self-managed', 'cloud'], content_rev: { solution: TREE, docs: TREE }, stack_sha256: STACK }
    const solution = makeSolution('leaderboard', { verification: JSON.stringify({ ...MANIFEST, ...extra }) })
    const result = await run({ solutions: [solution] })
    expect(json(solution.pages[0], 'page-solution').verified).toEqual({
      ...EXPECTED, platforms: ['self-managed', 'cloud'], contentRev: { solution: TREE, docs: TREE }, stackSha256: STACK,
    })
    expect(warningsOf(result)).not.toMatch(/verification\.json/)
  })

  test('warns when the run covered fewer platforms than the page claims', async () => {
    const solution = makeSolution('leaderboard', { verification: JSON.stringify({ ...MANIFEST, platforms: ['self-managed'] }) })
    const result = await run({ solutions: [solution] })
    expect(warningsOf(result)).toMatch(/page-solution-platforms includes cloud but verification\.json verified only self-managed/)
  })

  test.each([
    ['platforms not an array', { platforms: 'cloud' }, /platforms must be an array/],
    ['an unknown platform', { platforms: ['mainframe'] }, /platforms contains unknown values: mainframe/],
    ['content_rev not an object of hashes', { content_rev: 'abc' }, /content_rev must be/],
    ['content_rev missing docs', { content_rev: { solution: 'abc123' } }, /content_rev must be/],
    ['stack_sha256 not a digest', { stack_sha256: 'xyz' }, /stack_sha256 must be a 64-character hex/],
  ])('warns on %s, and keeps the manifest', async (_name, extra, rx) => {
    const solution = makeSolution('leaderboard', { verification: JSON.stringify({ ...MANIFEST, ...extra }) })
    const result = await run({ solutions: [solution] })
    expect(json(solution.pages[0], 'page-solution').verified.specs).toBe(11)
    expect(warningsOf(result)).toMatch(rx)
  })

  test('warns when the run is older than the pages it verified', async () => {
    const solution = makeSolution('leaderboard')
    // A step changed after the run on 2026-09-14.
    solution.pages[2].asciidoc.attributes['page-git-modified-date'] = '2026-09-20'
    const result = await run({ solutions: [solution] })
    expect(warningsOf(result)).toMatch(/leaderboard: verification\.json run_at 2026-09-14T09:12:00Z is older than the solution's pages \(last modified 2026-09-20\)/)
  })

  test('the run is compared as its UTC day', async () => {
    // 22:30 UTC on 2026-09-14, written with an offset that puts it on the 15th.
    const solution = makeSolution('leaderboard', {
      attrs: { 'page-git-modified-date': '2026-09-15' },
      verification: JSON.stringify({ ...MANIFEST, run_at: '2026-09-15T00:30:00+02:00' }),
    })
    const result = await run({ solutions: [solution] })
    expect(warningsOf(result)).toMatch(/is older than the solution's pages \(last modified 2026-09-15\)/)
  })

  test('a page changed on the day of the run is not called stale', async () => {
    const solution = makeSolution('leaderboard', { attrs: { 'page-git-modified-date': '2026-09-14' } })
    const result = await run({ solutions: [solution] })
    expect(warningsOf(result)).not.toMatch(/is older than the solution's pages/)
  })

  test('per-platform runs reach the record keyed by platform', () => {
    const manifest = {
      ...MANIFEST,
      platforms: ['self-managed', 'kubernetes'],
      kubernetes_verify_script: 'PASS (9/9)',
      kubernetes_run_at: '2026-10-13T18:00:00Z',
      kubernetes_environment: { kind: 'v0.32.0', kubernetes: 'v1.35.0', redpanda_operator: 'v26.2.3', redpanda: 'v26.2.2' },
      cloud_verify_script: 'PASS (9/9)',
      cloud_environment: 'not an object',
      cloud_verify_skipped: ['compaction on game.leaderboard (Serverless rejects segment.ms on a topic)'],
      kubernetes_verify_skipped: 'not a list',
      self_managed_verify_script: 'ignored',
    }
    const { verified } = collect.parseVerification({ contents: Buffer.from(JSON.stringify(manifest)) })
    expect(verified.runs).toEqual({
      kubernetes: {
        verifyScript: 'PASS (9/9)',
        runAt: '2026-10-13T18:00:00Z',
        environment: { kind: 'v0.32.0', kubernetes: 'v1.35.0', redpanda_operator: 'v26.2.3', redpanda: 'v26.2.2' },
      },
      cloud: { verifyScript: 'PASS (9/9)', skipped: ['compaction on game.leaderboard (Serverless rejects segment.ms on a topic)'] },
    })
  })

  test('parseVerification is pure over the file', () => {
    expect(collect.parseVerification(undefined)).toEqual({ verified: null, error: null })
    expect(collect.parseVerification({ contents: Buffer.from(JSON.stringify(MANIFEST)) }).verified).toEqual(EXPECTED)
  })
})

// ---------------------------------------------------------------------------

// `files` is the allowlist the download endpoint enforces, so it has to be
// exactly what the pages render: a path that is rendered but missing means a
// broken download, and a path nobody renders is surface the endpoint should not
// serve. Both directions are asserted against the fixture HTML itself.
describe('solutions-catalog: snippet allowlist', () => {
  const snippet = (file, tag) =>
    `<div class="listingblock sol-snippet" data-solution-file="${file}"` +
    `${tag ? ` data-solution-tag="${tag}"` : ''}><div class="content"><pre>code</pre></div></div>`

  /** Every provenance path in a page's HTML, the way the download UI sees it. */
  const renderedFiles = (pages) => {
    const found = new Set()
    for (const page of pages) {
      for (const m of page.contents.toString('utf8').matchAll(/data-solution-file="([^"]*)"/g)) found.add(m[1])
    }
    return [...found].sort()
  }

  const withSnippets = () => makeSolution('leaderboard', {
    overviewHtml: OVERVIEW_HTML('Solution leaderboard', snippet('Makefile') + snippet('docker-compose.yml', 'redpanda')),
    stepHtml: {
      'start-environment': STEP_HTML('Step start-environment', '<h2 id="verify">Verify</h2>' + snippet('Makefile', 'topics') + snippet('services/leaderboard/main.go')),
      'build-leaderboard': STEP_HTML('Step build-leaderboard', '<h2 id="verify">Verify</h2>' + snippet('services/leaderboard/main.go', 'handler')),
    },
  })

  test('is the deduplicated, sorted set of every rendered snippet', async () => {
    const solution = withSnippets()
    await run({ solutions: [solution] })
    expect(json(solution.pages[0], 'page-solution').files).toEqual([
      'Makefile',
      'docker-compose.yml',
      'services/leaderboard/main.go',
    ])
  })

  test('nothing rendered is missing from it, and nothing in it is unrendered', async () => {
    const solution = withSnippets()
    await run({ solutions: [solution] })
    const files = json(solution.pages[0], 'page-solution').files
    const rendered = renderedFiles(solution.pages)

    // Every path a reader can see is downloadable.
    for (const path of rendered) expect(files).toContain(path)
    // And the endpoint is offered no surface beyond that.
    for (const path of files) expect(rendered).toContain(path)
    expect(files).toEqual(rendered)
  })

  test('reaches solutions.json and the solutions-catalog attribute', async () => {
    const solution = withSnippets()
    const result = await run({ solutions: [solution] })
    const expected = ['Makefile', 'docker-compose.yml', 'services/leaderboard/main.go']
    expect(addedFile(result.siteCatalog, 'solutions.json').solutions[0].files).toEqual(expected)
    const attrCatalog = JSON.parse(result.catalog.getComponent('home').versions[0].asciidoc.attributes['solutions-catalog'])
    expect(attrCatalog.solutions[0].files).toEqual(expected)
  })

  test('a solution whose pages render no snippets has an empty allowlist', async () => {
    const solution = makeSolution('leaderboard', { overviewHtml: OVERVIEW_HTML('Solution leaderboard') })
    await run({ solutions: [solution] })
    expect(json(solution.pages[0], 'page-solution').files).toEqual([])
  })

  test('html entities in a path are decoded once, not carried through', async () => {
    const solution = makeSolution('leaderboard', {
      overviewHtml: OVERVIEW_HTML('Solution leaderboard', snippet('scripts/a&amp;b.sh')),
    })
    await run({ solutions: [solution] })
    expect(json(solution.pages[0], 'page-solution').files).toEqual(['scripts/a&b.sh'])
  })

  test('collectSnippetFiles ignores pages with no contents', () => {
    expect(collect.collectSnippetFiles([undefined, {}, { contents: Buffer.from('<p>none</p>') }])).toEqual([])
  })
})

// The provenance attributes exist only when Antora attaches block source
// locations, so the extension turns sourcemap on itself rather than relying on
// every consuming playbook to set it.
describe('solutions-catalog: agent companion', () => {
  // Antora hands extensions AsciiDoc at contentClassified and HTML afterwards.
  // Give a solution's pages their source for the first hook, then convert them.
  const SOURCES = {
    index: [
      '= Solution leaderboard',
      ':page-layout: solution',
      ':page-solution-version: v1.2.3',
      ':page-solution-steps: start-environment, build-leaderboard, verify-end-to-end',
      '',
      'Scores must be live.',
      '',
      '== What you build',
      '',
      'A leaderboard.',
    ].join('\n'),
    'start-environment': '= Start\n:page-layout: solution-step\n\n== Why\n\nDemo stack.\n',
    'build-leaderboard': [
      '= Build the leaderboard',
      ':page-layout: solution-step',
      ':page-solution-rule: Publish absolute state, never deltas.',
      ':page-solution-adapt: Find consumers that aggregate.',
      '',
      '== Why',
      '',
      'A total is a fact. See xref:streaming:develop:consume-data/consumer-offsets.adoc[offsets].',
    ].join('\n'),
    'verify-end-to-end': '= Verify\n:page-layout: solution-step\n\n== Why\n\nIt agrees.\n',
    'take-to-production': '= Take it to production\n:page-layout: solution-production\n\nThe demo runs on one broker.\n\n[#prod-brokers]\n=== Brokers\n\nRun three brokers.\n',
  }

  function withSources (solution, id) {
    const html = new Map()
    for (const page of solution.pages) {
      const stem = page.src.relative.replace(/\.adoc$/, '')
      html.set(page, page.contents)
      page.contents = Buffer.from(SOURCES[stem])
      page.mediaType = 'text/asciidoc'
    }
    solution.examples = [...(solution.examples || []), {
      src: { component: 'solutions', version: '', module: id, relative: 'scripts/verify.sh', family: 'example' },
      contents: Buffer.from('#!/usr/bin/env bash\n# 1. The board agrees with the database.\ncheck\n'),
    }]
    const convert = () => {
      for (const [page, contents] of html) { page.contents = contents; page.mediaType = 'text/html' }
    }
    return { solution, convert }
  }

  const companionCall = (siteCatalog) => siteCatalog.addFile.mock.calls.map(([f]) => f).find((f) => f.out.path.endsWith('agent-companion.md'))
  const partCalls = (siteCatalog) => siteCatalog.addFile.mock.calls.map(([f]) => f).filter((f) => /agent-companion-part-\d+\.md$/.test(f.out.path))
  // The core file and its parts, in order: the whole companion an agent downloads.
  const companionText = (siteCatalog) => [companionCall(siteCatalog), ...partCalls(siteCatalog)].map((f) => f.contents.toString('utf8')).join('\n')

  test('publishes solutions/<slug>/agent-companion.md from the pages and verify.sh, and links it from the record', async () => {
    const { solution, convert } = withSources(makeSolution('leaderboard'), 'leaderboard')
    const { siteCatalog, pages } = await run({ solutions: [solution], afterContentClassified: convert })
    const file = companionCall(siteCatalog)
    expect(file.out.path).toBe('solutions/leaderboard/agent-companion.md')
    const md = companionText(siteCatalog)
    expect(md).toMatch(/^# Agent companion: Solution leaderboard\n/)
    expect(md).toContain('## Rules\n\nEvery rule must hold in the target system.\n\n1. Publish absolute state, never deltas. (from [Build the leaderboard](https://docs.redpanda.com/solutions/leaderboard/build-leaderboard/))')
    expect(md).toContain('- [ ] Rule 1: Find consumers that aggregate.')
    expect(md).toContain('[offsets](https://docs.redpanda.com/streaming/current/develop/consume-data/consumer-offsets/)')
    expect(md).toContain('1. The board agrees with the database.')
    expect(md).toContain('#### Start')
    // Production gaps come from the Take it to production page.
    expect(md).toContain('## Production gaps\n\nThe demo runs on one broker.\n\n### Brokers\n\nRun three brokers.')

    const overview = pages.find((p) => p.src.module === 'leaderboard' && p.src.relative === 'index.adoc')
    expect(json(overview, 'page-solution').agentCompanion).toBe('/solutions/leaderboard/agent-companion.md')
    expect(addedFile(siteCatalog, 'solutions.json').solutions[0].agentCompanion).toBe('/solutions/leaderboard/agent-companion.md')
  })

  test('publishes each part beside the core file, at the URL the core file lists', async () => {
    const { solution, convert } = withSources(makeSolution('leaderboard'), 'leaderboard')
    const { siteCatalog } = await run({ solutions: [solution], afterContentClassified: convert })
    const parts = partCalls(siteCatalog)
    expect(parts.map((f) => f.out.path)).toEqual(['solutions/leaderboard/agent-companion-part-1.md'])
    const part = parts[0].contents.toString('utf8')
    expect(part).toMatch(/^# Agent companion part 1 of 1: Solution leaderboard\n/)
    expect(part).toContain('## Design contract')
    const core = companionCall(siteCatalog).contents.toString('utf8')
    expect(core).not.toContain('## Design contract')
    expect(core).toContain('`curl -sf https://docs.redpanda.com/solutions/leaderboard/agent-companion-part-1.md`')
  })

  test('the download commands and links follow the playbook site URL', async () => {
    const { solution, convert } = withSources(makeSolution('leaderboard'), 'leaderboard')
    const { siteCatalog } = await run({ solutions: [solution], afterContentClassified: convert, siteUrl: 'https://preview.example/' })
    const md = companionText(siteCatalog)
    expect(md).toContain('`curl -sf https://preview.example/solutions/leaderboard/agent-companion-part-1.md`')
    expect(md).toContain('(from [Build the leaderboard](https://preview.example/solutions/leaderboard/build-leaderboard/))')
    expect(md).not.toContain('https://docs.redpanda.com/solutions/')
  })

  test('a draft that is not built gets no companion', async () => {
    const { solution, convert } = withSources(makeSolution('leaderboard', { attrs: { 'page-solution-status': 'draft' } }), 'leaderboard')
    const { siteCatalog } = await run({ solutions: [solution], afterContentClassified: convert })
    expect(companionCall(siteCatalog)).toBeUndefined()
  })

  test('agent_companion: false turns it off, record key included', async () => {
    const { solution, convert } = withSources(makeSolution('leaderboard'), 'leaderboard')
    const { siteCatalog, pages } = await run({ solutions: [solution], afterContentClassified: convert, config: { agent_companion: false } })
    expect(companionCall(siteCatalog)).toBeUndefined()
    const overview = pages.find((p) => p.src.module === 'leaderboard' && p.src.relative === 'index.adoc')
    expect(json(overview, 'page-solution')).not.toHaveProperty('agentCompanion')
  })

  const withoutRules = (solution) => {
    // Same sources with the one rule and adapt line removed.
    const saved = SOURCES['build-leaderboard']
    SOURCES['build-leaderboard'] = saved.split('\n').filter((l) => !/^:page-solution-(rule|adapt):/.test(l)).join('\n')
    try { return withSources(solution, solution.pages[0].src.module) } finally { SOURCES['build-leaderboard'] = saved }
  }

  test('a published solution with no rules fails the build', async () => {
    const { solution, convert } = withoutRules(makeSolution('leaderboard'))
    await expect(run({ solutions: [solution], afterContentClassified: convert })).rejects.toThrow(
      /leaderboard: no step sets page-solution-rule, so the agent companion has no Rules/
    )
  })

  test('a draft with no rules warns, and its companion does not tell the agent to start with Rules', async () => {
    const { solution, convert } = withoutRules(makeSolution('leaderboard', { attrs: { 'page-solution-status': 'draft' } }))
    const { siteCatalog, logger } = await run({ solutions: [solution], afterContentClassified: convert, config: { include_drafts: true } })
    expect(logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/solutions-catalog: leaderboard: no step sets page-solution-rule/)
    const md = companionCall(siteCatalog).contents.toString('utf8')
    expect(md).not.toMatch(/Start with the Rules|Acceptance is the finish line/)
    expect(md).toContain('This solution states no rules yet')
    expect(md).not.toMatch(/^## (Rules|Acceptance)$/m)
  })

  test('with rules the intro still points the agent at them', async () => {
    const { solution, convert } = withSources(makeSolution('leaderboard'), 'leaderboard')
    const { siteCatalog, logger } = await run({ solutions: [solution], afterContentClassified: convert })
    const md = companionCall(siteCatalog).contents.toString('utf8')
    expect(md).toContain('Start with the Rules')
    expect(md).toContain('Work through Adapt to find where each rule lands in the target repository.')
    expect(logger.warn.mock.calls.map((c) => c[0]).join('\n')).not.toMatch(/page-solution-rule/)
  })

  test('an xref with empty text is labeled with the target page title, not its slug', async () => {
    const saved = SOURCES['build-leaderboard']
    SOURCES['build-leaderboard'] = saved.replace('xref:streaming:develop:consume-data/consumer-offsets.adoc[offsets]', 'xref:streaming:develop:consumer-offsets.adoc[]')
    let prepared
    try { prepared = withSources(makeSolution('leaderboard'), 'leaderboard') } finally { SOURCES['build-leaderboard'] = saved }
    const { siteCatalog } = await run({
      solutions: [prepared.solution],
      afterContentClassified: prepared.convert,
      docs: [makeDoc({ title: 'Consumer <code>offsets</code> &amp; groups' })],
    })
    const md = companionText(siteCatalog)
    expect(md).toContain('[Consumer offsets & groups](https://docs.redpanda.com/streaming/current/develop/consumer-offsets/)')
    expect(md).not.toContain('[consumer offsets]')
  })

  test('include::partial$ lines resolve against the module\'s partials, and a missing one warns', async () => {
    const saved = SOURCES['build-leaderboard']
    SOURCES['build-leaderboard'] = saved + '\n\n== In production\n\n[.production-note]\n.In production\n--\ninclude::partial$production/compaction.adoc[tag=summary]\ninclude::partial$production/missing.adoc[tag=summary]\n--\n'
    let prepared
    try { prepared = withSources(makeSolution('leaderboard'), 'leaderboard') } finally { SOURCES['build-leaderboard'] = saved }
    prepared.solution.examples.push(makePartial({
      module: 'leaderboard',
      relative: 'production/compaction.adoc',
      text: '// tag::summary[]\nKeep publishing absolute totals.\n// end::summary[]\n// tag::detail[]\nDetail.\n// end::detail[]\n',
    }))
    const { siteCatalog, logger } = await run({ solutions: [prepared.solution], afterContentClassified: prepared.convert })
    const md = companionText(siteCatalog)
    expect(md).toContain('**In production:** Keep publishing absolute totals.')
    expect(md).not.toContain('Detail.')
    expect(logger.warn.mock.calls.map((c) => c[0]).join('\n')).toContain(
      'solutions-catalog: leaderboard: AsciiDoc left in the agent companion (unresolved include: partial$production/missing.adoc (in build-leaderboard))'
    )
  })

  test('a subsection too big for one part is published whole, with a build warning', async () => {
    const saved = SOURCES['build-leaderboard']
    SOURCES['build-leaderboard'] = saved + ' ' + 'A long reason. '.repeat(2000)
    let prepared
    try { prepared = withSources(makeSolution('leaderboard'), 'leaderboard') } finally { SOURCES['build-leaderboard'] = saved }
    const { siteCatalog, logger } = await run({ solutions: [prepared.solution], afterContentClassified: prepared.convert })
    expect(logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(
      /solutions-catalog: leaderboard: agent companion part 1: subsection "1\. Build the leaderboard" of Design contract is \d+ characters, over the 24000-character part budget/
    )
    expect(partCalls(siteCatalog)[0].contents.toString('utf8')).toContain('A long reason. '.repeat(2000).trim())
  })

  test('pages that are no longer AsciiDoc at contentClassified yield no companion and no link', async () => {
    const { siteCatalog, pages } = await run()
    expect(companionCall(siteCatalog)).toBeUndefined()
    expect(partCalls(siteCatalog)).toEqual([])
    const overview = pages.find((p) => p.src.module === 'leaderboard' && p.src.relative === 'index.adoc')
    expect(json(overview, 'page-solution')).not.toHaveProperty('agentCompanion')
  })
})

describe('solutions-catalog: sourcemap', () => {
  test('enables asciidoc sourcemap before documents are converted', async () => {
    const { handlers } = createContext()
    const siteAsciiDocConfig = { attributes: {} }
    await handlers.beforeProcess({ siteAsciiDocConfig })
    expect(siteAsciiDocConfig.sourcemap).toBe(true)
  })

  test('leaves an explicit setting and a missing config alone', async () => {
    const { handlers } = createContext()
    const explicit = { attributes: {}, sourcemap: true }
    await handlers.beforeProcess({ siteAsciiDocConfig: explicit })
    expect(explicit.sourcemap).toBe(true)
    expect(() => handlers.beforeProcess({})).not.toThrow()
  })
})

describe('solutions-catalog: pure helpers', () => {
  test.each([
    ['https://github.com/redpanda-data/solutions.git', 'redpanda-data/solutions'],
    ['https://github.com/redpanda-data/solutions', 'redpanda-data/solutions'],
    ['git@github.com:redpanda-data/solutions.git', 'redpanda-data/solutions'],
    ['ssh://git@github.com/redpanda-data/solutions.git', 'redpanda-data/solutions'],
    ['https://user:token@github.com/redpanda-data/solutions/', 'redpanda-data/solutions'],
    ['https://github.com/redpanda-data/solutions.git/', 'redpanda-data/solutions'],
    ['file:///Users/me/solutions', ''],
    ['', ''],
    [undefined, ''],
  ])('deriveRepo(%s) -> %s', (input, expected) => {
    expect(collect.deriveRepo(input)).toBe(expected)
  })

  test('parseFlag treats a bare attribute as true and "false" as false', () => {
    expect(collect.parseFlag('')).toBe(true)
    expect(collect.parseFlag('true')).toBe(true)
    expect(collect.parseFlag('false')).toBe(false)
    expect(collect.parseFlag(undefined)).toBe(false)
  })

  test('normalizeHeading', () => {
    expect(validate.normalizeHeading('  Production\n  Considerations: ')).toBe('production considerations')
    expect(validate.normalizeHeading('Verify!')).toBe('verify')
  })

  test('resolveConfig accepts camelCase and snake_case, with defaults and env', () => {
    expect(extension.resolveConfig({}, {})).toEqual({ maxRelated: 3, minScore: 0.6, networkChecks: 'auto', includeDrafts: false, draftDownloads: false, publicRepo: false, agentCompanion: true, strict: false })
    expect(extension.resolveConfig({ maxRelated: 5, minScore: 0.5, networkChecks: true, includeDrafts: 'true', publicRepo: true }, {})).toEqual({ maxRelated: 5, minScore: 0.5, networkChecks: true, includeDrafts: true, draftDownloads: false, publicRepo: true, agentCompanion: true, strict: false })
    expect(extension.resolveConfig({ max_related: '2', network_checks: 'false', public_repo: 'true' }, { SOLUTIONS_INCLUDE_DRAFTS: 'true' })).toEqual({ maxRelated: 2, minScore: 0.6, networkChecks: false, includeDrafts: true, draftDownloads: false, publicRepo: true, agentCompanion: true, strict: false })
    expect(extension.resolveConfig({ include_drafts: false }, { SOLUTIONS_INCLUDE_DRAFTS: 'true' }).includeDrafts).toBe(false)
    expect(extension.resolveConfig({}, { SOLUTIONS_STRICT: 'true' }).strict).toBe(true)
    expect(extension.resolveConfig({ strict: false }, { SOLUTIONS_STRICT: 'true' }).strict).toBe(false)
    expect(extension.resolveConfig({ max_related: 'lots' }, {}).maxRelated).toBe(3)
  })

  test('shouldRunNetworkChecks: explicit wins, auto needs CI and a token', () => {
    expect(extension.shouldRunNetworkChecks(true, {})).toBe(true)
    expect(extension.shouldRunNetworkChecks(false, { CI: 'true' })).toBe(false)
    expect(extension.shouldRunNetworkChecks('auto', {})).toBe(false)
    expect(extension.shouldRunNetworkChecks('auto', { CI: 'true' }, () => false)).toBe(false)
    expect(extension.shouldRunNetworkChecks('auto', { CI: 'true' }, () => true)).toBe(true)
  })

  test('checkReleases warns on a missing release, a missing asset, and API errors', async () => {
    const logger = { warn: jest.fn(), info: jest.fn() }
    const records = [
      { id: 'a', status: 'published', repo: 'o/r', tag: 'a/v1.0.0', asset: 'a-v1.0.0.zip' },
      { id: 'b', status: 'published', repo: 'o/r', tag: 'b/v1.0.0', asset: 'b-v1.0.0.zip' },
      { id: 'c', status: 'published', repo: 'o/r', tag: 'c/v1.0.0', asset: 'c-v1.0.0.zip' },
      { id: 'd', status: 'published', repo: 'o/r', tag: 'd/v1.0.0', asset: 'd-v1.0.0.zip' },
      { id: 'draft', status: 'draft', repo: 'o/r', tag: 'draft/v1.0.0', asset: 'x' },
    ]
    const octokit = { rest: { repos: { getReleaseByTag: jest.fn(async ({ tag }) => {
      if (tag === 'a/v1.0.0') return { data: { assets: [{ name: 'a-v1.0.0.zip' }] } }
      if (tag === 'b/v1.0.0') return { data: { assets: [] } }
      if (tag === 'c/v1.0.0') { const e = new Error('Not Found'); e.status = 404; throw e }
      throw new Error('boom')
    }) } } }
    await extension.checkReleases(records, logger, octokit)
    expect(octokit.rest.repos.getReleaseByTag).toHaveBeenCalledTimes(4)
    const warnings = logger.warn.mock.calls.map((c) => c[0])
    expect(warnings).toHaveLength(3)
    expect(warnings[0]).toMatch(/o\/r@b\/v1\.0\.0 exists but has no asset b-v1\.0\.0\.zip/)
    expect(warnings[1]).toMatch(/o\/r@c\/v1\.0\.0 not published yet/)
    expect(warnings[2]).toMatch(/could not check release o\/r@d\/v1\.0\.0: boom/)
  })

  test('the shipped relationships schema accepts the fixture and rejects unknown keys', () => {
    const check = relationships.createRelationshipsValidator()
    expect(check(relationships.parseRelationships(RELATIONSHIPS_YML))).toBe(true)
    expect(check({ relationships: [{ solution: 'a', doc: 'x:y:z.adoc', status: 'approved', extra: 1 }] })).toBe(false)
    expect(check({ relationships: [{ solution: 'a', doc: 'not-qualified.adoc', status: 'approved' }] })).toBe(false)
  })

  test('parseRelationships keeps unquoted dates as strings', () => {
    const data = relationships.parseRelationships('relationships:\n  - solution: a\n    doc: x:y:z.adoc\n    status: approved\n    reviewedAt: 2026-09-12\n')
    expect(data.relationships[0].reviewedAt).toBe('2026-09-12')
    expect(relationships.createRelationshipsValidator()(data)).toBe(true)
  })

  test('buildCatalog keeps published and deprecated, plus drafts only when flagged as included', () => {
    const recs = ['published', 'deprecated', 'draft'].map((status, i) => ({ id: `s${i}`, status, categories: [], technologies: [], platforms: i ? ['cloud'] : ['self-managed'] }))
    const catalog = outputs.buildCatalog(recs, { siteUrl: 'x', generatedAt: 't' })
    expect(catalog.solutions.map((s) => s.status)).toEqual(['published', 'deprecated'])
    expect(catalog.facets.platforms).toEqual([{ value: 'cloud', count: 1 }, { value: 'self-managed', count: 1 }])
    expect(catalog.facets).not.toHaveProperty('difficulty')
    // The same records with one platform between them: it is then a value on
    // every solution, narrows nothing and is dropped. This is why the
    // assertion above needs two different values to prove facets are built.
    const same = recs.map((r) => ({ ...r, platforms: ['self-managed'] }))
    expect(outputs.buildCatalog(same, { siteUrl: 'x', generatedAt: 't' }).facets.platforms).toEqual([])
    // A value one solution lists twice still counts once.
    const repeated = recs.map((r, i) => ({ ...r, technologies: i ? [] : ['Go', 'Go'] }))
    expect(outputs.buildCatalog(repeated, { siteUrl: 'x', generatedAt: 't' }).facets.technologies).toEqual([{ value: 'Go', count: 1 }])
    recs[2].draft = true
    expect(outputs.buildCatalog(recs, { siteUrl: 'x', generatedAt: 't' }).solutions.map((s) => s.status)).toEqual(['published', 'deprecated', 'draft'])
  })
})

// ---------------------------------------------------------------------------

describe('solutions-catalog: the industry and use-case vocabulary', () => {
  const VOCAB = [
    'industries:',
    '  - Gaming',
    'use_cases:',
    '  - Real-time analytics',
    '  - Change data capture',
    '',
  ].join('\n')

  test('parseFacetVocab reads both lists, and returns null for anything it cannot use', () => {
    expect(validate.parseFacetVocab(VOCAB)).toEqual({
      industries: ['Gaming'],
      useCases: ['Real-time analytics', 'Change data capture'],
    })
    // useCases is accepted as well as use_cases, so the file can be written
    // either way round without a silent empty vocabulary.
    expect(validate.parseFacetVocab('useCases: [A]').useCases).toEqual(['A'])
    expect(validate.parseFacetVocab('')).toBeNull()
    expect(validate.parseFacetVocab('industries: []\nuse_cases: []')).toBeNull()
    expect(validate.parseFacetVocab('this: [is: not: yaml')).toBeNull()
    expect(validate.parseFacetVocab('- a list, not a map')).toBeNull()
  })

  test('an unknown use case or industry fails the build, naming the file to change', async () => {
    const bad = makeSolution('leaderboard', { attrs: { 'page-solution-use-cases': 'Real-time analytics, CDC' } })
    await expect(run({ solutions: [bad], facetsText: VOCAB }))
      .rejects.toThrow(/page-solution-use-cases contains unknown values: CDC.*solution-facets\.yml/s)

    const badIndustry = makeSolution('leaderboard', { attrs: { 'page-solution-industries': 'Fintech' } })
    await expect(run({ solutions: [badIndustry], facetsText: VOCAB }))
      .rejects.toThrow(/page-solution-industries contains unknown values: Fintech/)
  })

  test('values in the vocabulary pass, and reach the record and the catalog', async () => {
    const solution = makeSolution('leaderboard', {
      attrs: { 'page-solution-use-cases': 'Real-time analytics', 'page-solution-industries': 'Gaming' },
    })
    const result = await run({ solutions: [solution], facetsText: VOCAB })
    const record = json(solution.pages[0], 'page-solution')
    expect(record.useCases).toEqual(['Real-time analytics'])
    expect(record.industries).toEqual(['Gaming'])
    expect(addedFile(result.siteCatalog, 'solutions.json').solutions[0].industries).toEqual(['Gaming'])
  })

  test('without the file the two axes are not validated, so a missing vocabulary cannot break a build', async () => {
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-use-cases': 'Anything At All' } })
    const result = await run({ solutions: [solution], facetsText: null })
    expect(json(solution.pages[0], 'page-solution').useCases).toEqual(['Anything At All'])
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/solution-facets\.yml is missing or unparseable/)
  })

  test('with two solutions the facets carry the values that tell them apart', async () => {
    // The pair the whole taxonomy exists for: a shared use case that cannot
    // narrow anything, a use case only one of them has, and an industry only
    // one of them has.
    const a = makeSolution('leaderboard', {
      attrs: { 'page-solution-use-cases': 'Real-time analytics, Change data capture', 'page-solution-industries': 'Gaming' },
    })
    const b = makeSolution('other', {
      attrs: { 'page-solution-use-cases': 'Real-time analytics', 'page-solution-related-docs': undefined, 'page-categories': 'rpk' },
    })
    const catalog = addedFile((await run({ solutions: [a, b], facetsText: VOCAB })).siteCatalog, 'solutions.json')
    expect(catalog.solutions.map((r) => r.id)).toEqual(['leaderboard', 'other'])
    expect(catalog.facets.useCases).toEqual([{ value: 'Change data capture', count: 1 }])
    expect(catalog.facets.industries).toEqual([{ value: 'Gaming', count: 1 }])
    // Real-time analytics is on both, so it is not a filter. It is still on
    // the records, which is what the page shows and the search matches.
    expect(catalog.solutions.map((r) => r.useCases)).toEqual([
      ['Real-time analytics', 'Change data capture'], ['Real-time analytics'],
    ])
  })

  test('a published solution with no use case warns, because it lands under nothing', async () => {
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-use-cases': undefined } })
    const result = await run({ solutions: [solution], facetsText: VOCAB })
    expect(result.logger.warn.mock.calls.map((c) => c[0]).join('\n')).toMatch(/page-solution-use-cases is empty/)
  })
})

describe('solutions-catalog: facets only appear when they discriminate', () => {
  const { discriminating } = outputs

  test('a value on every solution is dropped, because ticking it changes nothing', () => {
    expect(discriminating([{ value: 'a', count: 3 }, { value: 'b', count: 1 }], 3))
      .toEqual([{ value: 'b', count: 1 }])
    expect(discriminating([{ value: 'a', count: 3 }, { value: 'b', count: 3 }], 3)).toEqual([])
  })

  test('a value on one solution is kept: many to one is the narrowing a facet is for', () => {
    expect(discriminating([{ value: 'only', count: 1 }], 4)).toEqual([{ value: 'only', count: 1 }])
    expect(discriminating([], 4)).toEqual([])
  })

  test('a one-solution catalog has nothing to narrow, so every group empties', () => {
    expect(discriminating([{ value: 'a', count: 1 }, { value: 'b', count: 1 }], 1)).toEqual([])
  })
})

describe('solutions-catalog: the Category facet', () => {
  test('counts the authored leaf categories, never the parents normalizeCategories adds', async () => {
    const a = makeSolution('alpha', { attrs: { 'page-categories': 'Stream Processing, Clients' } })
    const b = makeSolution('beta', { attrs: { 'page-categories': 'Iceberg, Schema Registry', 'page-solution-featured': 'false' } })
    const result = await run({ solutions: [a, b] })
    const catalog = addedFile(result.siteCatalog, 'solutions.json')
    // The records still carry the parents, so a facet value always filters.
    expect(catalog.solutions.find((s) => s.id === 'alpha').categories).toEqual(['Stream Processing', 'Clients', 'Development'])
    expect(catalog.solutions.find((s) => s.id === 'beta').categories).toEqual(['Iceberg', 'Schema Registry', 'Deployment'])
    const values = catalog.facets.categories.map((f) => f.value)
    expect(values).toEqual(['Clients', 'Iceberg', 'Schema Registry', 'Stream Processing'])
    expect(values).not.toContain('Development')
    expect(values).not.toContain('Deployment')
  })

  test('a broad parent written by hand stays out of the facet too', async () => {
    const a = makeSolution('alpha', { attrs: { 'page-categories': 'Development, Clients' } })
    const b = makeSolution('beta', { attrs: { 'page-categories': 'Iceberg, rpk', 'page-solution-featured': 'false' } })
    const result = await run({ solutions: [a, b] })
    const values = addedFile(result.siteCatalog, 'solutions.json').facets.categories.map((f) => f.value)
    expect(values).toEqual(['Clients', 'Iceberg', 'rpk'])
  })

  test('buildCatalog falls back to categories when no leaf map is given', () => {
    const rec = (id, categories) => ({ id, status: 'published', categories, industries: [], useCases: [], technologies: [], platforms: [] })
    const catalog = outputs.buildCatalog([rec('a', ['X', 'P']), rec('b', ['Y', 'P'])])
    expect(catalog.facets.categories.map((f) => f.value)).toEqual(['X', 'Y'])
  })
})

describe('solutions-catalog: repository visibility', () => {
  test('by default no output names the private repository', async () => {
    const result = await run()
    const overview = result.solutions[0].pages[0]
    const catalogText = result.siteCatalog.addFile.mock.calls.find(([f]) => f.out.path.endsWith('solutions.json'))[0].contents.toString('utf8')
    expect(catalogText).not.toContain('redpanda-data/solutions')
    for (const page of result.solutions[0].pages) {
      expect(attr(page, 'page-solution')).not.toContain('redpanda-data/solutions')
      expect(attr(page, 'page-solution-repo')).toBeUndefined()
    }
    const componentAttr = result.catalog.getComponent('home').versions[0].asciidoc.attributes['solutions-catalog']
    expect(componentAttr).not.toContain('redpanda-data/solutions')
    // The download itself still works: id, version, download mode and files are all there.
    expect(json(overview, 'page-solution')).toMatchObject({ id: 'leaderboard', version: 'v1.2.3', download: 'authenticated' })
  })

  test('public_repo: true publishes the repository everywhere', async () => {
    const result = await run({ config: { public_repo: true } })
    const overview = result.solutions[0].pages[0]
    expect(json(overview, 'page-solution').repo).toBe('redpanda-data/solutions')
    expect(attr(result.solutions[0].pages[1], 'page-solution-repo')).toBe('redpanda-data/solutions')
    expect(addedFile(result.siteCatalog, 'solutions.json').solutions[0].repo).toBe('redpanda-data/solutions')
  })

  test('the release check still knows the repository when it is private', async () => {
    const octokit = { rest: { repos: { getReleaseByTag: jest.fn(async () => ({ data: { assets: [{ name: 'leaderboard-v1.2.3.zip' }] } })) } } }
    const result = await run({ hooks: ['contentClassified', 'documentsConverted'] })
    const record = collect.collectSolutions(result.catalog).solutions[0]
    await extension.checkReleases([record], result.logger, octokit)
    expect(octokit.rest.repos.getReleaseByTag).toHaveBeenCalledWith({ owner: 'redpanda-data', repo: 'solutions', tag: 'leaderboard/v1.2.3' })
  })
})

describe('solutions-catalog: link fragments', () => {
  const withLink = (href, status = 'published') => makeSolution('leaderboard', {
    attrs: { 'page-solution-status': status },
    stepHtml: { 'build-leaderboard': STEP_HTML('b', `<h2 id="verify">Verify</h2><p>See <a href="${href}" class="xref page">the table</a>.</p>`) },
  })
  const warnings = (result) => result.logger.warn.mock.calls.map((c) => c[0]).join('\n')

  test('a published fragment that matches no id is fatal, with the site-style id as the fix', async () => {
    await expect(run({ solutions: [withLink('../take-to-production/#_prod_security')] })).rejects.toThrow(
      /build-leaderboard\.adoc links to \/solutions\/leaderboard\/take-to-production\/#_prod_security, but that page has no id "_prod_security"; use #prod-security/
    )
  })

  test('a draft gets the same finding as a warning, and the build goes on', async () => {
    const result = await run({ solutions: [makeSolution('live'), withLink('../take-to-production/#_prod_security', 'draft')] })
    expect(warnings(result)).toMatch(/leaderboard: build-leaderboard\.adoc links to \/solutions\/leaderboard\/take-to-production\/#_prod_security.*use #prod-security/)
  })

  test('a fragment that matches a section id passes', async () => {
    const result = await run({ solutions: [withLink('../take-to-production/#prod-security')] })
    expect(warnings(result)).not.toMatch(/has no id/)
  })

  test('fragments on the production page are checked too', async () => {
    const solution = makeSolution('leaderboard', { productionHtml: PRODUCTION_PAGE_HTML().replace('</article>', '<a href="../verify-end-to-end/#nowhere">x</a></article>') })
    await expect(run({ solutions: [solution] })).rejects.toThrow(/take-to-production\.adoc links to \/solutions\/leaderboard\/verify-end-to-end\/#nowhere/)
  })

  test('same-page fragments and other pages in the build are checked too', async () => {
    await expect(run({ solutions: [withLink('#nowhere')] })).rejects.toThrow(/links to \/solutions\/leaderboard\/build-leaderboard\/#nowhere/)
    await expect(run({ solutions: [withLink('#verify')] })).resolves.toBeTruthy()
  })

  test('a fragment into a Product Docs page warns by default and is fatal with strict', async () => {
    const link = '/streaming/26.2/develop/consumer-offsets/#gone'
    const result = await run({ solutions: [withLink(link)] })
    expect(warnings(result)).toMatch(/links to \/streaming\/26.2\/develop\/consumer-offsets\/#gone, but that page has no id "gone"/)
    await expect(run({ solutions: [withLink(link)], config: { strict: true } })).rejects.toThrow(/links to \/streaming\/26.2\/develop\/consumer-offsets\/#gone/)
    await expect(run({ solutions: [withLink(link)], env: { SOLUTIONS_STRICT: 'true' } })).rejects.toThrow(/#gone/)
  })

  test('links that do not land on a page in this build are not checked', async () => {
    await expect(run({ solutions: [withLink('https://example.com/page/#anything')] })).resolves.toBeTruthy()
    await expect(run({ solutions: [withLink('/not/a/page/#anything')] })).resolves.toBeTruthy()
  })

  test('siteStyleId and brokenFragments are pure', () => {
    expect(validate.siteStyleId('_extend_this_solution')).toBe('extend-this-solution')
    const target = { pub: { url: '/t/' }, contents: Buffer.from('<h2 id="metrics">Metrics</h2><a id="anchor"></a>') }
    const page = { pub: { url: '/p/' }, contents: Buffer.from('<a href="../t/#metrics">a</a><a href="../t/#anchor">b</a><a href="../t/#_metrics">c</a>') }
    const found = validate.brokenFragments(page, (u) => (u === '/t/' ? target : null))
    expect(found).toEqual([{ href: '../t/#_metrics', fragment: '_metrics', target: '/t/', component: null, suggestion: 'metrics' }])
  })
})

// ---------------------------------------------------------------------------

const warningsOf = (result) => result.logger.warn.mock.calls.map((c) => c[0]).join('\n')
const noRelatedDocs = (s) => { delete s.pages[0].asciidoc.attributes['page-solution-related-docs']; return s }
// The overview's Related docs list as Asciidoctor renders it.
const RELATED_DOCS = (items) =>
  '<div class="sect1"><h2 id="related-docs">Related docs</h2><div class="sectionbody"><div class="ulist"><ul>' +
  items.map(([href, title, rest]) => `<li><p><a href="${href}" class="xref page">${title}</a> ${rest}</p></li>`).join('') +
  '</ul></div></div></div>'
const OFFSETS_HREF = '../../streaming/26.2/develop/consumer-offsets/'

describe('solutions-catalog: the Category facet does not repeat another axis', () => {
  const rec = (id, { categories = [], useCases = [], technologies = [] } = {}) =>
    ({ id, status: 'published', categories, useCases, technologies, industries: [], platforms: [] })

  test('a category selecting the same solutions as a use case or technology is dropped', () => {
    const catalog = outputs.buildCatalog([
      rec('a', { categories: ['Iceberg', 'Clients'], useCases: ['Data lakehouse'], technologies: ['Postgres'] }),
      rec('b', { categories: ['Schema Registry', 'Clients'], useCases: ['Gaming'], technologies: ['Go'] }),
      rec('c', { categories: ['Kafka Migration'], useCases: ['Migration'], technologies: ['Go'] }),
    ])
    // Iceberg = {a} = Data lakehouse; Schema Registry = {b} = Gaming;
    // Kafka Migration = {c} = Migration. Clients = {a, b} matches nothing else.
    expect(catalog.facets.categories.map((f) => f.value)).toEqual(['Clients'])
    // The other axes are untouched.
    expect(catalog.facets.useCases.map((f) => f.value)).toEqual(['Data lakehouse', 'Gaming', 'Migration'])
  })

  test('two categories with the same solutions are both kept', () => {
    const catalog = outputs.buildCatalog([
      rec('a', { categories: ['X', 'Y'], useCases: ['U'], technologies: ['T'] }),
      rec('b', { categories: ['Z'], useCases: ['U'], technologies: ['T'] }),
    ])
    expect(catalog.facets.categories.map((f) => f.value)).toEqual(['X', 'Y', 'Z'])
  })

  test('redundantValues keeps counts and order', () => {
    const records = [rec('a', { categories: ['P', 'Q'], technologies: ['Go'] }), rec('b', { categories: ['P'], technologies: ['Rust'] })]
    const pick = (r) => r.categories
    expect(outputs.redundantValues([{ value: 'P', count: 2 }, { value: 'Q', count: 1 }], records, pick, [(r) => r.technologies]))
      .toEqual([{ value: 'P', count: 2 }])
  })
})

describe('solutions-catalog: zero-match categories warn', () => {
  test('a category no eligible page carries is a warning, not only an info line', async () => {
    const solution = noRelatedDocs(makeSolution('leaderboard', { attrs: { 'page-categories': 'rpk, Iceberg' } }))
    const docs = [makeDoc({ relative: 'iceberg.adoc', attrs: { 'page-categories': 'Iceberg' } })]
    const result = await run({ solutions: [solution], docs, relationshipsText: 'relationships: []' })
    expect(warningsOf(result)).toMatch(/leaderboard: page-categories rpk matches no eligible doc page/)
  })
})

describe('solutions-catalog: ranking among explicit edges', () => {
  test('equal scores break on shared leaf categories before dates and titles', async () => {
    // Both list the page explicitly (1.0). alpha shares one leaf with the doc,
    // zulu two, so zulu ranks first despite the alphabet and an older date.
    const alpha = makeSolution('alpha', { attrs: { 'page-categories': 'Clients, Iceberg', 'page-solution-featured': 'false', 'page-git-modified-date': '2026-09-01' } })
    const zulu = makeSolution('zulu', { attrs: { 'page-categories': 'Clients, Stream Processing', 'page-solution-featured': 'false', 'page-git-modified-date': '2026-01-01' } })
    const result = await run({ solutions: [alpha, zulu], relationshipsText: 'relationships: []' })
    expect(json(result.docs[0], 'page-related-solutions').map((r) => r.id)).toEqual(['zulu', 'alpha'])
  })

  test('an explicit edge cut by max_related stays in the graph and warns', async () => {
    const solutions = ['alpha', 'bravo', 'charlie', 'delta'].map((id) => makeSolution(id, { attrs: { 'page-solution-featured': 'false', 'page-git-modified-date': '2026-01-01' } }))
    const result = await run({ solutions, relationshipsText: 'relationships: []' })
    expect(json(result.docs[0], 'page-related-solutions').map((r) => r.id)).toEqual(['alpha', 'bravo', 'charlie'])
    const delta = addedFile(result.siteCatalog, 'solutions-graph.json').edges.find((e) => e.solution === 'delta')
    expect(delta).toMatchObject({ provenance: 'explicit', shown: false })
    expect(warningsOf(result)).toMatch(/streaming:develop:consumer-offsets\.adoc: 4 solutions list this page in page-solution-related-docs but max_related is 3; hidden: delta/)
  })

  test('a category edge cut by max_related does not warn', async () => {
    const solutions = ['alpha', 'bravo', 'charlie', 'delta'].map((id) => noRelatedDocs(makeSolution(id, { attrs: { 'page-solution-featured': 'false' } })))
    const result = await run({ solutions, relationshipsText: 'relationships: []' })
    expect(warningsOf(result)).not.toMatch(/max_related is 3; hidden/)
  })

  test('computeRelatedSolutions returns the warning for a direct caller', () => {
    const sol = (id) => ({ id, title: id, url: `/${id}/`, status: 'published', featured: false, categories: [], platforms: ['self-managed'], technologies: [], relatedDocKeys: new Set(['d']) })
    const { warnings } = relationships.computeRelatedSolutions({
      docs: [{ key: 'd', url: '/d/', categories: [], deployment: '' }],
      solutions: [sol('a'), sol('b')],
      relationships: [],
      categoryMap: null,
      maxRelated: 1,
    })
    expect(warnings).toEqual(['d: 2 solutions list this page in page-solution-related-docs but max_related is 1; hidden: b'])
  })
})

describe('solutions-catalog: the reader-facing why', () => {
  test('an explicit edge carries the overview\'s Related docs sentence', async () => {
    const solution = makeSolution('leaderboard', {
      overviewHtml: OVERVIEW_HTML('x', RELATED_DOCS([[OFFSETS_HREF, 'Consumer Offsets', 'explains the <code>group</code> mechanics every step relies on.']])),
    })
    const result = await run({ solutions: [solution] })
    const [rec] = json(result.docs[0], 'page-related-solutions')
    expect(rec.why).toBe('Consumer Offsets explains the group mechanics every step relies on.')
    expect(rec.reason).toBe('listed in page-solution-related-docs')
    expect(warningsOf(result)).not.toMatch(/has no item in == Related docs/)
  })

  test('without a sentence the explicit edge falls back to the relationships.yml reason, and warns', async () => {
    const text = 'relationships:\n  - solution: leaderboard\n    doc: streaming:develop:consumer-offsets.adoc\n    status: approved\n    reason: the leaderboard resumes from committed offsets\n'
    const result = await run({ relationshipsText: text })
    expect(json(result.docs[0], 'page-related-solutions')[0].why).toBe('the leaderboard resumes from committed offsets')
    expect(warningsOf(result)).toMatch(/leaderboard: page-solution-related-docs entry "streaming:develop:consumer-offsets\.adoc" has no item in == Related docs/)
  })

  test('a category edge says which leaf categories it uses; an approved edge gives its reason', async () => {
    const category = noRelatedDocs(makeSolution('category-one'))
    const approved = noRelatedDocs(makeSolution('approved-one', { attrs: { 'page-categories': 'rpk' } }))
    const text = 'relationships:\n  - solution: approved-one\n    doc: streaming:develop:consumer-offsets.adoc\n    status: approved\n    reason: same failure mode\n'
    const result = await run({ solutions: [category, approved], relationshipsText: text })
    const recs = json(result.docs[0], 'page-related-solutions')
    expect(recs.find((r) => r.id === 'category-one').why).toBe('Uses Stream Processing, Clients')
    expect(recs.find((r) => r.id === 'approved-one').why).toBe('same failure mode')
    expect(relationships.formatCategoryWhy({ sharedLeaves: [], sharedParents: ['Development'] })).toBe('')
  })

  test('relatedDocLines reads the list items, their first link, and their own text', () => {
    const html = OVERVIEW_HTML('x', RELATED_DOCS([[OFFSETS_HREF, 'A', 'is one.'], ['#streaming:develop:gone.adoc', 'B', 'is unresolved.']]))
    expect(collect.relatedDocLines(html, '/solutions/leaderboard/')).toEqual([
      { pathname: '/streaming/26.2/develop/consumer-offsets/', text: 'A is one.' },
      { pathname: null, text: 'B is unresolved.' },
    ])
    expect(collect.relatedDocLines('<h2>Other</h2><ul><li>x</li></ul>')).toEqual([])
  })
})

describe('solutions-catalog: Related docs list and attribute agree', () => {
  const other = makeDoc({ relative: 'other.adoc', attrs: { 'page-categories': 'rpk' } })
  const listed = (status = 'published') => makeSolution('leaderboard', {
    attrs: { 'page-solution-status': status },
    overviewHtml: OVERVIEW_HTML('x', RELATED_DOCS([
      [OFFSETS_HREF, 'Consumer Offsets', 'is listed in both.'],
      ['../../streaming/26.2/develop/other/', 'Other', 'is only in the list.'],
      ['build-leaderboard/', 'Build', 'is a step of this solution, not a related doc.'],
    ])),
  })

  test('a doc in the list but not the attribute is fatal once published', async () => {
    await expect(run({ solutions: [listed()], docs: [makeDoc(), other] })).rejects.toThrow(
      /== Related docs links streaming:develop:other\.adoc but page-solution-related-docs does not list it/
    )
  })

  test('on a draft it is a warning, and links to the solution\'s own steps never count', async () => {
    const result = await run({ solutions: [makeSolution('live'), listed('draft')], docs: [makeDoc(), other], config: { include_drafts: true } })
    expect(warningsOf(result)).toMatch(/leaderboard: == Related docs links streaming:develop:other\.adoc/)
    expect(warningsOf(result)).not.toMatch(/links solutions:/)
  })
})

describe('solutions-catalog: Cloud readers', () => {
  const cloudComponent = () => {
    const v = { version: '', asciidoc: { attributes: { 'env-cloud': true } } }
    return { name: 'cloud', title: 'Cloud', latest: v, versions: [v] }
  }
  const stub = (relative, include) => {
    const page = makeDoc({ component: 'cloud', version: '', module: 'develop', relative, attrs: { 'env-cloud': true, 'page-categories': 'rpk' } })
    // At contentClassified a page's contents are still its AsciiDoc source.
    page.contents = Buffer.from(`= Stub\n:description: x\n\n${include}\n`)
    return page
  }
  const offsetsStub = () => stub('consume-data/consumer-offsets.adoc', 'include::streaming:develop:consumer-offsets.adoc[tag=single-source]')

  test('the single-sourced Cloud twin of an explicit doc gets the explicit edge, the same why, and no relatedDocs entry', async () => {
    const twin = offsetsStub()
    const solution = makeSolution('leaderboard', {
      overviewHtml: OVERVIEW_HTML('x', RELATED_DOCS([[OFFSETS_HREF, 'Consumer Offsets', 'explains the mechanics.']])),
    })
    const result = await run({ solutions: [solution], docs: [makeDoc(), twin], components: makeComponents([cloudComponent()]) })
    const [rec] = json(twin, 'page-related-solutions')
    expect(rec).toMatchObject({ id: 'leaderboard', provenance: 'explicit', score: 1, why: 'Consumer Offsets explains the mechanics.' })
    expect(rec.reason).toBe('listed in page-solution-related-docs as streaming:develop:consumer-offsets.adoc, which this page single-sources')
    expect(json(solution.pages[0], 'page-solution').relatedDocs.map((d) => d.id)).toEqual(['streaming:develop:consumer-offsets.adoc'])
    expect(warningsOf(result)).not.toMatch(/Cloud readers get no explicit recommendation/)
  })

  test('a self-managed-only solution does not reach the twin', async () => {
    const twin = offsetsStub()
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-platforms': 'self-managed' } })
    await run({ solutions: [solution], docs: [makeDoc(), twin], components: makeComponents([cloudComponent()]) })
    expect(attr(twin, 'page-related-solutions')).toBeUndefined()
  })

  test('a Cloud solution whose related docs reach no Cloud page warns', async () => {
    const result = await run({ components: makeComponents([cloudComponent()]) })
    expect(warningsOf(result)).toMatch(/leaderboard: page-solution-platforms includes cloud but no page-solution-related-docs entry is a Cloud page or has a single-sourced Cloud twin/)
  })

  test('listing the Cloud page itself also counts', async () => {
    const cloudPage = stub('consume-data/consumer-offsets.adoc', 'Body.')
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-related-docs': 'streaming:develop:consumer-offsets.adoc, cloud:develop:consume-data/consumer-offsets.adoc' } })
    const result = await run({ solutions: [solution], docs: [makeDoc(), cloudPage], components: makeComponents([cloudComponent()]) })
    expect(warningsOf(result)).not.toMatch(/Cloud readers get no explicit recommendation/)
  })

  test('collectSingleSourcedTwins maps an included page to the pages in other components that include it', () => {
    const source = makeDoc()
    const twin = offsetsStub()
    const local = makeDoc({ relative: 'local.adoc' })
    local.contents = Buffer.from('include::streaming:develop:consumer-offsets.adoc[]\n')
    const partialOnly = stub('p.adoc', 'include::partial$x.adoc[]\ninclude::streaming:develop:missing.adoc[]')
    const catalog = makeCatalog({ pages: [source, twin, local, partialOnly], components: makeComponents([cloudComponent()]) })
    const twins = collect.collectSingleSourcedTwins(catalog)
    expect([...twins.entries()].map(([k, v]) => [k, [...v]])).toEqual([
      ['streaming:develop:consumer-offsets.adoc', ['cloud:develop:consume-data/consumer-offsets.adoc']],
    ])
  })
})

describe('solutions-catalog: authoring drift', () => {
  test.each([
    ['a description over 140 characters', { description: 'x'.repeat(141) }, /description is 141 characters; the landing card fits 140/],
    ['an everyday tool in technologies', { 'page-solution-technologies': 'Go, rpk, Docker Compose' }, /page-solution-technologies must not list rpk, Docker Compose/],
    ['Redpanda itself in technologies', { 'page-solution-technologies': 'Redpanda, Redpanda Console, Go' }, /must not list Redpanda, Redpanda Console/],
  ])('%s is fatal', async (_name, attrs, rx) => {
    await expect(run({ solutions: [makeSolution('leaderboard', { attrs })] })).rejects.toThrow(rx)
  })

  test('140 characters exactly is fine', async () => {
    await expect(run({ solutions: [makeSolution('leaderboard', { attrs: { description: 'x'.repeat(140) } })] })).resolves.toBeTruthy()
    expect(validate.DESCRIPTION_MAX).toBe(140)
  })

  test('a separately deployed Redpanda product is a technology, even one the taxonomy also names', async () => {
    await expect(run({ solutions: [makeSolution('leaderboard', { attrs: { 'page-solution-technologies': 'Redpanda Connect, Redpanda Migrator, Redpanda Operator, Go' } })] })).resolves.toBeTruthy()
  })

  test('a landing or index page in related docs warns', async () => {
    const index = makeDoc({ relative: 'index.adoc', attrs: { 'page-layout': 'index' } })
    const solution = makeSolution('leaderboard', { attrs: { 'page-solution-related-docs': 'streaming:develop:consumer-offsets.adoc, streaming:develop:index.adoc' } })
    const result = await run({ solutions: [solution], docs: [makeDoc(), index] })
    expect(warningsOf(result)).toMatch(/page-solution-related-docs entry "streaming:develop:index\.adoc" is a landing or index page \(layout index\)/)
  })

  test('related solutions: empty, one-way, and sharing no use case each warn', async () => {
    const facetsText = 'industries: [Gaming]\nuse_cases: [Change data capture, Data lakehouse, Real-time analytics]\n'
    const a = makeSolution('alpha', { attrs: { 'page-solution-related-solutions': 'bravo', 'page-solution-use-cases': 'Change data capture' } })
    const b = makeSolution('bravo', { attrs: { 'page-solution-use-cases': 'Data lakehouse', 'page-solution-featured': 'false' } })
    const c = makeSolution('charlie', { attrs: { 'page-solution-related-solutions': 'delta', 'page-solution-use-cases': 'Real-time analytics', 'page-solution-featured': 'false' } })
    const d = makeSolution('delta', { attrs: { 'page-solution-related-solutions': 'charlie', 'page-solution-use-cases': 'Real-time analytics', 'page-solution-featured': 'false' } })
    const result = await run({ solutions: [a, b, c, d], facetsText })
    const w = warningsOf(result)
    expect(w).toMatch(/bravo: page-solution-related-solutions is empty/)
    expect(w).toMatch(/bravo: alpha lists it in page-solution-related-solutions but bravo does not list alpha back/)
    expect(w).toMatch(/alpha: page-solution-related-solutions lists bravo, but the two share no page-solution-use-cases value/)
    // A symmetric pair that shares a use case is quiet.
    expect(w).not.toMatch(/charlie lists it|delta lists it|charlie.*share no|delta.*share no/)
  })
})

describe('solutions-catalog: build-along files', () => {
  const errorsOf = async (solution) => {
    try {
      await run({ solutions: [solution] })
      return ''
    } catch (err) {
      return err.message
    }
  }
  const warningsOf = (result) => result.logger.warn.mock.calls.map((c) => c[0]).join('\n')

  test('verification.json alone is a valid attachments family', async () => {
    // The negative control for every rule below: the default fixture.
    await expect(run({ solutions: [makeSolution('leaderboard')] })).resolves.toBeTruthy()
  })

  test('any other public attachment is fatal, symlinked code included', async () => {
    const solution = makeSolution('leaderboard', { attachments: ['docker-compose.yml', 'services/leaderboard/main.go'] })
    const message = await errorsOf(solution)
    expect(message).toMatch(/leaderboard: attachments\/docker-compose\.yml is a public attachment; a solution's only attachment is verification\.json/)
    expect(message).toMatch(/leaderboard: attachments\/services\/leaderboard\/main\.go is a public attachment/)
    expect(message).not.toMatch(/attachments\/verification\.json is a public attachment/)
  })

  test('a draft gets no exemption', async () => {
    const draft = makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' }, attachments: ['Makefile.mk'] })
    delete draft.pages[0].asciidoc.attributes['page-solution-related-docs']
    expect(await errorsOf(draft)).toMatch(/sandbox: attachments\/Makefile\.mk is a public attachment/)
  })

  test('a link to verification.json resolves; a link to a deleted attachment is fatal', async () => {
    const ok = makeSolution('leaderboard', {
      overviewHtml: OVERVIEW_HTML('Solution leaderboard', SNIPPET_HTML('docker-compose.yml') + '<a href="_attachments/verification.json">evidence</a>'),
    })
    await expect(run({ solutions: [ok] })).resolves.toBeTruthy()
    const bad = makeSolution('leaderboard', {
      overviewHtml: OVERVIEW_HTML('Solution leaderboard', SNIPPET_HTML('docker-compose.yml') + '<a href="_attachments/docker-compose.yml">compose</a>'),
    })
    expect(await errorsOf(bad)).toMatch(/index\.adoc links to attachment "docker-compose\.yml" which does not exist in the module/)
  })

  test('page-solution-generated-files entries must be real files under solutions/<slug>/', async () => {
    const examples = ['docker-compose.yml', 'services/go.sum', 'services/internal/gamepb/game_events.pb.go']
    const ok = makeSolution('leaderboard', {
      examples,
      attrs: { 'page-solution-generated-files': 'services/go.sum, ./services/internal/gamepb/game_events.pb.go' },
    })
    await expect(run({ solutions: [ok] })).resolves.toBeTruthy()

    const missing = makeSolution('leaderboard', { examples, attrs: { 'page-solution-generated-files': 'services/go.sum, services/go.mod' } })
    const message = await errorsOf(missing)
    expect(message).toMatch(/leaderboard: page-solution-generated-files entry "services\/go\.mod" is not a file under solutions\/leaderboard\//)
    expect(message).not.toMatch(/"services\/go\.sum"/)

    const twice = makeSolution('leaderboard', { examples, attrs: { 'page-solution-generated-files': 'services/go.sum, services/go.sum' } })
    expect(await errorsOf(twice)).toMatch(/page-solution-generated-files lists "services\/go\.sum" more than once/)
  })

  test('the attribute is read into the record as repo paths', async () => {
    const solution = makeSolution('leaderboard', { examples: ['docker-compose.yml', 'services/go.sum'], attrs: { 'page-solution-generated-files': ' ./services/go.sum ' } })
    const collected = collect.collectSolutions(makeCatalog({ pages: [makeLanding(), ...solution.pages], attachments: [...solution.attachments, ...solution.examples] }))
    const record = collected.solutions[0]
    expect(record.generatedFiles).toEqual(['services/go.sum'])
    expect(record.exampleFiles).toEqual(['docker-compose.yml', 'services/go.sum'])
    expect(record.attachmentFiles).toEqual(['verification.json'])
  })

  const OVERVIEW_SOURCE = (body) => `= Solution leaderboard\n:page-layout: solution\n\n${body}\n`

  test('a file included in full that no code block carries warns with page and line', async () => {
    // The include sits outside a listing block, so provenance never stamps it.
    const solution = makeSolution('leaderboard', { examples: ['docker-compose.yml', 'Makefile'] })
    const result = await run({
      solutions: [solution],
      sources: {
        'leaderboard/index.adoc': OVERVIEW_SOURCE('[source,yaml]\n----\ninclude::example$docker-compose.yml[]\n----\n\ninclude::example$Makefile[]'),
      },
    })
    expect(warningsOf(result)).toMatch(/leaderboard: index\.adoc:9 includes example\$Makefile in full, but no rendered code block carries it, so it is missing from the download allowlist \(files\)/)
    // docker-compose.yml is rendered in a stamped block: no warning for it.
    expect(warningsOf(result)).not.toMatch(/example\$docker-compose\.yml in full/)
  })

  test('only whole-file includes of resolvable, non-scaffolding files count', async () => {
    const solution = makeSolution('leaderboard', { examples: ['docker-compose.yml', 'Makefile', 'steps/start/commands.sh', 'main.go'] })
    const result = await run({
      solutions: [solution],
      sources: {
        'leaderboard/start-environment.adoc': [
          '= Start', '',
          'include::example$Makefile[tags=topics]',
          'include::example$steps/start/commands.sh[]',
          'include::example${dir}/main.go[]',
          'include::example$not-there.go[]',
          '// include::example$main.go[]',
          '////', 'include::example$main.go[tags=**]', '////',
        ].join('\n'),
      },
    })
    expect(warningsOf(result)).not.toMatch(/in full, but no rendered code block/)
  })

  test('tags=** is a whole-file include', async () => {
    const solution = makeSolution('leaderboard', { examples: ['docker-compose.yml', 'main.go'] })
    const result = await run({
      solutions: [solution],
      sources: { 'leaderboard/build-leaderboard.adoc': '= Build\n\ninclude::example$main.go[tags=**]' },
    })
    expect(warningsOf(result)).toMatch(/leaderboard: build-leaderboard\.adoc:3 includes example\$main\.go in full/)
  })

  test('fullExampleIncludes and isFullIncludeAttrlist', () => {
    expect(collect.isFullIncludeAttrlist('')).toBe(true)
    expect(collect.isFullIncludeAttrlist('tags=**')).toBe(true)
    expect(collect.isFullIncludeAttrlist('tag="**"')).toBe(true)
    expect(collect.isFullIncludeAttrlist('tags=main')).toBe(false)
    expect(collect.isFullIncludeAttrlist('tags=*')).toBe(false)
    expect(collect.isFullIncludeAttrlist('lines=1..5')).toBe(false)
    expect(collect.fullExampleIncludes('a\ninclude::example$./x/y.go[]\ninclude::partial$p.adoc[]\ninclude::example$z.sh[tags=a]')).toEqual([{ path: 'x/y.go', line: 2 }])
    expect(collect.fullExampleIncludes(Buffer.from('include::example$a.yml[]'))).toEqual([{ path: 'a.yml', line: 1 }])
  })

  test('buildAlongFindings without collected includes or examples stays quiet', () => {
    expect(validate.buildAlongFindings({ id: 'x', attachmentFiles: ['verification.json'], files: [] })).toEqual({ errors: [], warnings: [] })
  })
})

describe('solutions-catalog: the kubernetes platform', () => {
  test('kubernetes is an allowed platform, but a solution that sets none is never assumed to run there', () => {
    expect(collect.ENUMS.platforms).toBeUndefined()
    expect(collect.FALLBACK_PLATFORMS).toEqual(['self-managed', 'cloud', 'kubernetes'])
    expect(collect.DEFAULT_PLATFORMS).toEqual(['self-managed', 'cloud'])
  })
})

// TEMPORARY, preview only: draft_downloads marks included drafts as
// downloadable from their draft release. Remove with the setting at go-live.
describe('solutions-catalog: draft_downloads (preview only)', () => {
  const sandbox = () => makeSolution('sandbox', { attrs: { 'page-solution-status': 'draft' } })
  const recordOf = (result, id) => addedFile(result.siteCatalog, 'solutions.json').solutions.find((s) => s.id === id)

  test('marks included drafts, and only drafts', async () => {
    const result = await run({ solutions: [makeSolution('leaderboard'), sandbox()], config: { include_drafts: true, draft_downloads: true } })
    expect(recordOf(result, 'sandbox').draftDownloads).toBe(true)
    expect(recordOf(result, 'leaderboard')).not.toHaveProperty('draftDownloads')
    expect(warningsOf(result)).toMatch(/draft_downloads is on/)
  })

  test('reads SOLUTIONS_DRAFT_DOWNLOADS, and does nothing without include_drafts', async () => {
    const env = await run({ solutions: [makeSolution('leaderboard'), sandbox()], env: { SOLUTIONS_INCLUDE_DRAFTS: 'true', SOLUTIONS_DRAFT_DOWNLOADS: 'true' } })
    expect(recordOf(env, 'sandbox').draftDownloads).toBe(true)
    const off = await run({ solutions: [makeSolution('leaderboard'), sandbox()], config: { include_drafts: true } })
    expect(recordOf(off, 'sandbox')).not.toHaveProperty('draftDownloads')
    const noDrafts = await run({ solutions: [makeSolution('leaderboard'), sandbox()], config: { draft_downloads: true } })
    expect(recordOf(noDrafts, 'sandbox')).toBeUndefined()
    expect(warningsOf(noDrafts)).not.toMatch(/draft_downloads is on/)
  })
})

describe('solutions-catalog: with the docs taxonomy', () => {
  const { parseTaxonomy } = require('../../extension-utils/taxonomy')
  const taxonomy = parseTaxonomy(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'taxonomy', 'taxonomy.yml')))
  const facetAttrs = { 'page-solution-use-cases': 'Stream processing', 'page-solution-technologies': 'Postgres, Redpanda Connect', 'page-categories': 'Clients' }
  const solution = (attrs) => makeSolution('leaderboard', { attrs: { ...facetAttrs, ...attrs } })

  test('an unknown use case is fatal, with the taxonomy as the vocabulary', async () => {
    await expect(run({ taxonomy, solutions: [solution({ 'page-solution-use-cases': 'Data mesh' })] }))
      .rejects.toThrow(/page-solution-use-cases value 'Data mesh' is not in the taxonomy/)
  })

  test('an unknown platform is fatal; self-managed is the docker concept', async () => {
    await expect(run({ taxonomy, solutions: [solution({ 'page-solution-platforms': 'mainframe' })] })).rejects.toThrow(/page-solution-platforms value 'mainframe'/)
    const result = await run({ taxonomy, solutions: [solution()] })
    const catalog = addedFile(result.siteCatalog, 'solutions.json')
    expect(catalog.solutions[0].platforms).toEqual(['self-managed', 'cloud'])
    expect(catalog.solutions[0].concepts.platforms.map((p) => p.id)).toEqual(['docker', 'cloud'])
    expect(catalog.taxonomy.technologies.find((t) => t.id === 'redpanda-connect').component).toBe('connect')
  })

  test('a deprecated category warns and still builds', async () => {
    const result = await run({ taxonomy, solutions: [solution({ 'page-categories': 'Clients, Iceberg' })] })
    expect(warningsOf(result)).toContain("leaderboard: page-categories value 'Iceberg' is deprecated; use 'Iceberg Topics' instead")
  })

  test('a use case the doc carries as a category now counts toward the edge', async () => {
    // Clients is a legacy category the fixture taxonomy lacks: it counts as a
    // topic, as the pseudo-concept category:Clients. The use case is strong.
    const docs = [makeDoc({ relative: 'unlisted.adoc', attrs: { 'page-categories': 'Stream Processing, Clients' } })]
    const solutions = [noRelatedDocs(solution())]
    const before = addedFile((await run({ docs, solutions })).siteCatalog, 'solutions-graph.json')
    const after = addedFile((await run({ docs, solutions: [noRelatedDocs(solution())], taxonomy })).siteCatalog, 'solutions-graph.json')
    expect(before.edges[0]).toMatchObject({ score: 0.4, shown: false })
    expect(after.edges[0]).toMatchObject({ score: 0.5, shown: false, shared: { leaves: ['stream-processing', 'category:Clients'], broader: [], strong: ['stream-processing'] } })
  })

  test('a solution that writes Cloud gets the Cloud-reach warning, as one that writes cloud does', async () => {
    const cloudComponent = () => {
      const v = { version: '', asciidoc: { attributes: { 'env-cloud': true } } }
      return { name: 'cloud', title: 'Cloud', latest: v, versions: [v] }
    }
    const warns = async (platforms) => warningsOf(await run({ taxonomy, components: makeComponents([cloudComponent()]), solutions: [solution({ 'page-solution-platforms': platforms })] }))
    expect(await warns('self-managed, Cloud')).toMatch(/leaderboard: page-solution-platforms includes cloud but no page-solution-related-docs entry is a Cloud page/)
    expect(await warns('self-managed, Redpanda Cloud')).toMatch(/Cloud readers get no explicit recommendation/)
    // Control: a solution with no Cloud platform is not warned.
    expect(await warns('self-managed')).not.toMatch(/Cloud readers get no explicit recommendation/)
  })

  test('coverage counts what a page authored, not the parents validate-attributes added', async () => {
    // As validate-attributes leaves a page: page-categories rewritten with the
    // legacy parent, the authored list kept beside it.
    const docs = [makeDoc({ relative: 'unlisted.adoc', attrs: { 'page-categories': 'Stream Processing, Clients, Development', 'page-categories-authored': 'Stream Processing, Clients' } })]
    const coverageOf = async (opts) => addedFile((await run({ docs, solutions: [noRelatedDocs(solution({ 'page-categories': 'Clients, Development' }))], ...opts })).siteCatalog, 'solutions-graph.json').coverage.solutions.leaderboard.categories
    expect((await coverageOf({ taxonomy })).Development.pages).toBe(0)
    expect((await coverageOf({ taxonomy })).Clients.pages).toBe(1)
    // Control: without the taxonomy, coverage reads page-categories as before.
    expect((await coverageOf({})).Development.pages).toBe(1)
  })

  test('publishes doc-concepts.json, and scoring it gives the edges in solutions-graph.json', async () => {
    const recsIndex = require('../../extensions/solutions-catalog/recs-index')
    const docs = [
      makeDoc(),
      makeDoc({ relative: 'unlisted.adoc', attrs: { 'page-categories': 'Stream Processing, Clients' } }),
      makeDoc({ relative: 'pg.adoc', attrs: { 'page-categories': 'Stream Processing, PostgreSQL' } }),
    ]
    const result = await run({ taxonomy, docs, solutions: [solution()] })
    const index = addedFile(result.siteCatalog, 'assets/data/doc-concepts.json')
    const graph = addedFile(result.siteCatalog, 'assets/data/solutions-graph.json')
    expect(index).toMatchObject({ version: 1, siteUrl: 'https://docs.redpanda.com', settings: graph.settings })
    expect(index.latestVersions).toMatchObject({ streaming: '26.2', home: '' })
    expect(index.docs.map((d) => d.id)).toEqual(['streaming:develop:consumer-offsets.adoc', 'streaming:develop:pg.adoc', 'streaming:develop:unlisted.adoc'])
    expect(index.docs.find((d) => d.id === 'streaming:develop:pg.adoc')).toMatchObject({ title: 'pg.adoc', concepts: { 'stream-processing': 'direct', postgresql: 'direct' } })
    expect(index.solutions.map((x) => x.id)).toEqual(['leaderboard'])
    const read = recsIndex.readDocConceptsIndex(index)
    const { edges } = relationships.computeRelatedSolutions({ ...read, taxonomy, categoryMap: createCategoryMap(VALID_CATEGORIES), maxRelated: read.settings.maxRelated, minScore: read.settings.minScore })
    const shape = (list) => list.map(({ doc, solution, provenance, score, shown, rank, reason }) => ({ doc, solution, provenance, score, shown, rank, reason }))
    expect(shape(edges)).toEqual(shape(graph.edges))
    expect(graph.edges.some((e) => e.shown && e.provenance === 'category')).toBe(true)
  })

  test('without the taxonomy there is no doc-concepts.json', async () => {
    const result = await run({ solutions: [solution()] })
    expect(addedFile(result.siteCatalog, 'assets/data/doc-concepts.json')).toBeUndefined()
  })

  test('verification runs are keyed by deployment concept IDs, except the base run', () => {
    expect(collect.verificationPlatforms()).toEqual(['cloud', 'kubernetes'])
    expect(collect.verificationPlatforms(taxonomy)).toEqual(['cloud', 'redpanda-self-managed', 'kubernetes', 'linux'])
    const file = { contents: Buffer.from(JSON.stringify({ ...MANIFEST, linux_verify_script: 'PASS (9/9)', kubernetes_run_at: '2026-10-13T18:00:00Z' })) }
    expect(collect.parseVerification(file).verified.runs).toEqual({ kubernetes: { runAt: '2026-10-13T18:00:00Z' } })
    expect(collect.parseVerification(file, { platforms: collect.verificationPlatforms(taxonomy) }).verified.runs).toEqual({
      kubernetes: { runAt: '2026-10-13T18:00:00Z' },
      linux: { verifyScript: 'PASS (9/9)' },
    })
  })

  test('a linux run reaches the record only with the taxonomy', async () => {
    const verification = JSON.stringify({ ...MANIFEST, linux_verify_script: 'PASS (9/9)' })
    const runsOf = async (opts) => addedFile((await run({ ...opts, solutions: [makeSolution('leaderboard', { attrs: facetAttrs, verification })] })).siteCatalog, 'solutions.json').solutions[0].verified.runs
    expect(await runsOf({})).toBeUndefined()
    expect(await runsOf({ taxonomy })).toEqual({ linux: { verifyScript: 'PASS (9/9)' } })
  })

  test('manifest platforms resolve through the deployment scheme', async () => {
    const withPlatforms = (platforms) => makeSolution('leaderboard', {
      attrs: { ...facetAttrs, 'page-solution-platforms': 'self-managed' },
      verification: JSON.stringify({ ...MANIFEST, platforms }),
    })
    // docker is what self-managed means, so the run covers the page's claim.
    expect(warningsOf(await run({ taxonomy, solutions: [withPlatforms(['docker'])] }))).not.toMatch(/verification\.json platforms|verified only/)
    expect(warningsOf(await run({ taxonomy, solutions: [withPlatforms(['mainframe'])] }))).toMatch(/verification\.json platforms contains unknown values: mainframe/)
    expect(warningsOf(await run({ taxonomy, solutions: [withPlatforms(['cloud'])] }))).toMatch(/page-solution-platforms includes self-managed but verification\.json verified only cloud/)
    // Without the taxonomy, docker is not a known value.
    expect(warningsOf(await run({ solutions: [withPlatforms(['docker'])] }))).toMatch(/verification\.json platforms contains unknown values: docker/)
  })
})
