// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createCommentVNode, createSSRApp, defineComponent, h, render } from 'vue'
import type { Slots, VNode } from 'vue'
import { renderToString } from 'vue/server-renderer'

import { domToVNode, outerHTMLOf } from '../src/islands-v2/runtime/vnode/dom-to-vnode.ts'
import { htmlToVNode, htmlToVNodes } from '../src/islands-v2/runtime/vnode/html-to-vnode.ts'
import { MAX_FALLBACK_DEPTH, MAX_SLOT_PLACEHOLDERS, renderIslandSlots } from '../src/islands-v2/runtime/utils/render-slots.ts'
import { createMarkerSet, encodeMarker } from '../src/islands-v2/runtime/utils/markers.ts'
import slotPlaceholder from '../src/islands-v2/runtime/slot-placeholder.ts'

// The real loader imports the build-generated `#islands-v2-manifest`.
vi.mock('../src/islands-v2/runtime/loader.ts', () => ({ default: { name: 'NuxtIslandComponentLoader' } }))

const NONCE = 'abcdef0123456789abcdef01'
const MARKERS = createMarkerSet(NONCE)
const SLOTS: Slots = {
  default: () => [h('b', 'page')],
  fallback: () => [h('b', 'loading')],
}
// `e` renders nothing, so its placeholders show their fallback.
const PAGE_SLOTS: Slots = {
  a: () => [h('b', 'A')],
  b: () => [h('b', 'B')],
  e: () => [],
}

const OPEN = `<!--${MARKERS.slot}${encodeMarker(['a', null, null, ''])}-->`
const CLOSE = `<!--${MARKERS.slotEnd}-->`
// A filled placeholder whose content the page rendered with a fragment start it never closes.
const STRAY_PLACEHOLDER = `${OPEN}<!--[--><!--[--><!--]-->${CLOSE}`
const COMPONENT_OPEN = `<!--${MARKERS.component}${encodeMarker([null, '/a.vue'])}-->`
const DISABLED_TELEPORT = `<!--${MARKERS.teleport}${encodeMarker(['body', true, ''])}-->`
const SIZE = 1024 * 1024
// DOM reads the walk makes on twice the input, relative to the input. A linear walk stays near 2,
// a quadratic one near 4.
const MAX_GROWTH = 3
// DOM accessors and methods counted as reads, on the prototype that defines them.
const DOM_READS = [
  'nextSibling',
  'previousSibling',
  'firstChild',
  'lastChild',
  'parentNode',
  'childNodes',
  'nodeType',
  'nodeName',
  'nodeValue',
  'localName',
  'namespaceURI',
  'attributes',
  'data',
  'isEqualNode',
]

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('slot placeholders per island render', () => {
  it.each([
    ['server', serverHtml],
    ['client', clientHtml],
  ])('renders the fallback at placeholders past the cap on the %s', async (_, renderHtml) => {
    const html = await renderHtml(placeholders(MAX_SLOT_PLACEHOLDERS + 3, 'default'), SLOTS)
    expect(count(html, '<b>page</b>')).toBe(MAX_SLOT_PLACEHOLDERS)
    expect(count(html, '<i>none</i>')).toBe(3)
  })

  it.each([
    ['server', serverHtml],
    ['client', clientHtml],
  ])('counts placeholders nested in a fallback against the same cap on the %s', async (_, renderHtml) => {
    // The outer placeholders target a slot the page does not pass, so their fallbacks render.
    const nested = `<!--${MARKERS.slot}${encodeMarker(['missing', null, null, placeholders(1, 'default')])}--><!--${MARKERS.slotEnd}-->`
    const html = await renderHtml(`${placeholders(MAX_SLOT_PLACEHOLDERS - 1, 'default')}${nested}${nested}`, SLOTS)
    expect(count(html, '<b>page</b>')).toBe(MAX_SLOT_PLACEHOLDERS)
    expect(count(html, '<i>none</i>')).toBe(1)
  })

  it.each([
    ['server', serverHtml],
    ['client', clientHtml],
  ])('never renders the page\'s `fallback` slot at a placeholder on the %s', async (_, renderHtml) => {
    const html = await renderHtml(placeholders(2, 'fallback'), SLOTS)
    expect(count(html, '<b>loading</b>')).toBe(0)
    expect(count(html, '<i>none</i>')).toBe(2)
  })

  it.each([
    ['server', serverHtml],
    ['client', clientHtml],
  ])('renders the fallback at a placeholder named after an inherited method on the %s', async (_, renderHtml) => {
    const html = await renderHtml(['toString', 'valueOf', 'hasOwnProperty'].map(name => placeholders(1, name)).join(''), SLOTS)
    expect(count(html, '<i>none</i>')).toBe(3)
  })

  it.each([
    ['placeholders past the cap', 'server', serverHtml, placeholders(MAX_SLOT_PLACEHOLDERS + 5, 'default'), 'NUXT_E4028'],
    ['placeholders past the cap', 'client', clientHtml, placeholders(MAX_SLOT_PLACEHOLDERS + 5, 'default'), 'NUXT_E4028'],
    ['fallbacks past the depth limit', 'server', serverHtml, nested(MAX_FALLBACK_DEPTH + 2, 'missing', '<i>none</i>').repeat(2), 'NUXT_E4029'],
    ['fallbacks past the depth limit', 'client', clientHtml, nested(MAX_FALLBACK_DEPTH + 2, 'missing', '<i>none</i>').repeat(2), 'NUXT_E4029'],
  ])('warns once per render in development about %s on the %s', async (_, __, renderHtml, island, code) => {
    vi.stubGlobal('__TEST_DEV__', true)
    const reported = reportedCalls()
    await renderHtml(island, SLOTS)
    expect(reported()).toHaveLength(1)
    expect(reported()[0]).toContain(code)
  })
})

