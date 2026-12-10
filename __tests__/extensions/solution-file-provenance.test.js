'use strict'

// Provenance for the download toolbox: every snippet on a solution page that
// came from an `include::example$...` must say which file, and which region of
// it, the reader is looking at.
//
// These tests render through Antora's own AsciiDoc loader, so they exercise the
// real contract this depends on: Antora's include processor pushes the resolved
// file onto the reader carrying its source record and a parent cursor, and
// block source locations exist only when `sourcemap` is set.

const extension = require('../../asciidoc-extensions/add-solution-file-provenance')
const { tagFromDirective } = extension

// @antora/asciidoc-loader is a transitive dependency (via @antora/site-generator),
// so it may not be hoisted. Resolve it the way the repo's other loader-backed
// tests do. If neither path loads it, the error surfaces: a skipped render
// suite would pass without checking anything.
let loadAsciiDoc = null
try {
  loadAsciiDoc = require('@antora/asciidoc-loader')
} catch (_) {
  const { createRequire } = require('module')
  loadAsciiDoc = createRequire(require.resolve('@antora/site-generator'))('@antora/asciidoc-loader')
}
const renderTest = test

const GO = `package main

// tag::handler[]
func handler() {}
// end::handler[]

func main() {}
`
const MAKEFILE = `# tag::topics[]
topics:
	rpk topic create player-events
# end::topics[]
`

function exampleFile (relative, contents, module = 'multiplayer-gaming') {
  return {
    src: {
      component: 'solutions',
      version: '',
      module,
      family: 'example',
      relative,
      basename: relative.split('/').pop(),
      path: `docs/modules/multiplayer-gaming/examples/${relative}`,
    },
    contents: Buffer.from(contents),
  }
}

const EXAMPLES = new Map([
  ['services/leaderboard/main.go', exampleFile('services/leaderboard/main.go', GO)],
  ['Makefile', exampleFile('Makefile', MAKEFILE)],
  [
    'steps/build-leaderboard/expected/leaderboard.txt',
    exampleFile('steps/build-leaderboard/expected/leaderboard.txt', 'player-7  1240\n'),
  ],
  ['steps/build-leaderboard/commands.sh', exampleFile('steps/build-leaderboard/commands.sh', MAKEFILE)],
  ['services/steps/main.go', exampleFile('services/steps/main.go', GO)],
  ['services/unused/main.go', exampleFile('services/unused/main.go', 'package main\n\nfunc unused() {}\n')],
  ['shared/main.go', exampleFile('shared/main.go', GO, 'other-module')],
])

const contentCatalog = {
  resolveResource: (target) => {
    const found = String(target).match(/example\$(.+)$/)
    return found ? EXAMPLES.get(found[1]) : undefined
  },
  getById: () => undefined,
  getByPath: () => undefined,
  getComponent: () => undefined,
}

function makePage (body, { component = 'solutions' } = {}) {
  const path = `docs/modules/multiplayer-gaming/pages/build-leaderboard.adoc`
  return {
    src: { component, version: '', module: 'multiplayer-gaming', family: 'page', relative: 'build-leaderboard.adoc', path },
    contents: Buffer.from(`= Build the leaderboard\n\n${body}`),
    path,
  }
}

function render (body, { component = 'solutions', sourcemap = true } = {}) {
  const page = makePage(body, { component })
  return loadAsciiDoc(page, contentCatalog, { extensions: [extension], sourcemap }).convert()
}

/** The listing blocks of a rendered page, as {classes, file, tag}. */
function listings (html) {
  return [...html.matchAll(/<div class="([^"]*listingblock[^"]*)"([^>]*)>/g)].map(([, classes, attrs]) => ({
    classes,
    file: (attrs.match(/data-solution-file="([^"]*)"/) || [])[1],
    tag: (attrs.match(/data-solution-tag="([^"]*)"/) || [])[1],
  }))
}