describe('slot placeholders filled on the server and the client', () => {
  it('fills the placeholders of a fallback only where its own placeholder took no page slot', async () => {
    const island = placeholder('a', placeholder('b', '<i>none</i>')).repeat(600)
    const html = await expectSamePlaceholders(island, PAGE_SLOTS)
    expect(count(html, '<b>A</b>')).toBe(600)
    expect(count(html, '<b>B</b>')).toBe(0)

    const empty = await expectSamePlaceholders(placeholder('e', placeholder('b', '<i>none</i>')).repeat(600), PAGE_SLOTS)
    expect(count(empty, '<b>B</b>')).toBe(0)
    expect(count(empty, '<i>none</i>')).toBe(600)

    const taken = await expectSamePlaceholders(placeholder('default', placeholders(MAX_SLOT_PLACEHOLDERS, 'default')) + placeholders(3, 'default'), SLOTS)
    expect(count(taken, '<b>page</b>')).toBe(4)
  })

  it('gives placeholders in enabled teleport content their own budget', async () => {
    const target = document.createElement('div')
    target.id = 'placeholder-target'
    document.body.append(target)
    try {
      const teleport = `<!--${MARKERS.teleport}${encodeMarker(['#placeholder-target', false, placeholder('a', '<i>none</i>').repeat(600)])}--><!--teleport start--><!--teleport end-->`
      const island = teleport + placeholder('a', '<i>none</i>').repeat(600)
      const server = await serverHtml(island, PAGE_SLOTS)
      const client = await clientHtml(island, PAGE_SLOTS)
      expect(count(server, '<b>A</b>')).toBe(600)
      expect(count(client, '<b>A</b>')).toBe(600)
      expect(count(target.innerHTML, '<b>A</b>')).toBe(600)
    } finally {
      target.remove()
    }
  })

  it('leaves placeholders with content between their comments unfilled', async () => {
    const region = `<!--${MARKERS.slot}${encodeMarker(['default', null, null, '<i>none</i>'])}--><p>x</p><!--${MARKERS.slotEnd}-->`
    const html = await expectSamePlaceholders(region.repeat(MAX_SLOT_PLACEHOLDERS) + placeholders(2, 'default'), SLOTS)
    expect(count(html, '<b>page</b>')).toBe(2)
    expect(count(html, '<p>x</p>')).toBe(MAX_SLOT_PLACEHOLDERS)
  })

  it('reserves the placeholders in a client component\'s HTML in document order for its loader', async () => {
    const slotHtml = placeholders(50, 'default')
    const component = `<!--${MARKERS.component}${encodeMarker([null, '/c.vue', 'default', { default: slotHtml }])}--><div>${slotHtml}</div><!--${MARKERS.componentEnd}-->`
    const island = placeholders(1000, 'default') + component + placeholders(10, 'default')
    expect(count(await serverHtml(island, SLOTS), '<b>page</b>')).toBe(MAX_SLOT_PLACEHOLDERS)

    const tree = htmlToVNode(`<div>${island}</div>`, { nonce: NONCE, slots: SLOTS })!
    const filled = flatten(tree).filter(vnode => vnode.type === slotPlaceholder).map(vnode => !!vnode.props!.islandSlots)
    expect(filled).toEqual([...Array.from({ length: 1000 }, () => true), ...Array.from({ length: 10 }, () => false)])
    // The loader renders the slot HTML with the budget it gets, after the rest of the island.
    const suspense = flatten(tree).find(vnode => vnode.type === Suspense)!
    const { placeholders: budgets } = (suspense.children as { default: () => VNode }).default().props!
    const slotFilled = htmlToVNodes(slotHtml, { nonce: NONCE, slots: SLOTS }, budgets).filter(vnode => vnode.type === slotPlaceholder).map(vnode => !!vnode.props!.islandSlots)
    expect(slotFilled).toEqual([...Array.from({ length: 24 }, () => true), ...Array.from({ length: 26 }, () => false)])
  })

  it.each([
    ['up to the depth limit', MAX_FALLBACK_DEPTH, 1, undefined],
    ['past the depth limit, keeping the fallback as plain HTML', MAX_FALLBACK_DEPTH + 1, 0, 0],
  ])('fills placeholders nested %s', async (_, depth, pages, nones) => {
    const html = await expectSamePlaceholders(nested(depth, 'missing', placeholder('default', '<i>none</i>')), SLOTS)
    expect(count(html, '<b>page</b>')).toBe(pages)
    if (nones !== undefined) { expect(count(html, '<i>none</i>')).toBe(nones) }
  })

  it('renders server output within a constant factor of deeply nested fallback HTML', async () => {
    const island = nested(8, 'missing', 'a'.repeat(100_000))
    expect((await serverHtml(island, {})).length).toBeLessThan(5 * island.length)
  })

  it.each([
    ['end', ']'],
    ['start', '['],
  ])('keeps a placeholder whose page slot renders a stray fragment %s static, still claiming its slot', async (_, anchor) => {
    vi.stubGlobal('__TEST_DEV__', true)
    const reported = reportedCalls()
    const slots: Slots = { ...SLOTS, stray: () => [h('b', 'x'), createCommentVNode(anchor), h('u', 'y')] }
    const island = placeholder('stray', '<i>none</i>') + placeholders(MAX_SLOT_PLACEHOLDERS, 'default')
    const server = await serverHtml(island, slots)
    expect(count(server, '<b>page</b>')).toBe(MAX_SLOT_PLACEHOLDERS - 1)
    const container = document.createElement('div')
    container.innerHTML = server
    expect(outerHTMLOf(container.firstChild!, NONCE)).toBe(`<div>${island}</div>`)
    const filled = flatten(domToVNode(container.firstChild!, { nonce: NONCE, slots })!).filter(vnode => vnode.type === slotPlaceholder).map(vnode => !!vnode.props!.islandSlots)
    expect(filled).toEqual([...Array.from({ length: MAX_SLOT_PLACEHOLDERS - 1 }, () => true), false])
    expect(reported().some(message => message.includes('NUXT_E4026'))).toBe(true)
    expect(hydrationWarnings(server, slots)).toEqual([])
  })

  it('fills the same placeholders on random islands', async () => {
    const random = seededRandom(7)
    for (let round = 0; round < 10; round++) {
      await expectSamePlaceholders(randomIsland(random, 0), PAGE_SLOTS)
    }
  })
})

// Checks that a client render matches the server one and that hydration reports no mismatch.
// Inputs a hostile remote island response or page slot can produce must cost linear work.
describe('server scan of remote island HTML for slot placeholders', () => {
  it.each([
    ['openers without any comment end', `<!--${MARKERS.slot}[`, ''],
    ['openers each closing their comment, without a placeholder end', `<!--${MARKERS.slot}["a",null,null,""]-->`, ''],
    ['openers that share one comment end and placeholder end', `<!--${MARKERS.slot}["`, `--><!--${MARKERS.slotEnd}-->`],
  ])('stays linear on %s', (_, unit, end) => {
    const html = `${unit.repeat(SIZE / unit.length)}${end}`
    expect(scannedCharsOf(() => renderIslandSlots(html, MARKERS, {}))).toBeLessThan(4 * html.length)
  })

  it('parses no marker data for openers that share one comment end and placeholder end', () => {
    const html = `${`<!--${MARKERS.slot}[`.repeat(80_000)}--><!--${MARKERS.slotEnd}-->`
    const parse = vi.spyOn(JSON, 'parse')
    renderIslandSlots(html, MARKERS, {})
    // Only the last opener has no other opener in its comment.
    expect(parse.mock.calls.length).toBeLessThanOrEqual(1)
  })
})

describe('client walk of island DOM', () => {
  // A closed marker at the end makes the walk enter the section instead of keeping it static.
  const closed = `<!--${MARKERS.component}${encodeMarker([null, '/b.vue'])}--><!--${MARKERS.componentEnd}-->`

  it.each([
    ['client component openers without a closing comment', `<!--${MARKERS.component}${encodeMarker([null, '/a.vue'])}-->`],
    ['fragment starts without an end', '<!--[-->'],
    ['teleport anchors without an end', `<!--${MARKERS.teleport}${encodeMarker(['body', false, ''])}--><!--teleport start-->`],
  ])('stays linear on %s', (_, unit) => {
    expect(growthOf((n) => {
      const container = document.createElement('div')
      container.innerHTML = `<section>${unit.repeat(n)}${closed}</section>`
      return domReadsOf(() => domToVNode(container.firstChild!, { nonce: NONCE }))
    })).toBeLessThan(MAX_GROWTH)
  })

  it('stays linear on fragment-rooted islands that share one parent', () => {
    expect(growthOf((n) => {
      const container = document.createElement('div')
      container.innerHTML = '<!--[--><b>x</b><!--]-->'.repeat(n)
      const starts = Array.from(container.childNodes).filter(node => node.nodeType === 8 && node.nodeValue === '[')
      return domReadsOf(() => {
        for (const start of starts) { domToVNode(start, { nonce: NONCE }) }
      })
    }, 200)).toBeLessThan(MAX_GROWTH)
  })

  describe.each(filledPlaceholders())('on %s nested in an element', (_, unit) => {
    it('stays linear when hydrating', () => {
      expect(growthOf((n) => {
        const container = document.createElement('div')
        container.innerHTML = `<div>${unit.repeat(n)}</div>`
        return domReadsOf(() => domToVNode(container.firstChild!, { nonce: NONCE }))
      }, 500)).toBeLessThan(MAX_GROWTH)
    })
  })

  // Each capture starts with no cache, so its placeholder search must not read the later islands.
  it('stays linear capturing fragment-rooted islands that share one parent and fill a placeholder', () => {
    const unit = `<!--[--><li></li>${OPEN}<!--[--><b></b><!--]-->${CLOSE}<!--]-->`
    expect(growthOf((n) => {
      const container = document.createElement('div')
      container.innerHTML = unit.repeat(n)
      const starts = Array.from({ length: n }, (_, i) => container.childNodes[8 * i]!)
      return domReadsOf(() => {
        for (const start of starts) { expect(outerHTMLOf(start, NONCE)).not.toBe('') }
      })
    }, 200)).toBeLessThan(MAX_GROWTH)
  })

  // Each island has its own nonce,
  // so the later islands hold no closing comment for its placeholder.
  it('stays linear on fragment-rooted islands that share one parent and leave a filled placeholder open', () => {
    const islands = (n: number): { starts: Node[], nonces: string[] } => {
      const nonces = Array.from({ length: n }, (_, i) => i.toString(16).padStart(24, '0'))
      const container = document.createElement('div')
      container.innerHTML = nonces.map(nonce => `<!--[--><!--${createMarkerSet(nonce).slot}${encodeMarker(['default', null, null, ''])}--><!--[-->x<!--]-->${'<!---->'.repeat(20)}<!--]-->`).join('')
      const starts = Array.from(container.childNodes).filter((_, i) => i % 26 === 0)
      return { starts, nonces }
    }
    expect(growthOf((n) => {
      const { starts, nonces } = islands(n)
      return domReadsOf(() => {
        starts.forEach((start, i) => expect(outerHTMLOf(start, nonces[i]!)).toBe(''))
      })
    }, 200)).toBeLessThan(MAX_GROWTH)
    expect(growthOf((n) => {
      const { starts, nonces } = islands(n)
      return domReadsOf(() => {
        starts.forEach((start, i) => domToVNode(start, { nonce: nonces[i]! }))
      })
    }, 200)).toBeLessThan(MAX_GROWTH)
  })

  describe('on a fragment-rooted island with placeholders holding a stray fragment start', () => {
    const island = (n: number): string => `<!--[-->${STRAY_PLACEHOLDER.repeat(n)}<!--]-->`

    it('stays linear when capturing the island HTML', () => {
      expect(growthOf((n) => {
        const container = document.createElement('div')
        container.innerHTML = island(n)
        return domReadsOf(() => outerHTMLOf(container.firstChild!, NONCE))
      }, 500)).toBeLessThan(MAX_GROWTH)
    })
  })

  it.each([
    ['one `v-load-client` region holding placeholders with a stray fragment start', (n: number) => `${COMPONENT_OPEN}${STRAY_PLACEHOLDER.repeat(n)}<!--${MARKERS.componentEnd}-->`],
    ['disabled teleports holding a placeholder with a stray fragment start', (n: number) => `${DISABLED_TELEPORT}<!--teleport start-->${STRAY_PLACEHOLDER}<!--teleport end-->`.repeat(n)],
    ['slot placeholder openers followed by a fragment start, without any end', (n: number) => `${OPEN}<!--[-->`.repeat(n)],
  ])('stays linear on %s', (_, content) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const slots = { a: () => [h('i')] }
    expect(growthOf((n) => {
      const container = document.createElement('div')
      container.innerHTML = `<section>${content(n)}</section>`
      return domReadsOf(() => domToVNode(container.firstChild!, { nonce: NONCE, slots }))
    }, 500)).toBeLessThan(MAX_GROWTH)
  })
})