const EXCERPT = '[,go]\n----\ninclude::example$services/leaderboard/main.go[tags=handler]\n----\n'
const WHOLE_FILE = '[,go]\n----\ninclude::example$services/leaderboard/main.go[]\n----\n'
const HAND_WRITTEN = '[,bash]\n----\nrpk topic create player-events\n----\n'

describe('solution snippet provenance', () => {
  renderTest('an excerpt carries the file and the tag it selected', () => {
    const [block] = listings(render(EXCERPT))
    expect(block.file).toBe('services/leaderboard/main.go')
    expect(block.tag).toBe('handler')
    expect(block.classes).toContain('sol-snippet')
  })

  renderTest('a whole-file include carries the file and no tag', () => {
    const [block] = listings(render(WHOLE_FILE))
    expect(block.file).toBe('services/leaderboard/main.go')
    expect(block.tag).toBeUndefined()
  })

  renderTest('the singular tag= spelling works too', () => {
    const [block] = listings(render('[,make]\n----\ninclude::example$Makefile[tag=topics]\n----\n'))
    expect(block).toMatchObject({ file: 'Makefile', tag: 'topics' })
  })

  renderTest('a listing that is not an include carries nothing', () => {
    const [block] = listings(render(HAND_WRITTEN))
    expect(block.file).toBeUndefined()
    expect(block.tag).toBeUndefined()
    expect(block.classes).not.toContain('sol-snippet')
  })

  renderTest('a page outside the solutions component carries nothing', () => {
    const html = render(EXCERPT, { component: 'streaming' })
    expect(html).not.toContain('data-solution-file')
    expect(html).not.toContain('sol-snippet')
  })

  renderTest('nothing is emitted without sourcemap, which is why the extension turns it on', () => {
    const html = render(EXCERPT, { sourcemap: false })
    expect(html).not.toContain('data-solution-file')
  })

  renderTest('a selection of several regions names the file but no single tag', () => {
    const [block] = listings(render('[,go]\n----\ninclude::example$services/leaderboard/main.go[tags=handler;main]\n----\n'))
    expect(block.file).toBe('services/leaderboard/main.go')
    expect(block.tag).toBeUndefined()
  })

  renderTest('every snippet on a mixed page is stamped independently, and no marker leaks', () => {
    const html = render(`${EXCERPT}\n${HAND_WRITTEN}\n${WHOLE_FILE}\n[,make]\n----\ninclude::example$Makefile[tag=topics]\n----\n`)
    expect(listings(html).map((b) => [b.file, b.tag])).toEqual([
      ['services/leaderboard/main.go', 'handler'],
      [undefined, undefined],
      ['services/leaderboard/main.go', undefined],
      ['Makefile', 'topics'],
    ])
    expect(html).not.toMatch(/sol-snippet-\d/)
  })

  // Expected output is written by tools/capture-expected.sh and only means
  // anything beside the test that produced it, so offering it for download
  // would put a file in the reader's hands that they cannot use. Every step
  // page shows at least one, so without this the control appeared on all of
  // them.
  renderTest('captured command output is not a downloadable snippet', () => {
    const html = render('[,text]\n----\ninclude::example$steps/build-leaderboard/expected/leaderboard.txt[]\n----\n')
    expect(html).not.toContain('data-solution-file')
    expect(html).not.toContain('sol-snippet')
  })

  // A step's commands.sh is shown inline and run by Doc Detective; it is
  // harness scaffolding, not a source the reader takes away.
  renderTest('a step command source is not a downloadable snippet', () => {
    const html = render('[,bash]\n----\ninclude::example$steps/build-leaderboard/commands.sh[tag=topics]\n----\n')
    expect(html).not.toContain('data-solution-file')
    expect(html).not.toContain('sol-snippet')
  })

  renderTest('a source whose path merely contains "steps" deeper down is still downloadable', () => {
    const [block] = listings(render('[,go]\n----\ninclude::example$services/steps/main.go[]\n----\n'))
    expect(block).toMatchObject({ file: 'services/steps/main.go' })
  })

  // The `.Complete source: <path>` pattern: a listing nested in a collapsible
  // example block. Its lines are read by the parent block, so its source
  // location names the page, not the included file.
  const COLLAPSIBLE = (inner) => `.Complete source: \`main.go\`\n[%collapsible]\n====\n${inner}====\n`

  renderTest('a whole file shown inside a collapsible block carries the file', () => {
    const [block] = listings(render(COLLAPSIBLE(WHOLE_FILE)))
    expect(block).toMatchObject({ file: 'services/leaderboard/main.go', tag: undefined })
    expect(block.classes).toContain('sol-snippet')
  })

  renderTest('tags=** inside a collapsible block carries the file, and no single tag', () => {
    const [block] = listings(render(COLLAPSIBLE('[,go]\n----\ninclude::example$services/leaderboard/main.go[tags=**]\n----\n')))
    expect(block).toMatchObject({ file: 'services/leaderboard/main.go', tag: undefined })
  })

  renderTest('an excerpt inside a collapsible block carries its tag', () => {
    const [block] = listings(render(`Intro.\n\n${COLLAPSIBLE(EXCERPT)}`))
    expect(block).toMatchObject({ file: 'services/leaderboard/main.go', tag: 'handler' })
  })

  renderTest('nested blocks after other content on the page are each stamped', () => {
    const html = render(`${EXCERPT}\n${HAND_WRITTEN}\n${COLLAPSIBLE(WHOLE_FILE)}\n${COLLAPSIBLE('[,make]\n----\ninclude::example$Makefile[tag=topics]\n----\n')}`)
    expect(listings(html).map((b) => [b.file, b.tag])).toEqual([
      ['services/leaderboard/main.go', 'handler'],
      [undefined, undefined],
      ['services/leaderboard/main.go', undefined],
      ['Makefile', 'topics'],
    ])
    expect(html).not.toMatch(/sol-snippet-\d/)
  })

  renderTest('a hand-written listing inside a collapsible block carries nothing', () => {
    const [block] = listings(render(COLLAPSIBLE(HAND_WRITTEN)))
    expect(block.file).toBeUndefined()
    expect(block.classes).not.toContain('sol-snippet')
  })

  renderTest('nested scaffolding and unresolved includes carry nothing', () => {
    const html = render(COLLAPSIBLE('[,bash]\n----\ninclude::example$steps/build-leaderboard/commands.sh[]\n----\n') +
      '\n' + COLLAPSIBLE('[,go]\n----\ninclude::example$services/missing.go[]\n----\n'))
    expect(html).not.toContain('data-solution-file')
  })

  // A numbered step that shows its command, then the file the command uses,
  // attached with list continuations. Asciidoctor reads a list item's lines
  // with every include already expanded and numbers them as page lines, so a
  // listing after an included one reports a line that has drifted past its
  // own directive by the length of the earlier includes.
  const STEP = (...blocks) => `. Register the schemas:\n${blocks.map((b) => `+\n${b}`).join('')}`

  renderTest('a listing after an included one in a list item carries its file', () => {
    const html = render(STEP(
      '[,bash]\n----\ninclude::example$steps/build-leaderboard/commands.sh[tag=topics]\n----\n',
      '.What `make topics` runs\n[,make]\n----\ninclude::example$Makefile[tag=topics]\n----\n',
      '.`main.go`\n[,go]\n----\ninclude::example$services/leaderboard/main.go[]\n----\n',
    ))
    expect(listings(html).map((b) => [b.file, b.tag])).toEqual([
      [undefined, undefined],
      ['Makefile', 'topics'],
      ['services/leaderboard/main.go', undefined],
    ])
  })

  renderTest('the same file twice in a list item carries each include its own tag', () => {
    const html = render(STEP(WHOLE_FILE, EXCERPT, '[,make]\n----\ninclude::example$Makefile[tag=topics]\n----\n'))
    expect(listings(html).map((b) => [b.file, b.tag])).toEqual([
      ['services/leaderboard/main.go', undefined],
      ['services/leaderboard/main.go', 'handler'],
      ['Makefile', 'topics'],
    ])
  })

  renderTest('a list item after an earlier list item with includes carries its file', () => {
    const html = render(`${STEP(WHOLE_FILE)}\n${STEP('[,make]\n----\ninclude::example$Makefile[tag=topics]\n----\n')}`)
    expect(listings(html).map((b) => b.file)).toEqual(['services/leaderboard/main.go', 'Makefile'])
  })

  renderTest('a hand-written listing in a list item after an include carries nothing', () => {
    const html = render(STEP(WHOLE_FILE, HAND_WRITTEN))
    expect(listings(html).map((b) => b.file)).toEqual(['services/leaderboard/main.go', undefined])
  })

  renderTest('a directive a false conditional skipped is not taken for a later nested listing', () => {
    const skipped = 'ifdef::no-such-attribute[]\n[,go]\n----\ninclude::example$services/unused/main.go[]\n----\nendif::[]\n\n'
    const [block] = listings(render(skipped + COLLAPSIBLE(WHOLE_FILE)))
    expect(block.file).toBe('services/leaderboard/main.go')
  })

  renderTest('an example included from another module carries nothing', () => {
    const [block] = listings(render('[,go]\n----\ninclude::other-module:example$shared/main.go[]\n----\n'))
    expect(block.file).toBeUndefined()
    expect(block.classes).not.toContain('sol-snippet')
  })

  renderTest('an existing role on the block survives', () => {
    const html = render('[.wide,go]\n----\ninclude::example$services/leaderboard/main.go[]\n----\n')
    const [block] = listings(html)
    expect(block.classes).toContain('wide')
    expect(block.classes).toContain('sol-snippet')
    expect(block.file).toBe('services/leaderboard/main.go')
  })
})