describe('client refetch of island HTML with the previous tree', () => {
  it('stays linear on placeholders with fallback HTML', () => {
    const unit = `<i>x</i><!--${MARKERS.slot}${encodeMarker(['a', null, null, '<u>f</u>'])}--><!--${MARKERS.slotEnd}-->`
    expect(growthOf((n) => {
      const html = unit.repeat(n)
      const previous = htmlToVNode(html, { nonce: NONCE })
      return domReadsOf(() => htmlToVNode(html, { nonce: NONCE, previous }))
    })).toBeLessThan(MAX_GROWTH)
  })

  it('stays linear on static runs that all differ from the previous ones', () => {
    expect(growthOf((n) => {
      const previous = htmlToVNode('<i>a</i><!---->'.repeat(n), { nonce: NONCE })
      return domReadsOf(() => htmlToVNode('<i>b</i><!---->'.repeat(n), { nonce: NONCE, previous }))
    })).toBeLessThan(MAX_GROWTH)
  })
})

async function expectSamePlaceholders (island: string, slots: Slots): Promise<string> {
  const server = await serverHtml(island, slots)
  expect(await clientHtml(island, slots)).toBe(stripMarkersOf(server))
  expect(hydrationWarnings(server, slots)).toEqual([])
  return server
}

// The catalog picks its reporter (`console.warn` in dev, `console.error` in prod) when the module
// is first loaded, so this collects the calls of either.
function reportedCalls (): () => string[] {
  const spies = [
    vi.spyOn(console, 'warn').mockImplementation(() => {}),
    vi.spyOn(console, 'error').mockImplementation(() => {}),
  ]
  return () => spies.flatMap(spy => spy.mock.calls.map(call => call.join(' ')))
}