describe('solution snippet provenance: tag parsing', () => {
  test.each([
    ['include::example$a.go[tags=handler]', 'handler'],
    ['include::example$a.go[tag=topics]', 'topics'],
    ['  include::example$a.go[tags=x,indent=0]', 'x'],
    ['include::example$a.go[indent=0,tags=x]', 'x'],
    ['include::example$a.go[tags="quoted"]', 'quoted'],
    ['include::example$a.go[]', ''],
    ['include::example$a.go[lines=1..4]', ''],
    ['include::example$a.go[tags=a;b]', ''],
    ['include::example$a.go[tags=!secret]', ''],
    ['include::example$a.go[tags=*]', ''],
    ['rpk topic create x', ''],
    ['', ''],
  ])('%s -> %s', (line, expected) => {
    expect(tagFromDirective(line)).toBe(expected)
  })
})

// The seam between the two halves of the feature: what the tree processor
// stamps into the HTML is exactly what the catalog turns into the download
// allowlist. Authored includes in, allowlist out.
describe('solution snippet provenance: feeds the download allowlist', () => {
  const { collectSnippetFiles } = require('../../extensions/solutions-catalog/collect')

  renderTest('the allowlist is the set of files the page actually includes', () => {
    const body = [
      EXCERPT,
      HAND_WRITTEN,
      WHOLE_FILE,
      '[,make]\n----\ninclude::example$Makefile[tag=topics]\n----\n',
    ].join('\n')
    const html = render(body)
    const page = { contents: Buffer.from(html) }

    expect(collectSnippetFiles([page])).toEqual(['Makefile', 'services/leaderboard/main.go'])
    // The hand-written block contributes nothing, and main.go is listed once
    // even though two blocks render it.
    expect(collectSnippetFiles([page])).toHaveLength(2)
  })

  renderTest('a page with only hand-written listings contributes nothing', () => {
    expect(collectSnippetFiles([{ contents: Buffer.from(render(HAND_WRITTEN)) }])).toEqual([])
  })
})