function hydrationWarnings (html: string, slots: Slots): string[] {
  const warnings: string[] = []
  const container = document.createElement('div')
  container.innerHTML = html
  const vnode = domToVNode(container.firstChild!, { nonce: NONCE, slots })!
  const app = createSSRApp({ render: () => vnode })
  app.config.warnHandler = (message) => { warnings.push(message) }
  app.mount(container)
  app.unmount()
  return warnings
}

// Placeholders for slots the page passes, renders empty, lacks or reserves, nested in fallbacks and
// elements, next to regions the server leaves alone, with runs long enough to reach the cap.
function randomIsland (random: () => number, depth: number): string {
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]!
  const name = () => pick(['a', 'a', 'b', 'e', 'missing', 'fallback'])
  const fallback = () => depth < 3 && random() < 0.5 ? randomIsland(random, depth + 1) : `<i>f${depth}</i>`
  let html = ''
  for (let part = 1 + Math.floor(random() * 5); part > 0; part--) {
    // Runs only at the top level, as nested ones would multiply the island's size.
    switch (pick(depth ? ['text', 'placeholder', 'region', 'element'] : ['text', 'placeholder', 'placeholder', 'run', 'region', 'element'])) {
      case 'text':
        html += `<u>t${depth}</u>`
        break
      case 'placeholder':
        html += placeholder(name(), fallback())
        break
      case 'run':
        html += placeholder(name(), depth < 2 && random() < 0.5 ? randomIsland(random, 2) : '<i>f</i>').repeat(1 + Math.floor(random() * 400))
        break
      case 'region':
        html += `<!--${MARKERS.slot}${encodeMarker([name(), null, null, fallback()])}--><p>x</p><!--${MARKERS.slotEnd}-->`
        break
      case 'element':
        html += depth < 3 ? `<section>${randomIsland(random, depth + 1)}</section>` : ''
        break
    }
  }
  return html
}

function placeholder (name: string, fallback: string): string {
  return `<!--${MARKERS.slot}${encodeMarker([name, null, null, fallback])}--><!--${MARKERS.slotEnd}-->`
}

function placeholders (n: number, name: string): string {
  return placeholder(name, '<i>none</i>').repeat(n)
}

// `inner` as the fallback of `depth` placeholders nested in each other's fallback.
function nested (depth: number, name: string, inner: string): string {
  let html = inner
  for (let level = 0; level < depth; level++) { html = placeholder(name, html) }
  return html
}

function flatten (vnode: VNode): VNode[] {
  return [vnode, ...(Array.isArray(vnode.children) ? (vnode.children as VNode[]).flatMap(flatten) : [])]
}

function seededRandom (seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
}

function serverHtml (island: string, slots: Slots): Promise<string> {
  return renderToString(h(defineComponent({ setup: () => () => renderIslandSlots(`<div>${island}</div>`, MARKERS, slots) })))
}

function clientHtml (island: string, slots: Slots): Promise<string> {
  const container = document.createElement('div')
  render(htmlToVNode(`<div>${island}</div>`, { nonce: NONCE, slots })!, container)
  return Promise.resolve(container.innerHTML)
}

// The server render wraps each rendered slot in fragment anchors, which a client render has as empty text.
function stripMarkersOf (html: string): string {
  return html.replaceAll('<!--[-->', '').replaceAll('<!--]-->', '')
}

function count (html: string, part: string): number {
  return html.split(part).length - 1
}

// Slot placeholders as the server fills them,
// with the page's slot or a stray fragment start rendered in.
function filledPlaceholders (): [string, string][] {
  return [
    ['filled slot placeholders', `${OPEN}<!--[--><!--]-->${CLOSE}`],
    ['slot placeholders holding a stray fragment start', STRAY_PLACEHOLDER],
  ]
}

// Characters `String.prototype.indexOf` scans while `fn` runs, the bulk of the server scan's work.
function scannedCharsOf (fn: () => unknown): number {
  const indexOf = String.prototype.indexOf
  let scanned = 0
  vi.spyOn(String.prototype, 'indexOf').mockImplementation(function (this: string, search: string, from = 0) {
    const index = indexOf.call(this, search, from)
    scanned += (index === -1 ? this.length : index) - from
    return index
  })
  try {
    fn()
  } finally {
    vi.restoreAllMocks()
  }
  return scanned
}

function domReadsOf (fn: () => unknown): number {
  let reads = 0
  const owners = new Map<object, Set<string>>()
  const found = new Set<string>()
  for (const sample of [document.createElement('i'), document.createTextNode(''), document.createComment('')]) {
    for (const name of DOM_READS) {
      let owner: object | null = Object.getPrototypeOf(sample)
      while (owner && !Object.hasOwn(owner, name)) { owner = Object.getPrototypeOf(owner) }
      if (!owner) { continue }
      owners.set(owner, (owners.get(owner) ?? new Set()).add(name))
      found.add(name)
    }
  }
  const missing = DOM_READS.filter(name => !found.has(name))
  if (missing.length > 0) {
    throw new Error(`The DOM read counter found no accessor for ${missing.join(', ')} on the happy-dom node prototypes, so it would count nothing.`)
  }
  const restore: Array<() => void> = []
  for (const [owner, name] of [...owners].flatMap(([owner, names]) => [...names].map(name => [owner, name] as const))) {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name)!
    if (!descriptor.get && typeof descriptor.value !== 'function') {
      throw new Error(`The DOM read counter found \`${name}\` on a happy-dom prototype as neither an accessor nor a method.`)
    }
    const wrapped: PropertyDescriptor = descriptor.get
      ? { ...descriptor, get () { reads++; return descriptor.get!.call(this) } }
      : { ...descriptor, value (this: Node, ...args: unknown[]) { reads++; return descriptor.value.apply(this, args) } }
    Object.defineProperty(owner, name, wrapped)
    restore.push(() => Object.defineProperty(owner, name, descriptor))
  }
  try {
    fn()
  } finally {
    for (const undo of restore) { undo() }
  }
  return reads
}

// Work on twice the input relative to the input, so constant factors cancel out.
function growthOf (work: (n: number) => number, n = 2000): number {
  const base = work(n)
  if (base === 0) { throw new Error('The DOM read counter counted no reads, so growth cannot be measured.') }
  return work(2 * n) / base
}
