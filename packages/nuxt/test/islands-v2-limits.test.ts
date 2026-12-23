// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Static, Suspense, createCommentVNode, createSSRApp, defineComponent, h, render } from 'vue'
import type { Slots, VNode } from 'vue'
import { renderToString } from 'vue/server-renderer'

import type { SSRBuffer } from '../src/app/components/ssr-buffer.ts'
import { unroll } from '../src/islands-v2/runtime/ssr/buffer.ts'
import { domToVNode, outerHTMLOf } from '../src/islands-v2/runtime/vnode/dom-to-vnode.ts'
import { htmlToVNode, htmlToVNodes } from '../src/islands-v2/runtime/vnode/html-to-vnode.ts'
import { MAX_FALLBACK_DEPTH, MAX_SLOT_PLACEHOLDERS } from '../src/islands-v2/runtime/utils/render-slots.ts'
import { renderIslandSlots } from '../src/islands-v2/runtime/utils/render-island-slots.ts'
import { createMarkerSet, encodeMarker } from '../src/islands-v2/runtime/utils/markers.ts'
import slotPlaceholder from '../src/islands-v2/runtime/slot-placeholder.ts'

// The real loader imports the build-generated `#islands-v2-manifest`.
vi.mock('../src/islands-v2/runtime/loader.ts', () => ({ default: { name: 'NuxtIslandComponentLoader' } }))

const NONCE = 'abcdef0123456789abcdef01'
const MARKERS = createMarkerSet(NONCE)
const MAX = MAX_SLOT_PLACEHOLDERS
const PAGE = '<b>page</b>'
const NONE = '<i>none</i>'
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
// A closed marker at the end makes the walk enter the section instead of keeping it static.
const CLOSED_COMPONENT = `<!--${MARKERS.component}${encodeMarker([null, '/b.vue'])}--><!--${MARKERS.componentEnd}-->`
const SLOT_CALL_OPEN = `<!--${MARKERS.slotCall}${encodeMarker(['item', ''])}-->`
const SLOT_CALL = `${SLOT_CALL_OPEN}<b>x</b><!--${MARKERS.slotCallEnd}-->`
const DISABLED_TELEPORT = `<!--${MARKERS.teleport}${encodeMarker(['body', true, ''])}-->`
const SIZE = 1024 * 1024
// DOM reads the walk makes on twice the input, relative to the input.
// A linear walk stays near 2, a quadratic one near 4.
const MAX_GROWTH = 3
// DOM accessors and methods counted as reads, on the prototype that defines them.
const DOM_READS = ['nextSibling', 'previousSibling', 'firstChild', 'lastChild', 'parentNode', 'childNodes', 'nodeType', 'nodeName', 'nodeValue', 'localName', 'namespaceURI', 'attributes', 'data', 'isEqualNode', 'outerHTML']

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe.each([
  ['server', serverHtml],
  ['client', clientHtml],
])('slot placeholders per island render on the %s', (_, renderHtml) => {
  it.each<[string, string, Record<string, number>]>([
    ['renders the fallback at placeholders past the cap', placeholders(MAX + 3, 'default'), { [PAGE]: MAX, [NONE]: 3 }],
    // The outer placeholders target a slot the page does not pass, so their fallbacks render.
    ['counts placeholders nested in a fallback against the same cap', `${placeholders(MAX - 1, 'default')}${nested(1, 'missing', placeholders(1, 'default')).repeat(2)}`, { [PAGE]: MAX, [NONE]: 1 }],
    ['never renders the page\'s `fallback` slot at a placeholder', placeholders(2, 'fallback'), { '<b>loading</b>': 0, [NONE]: 2 }],
    ['renders the fallback at a placeholder named after an inherited method', ['toString', 'valueOf', 'hasOwnProperty'].map(name => placeholders(1, name)).join(''), { [NONE]: 3 }],
  ])('%s', async (_, island, counts) => {
    expectCounts(await renderHtml(island, SLOTS), counts)
  })

  it.each([
    ['placeholders past the cap', placeholders(MAX + 5, 'default'), 'NUXT_E4028'],
    ['fallbacks past the depth limit', nested(MAX_FALLBACK_DEPTH + 2, 'missing', NONE).repeat(2), 'NUXT_E4029'],
  ])('warns once per render in development about %s', async (_, island, code) => {
    vi.stubGlobal('__TEST_DEV__', true)
    const reported = reportedCalls()
    await renderHtml(island, SLOTS)
    expect(reported()).toEqual([expect.stringContaining(code)])
  })
})

describe('slot placeholders filled on the server and the client', () => {
  it.each<[string, string, Slots, Record<string, number>]>([
    ['fills a fallback\'s placeholders only where its own placeholder took no page slot', placeholder('a', placeholder('b', NONE)).repeat(600), PAGE_SLOTS, { '<b>A</b>': 600, '<b>B</b>': 0 }],
    ['fills no placeholder in the fallback of one the page rendered empty', placeholder('e', placeholder('b', NONE)).repeat(600), PAGE_SLOTS, { '<b>B</b>': 0, [NONE]: 600 }],
    ['fills no placeholder in the fallback of one that took the last of the budget', placeholder('default', placeholders(MAX, 'default')) + placeholders(3, 'default'), SLOTS, { [PAGE]: 4 }],
    ['leaves placeholders with content between their comments unfilled', `<!--${MARKERS.slot}${encodeMarker(['default', null, null, NONE])}--><p>x</p>${CLOSE}`.repeat(MAX) + placeholders(2, 'default'), SLOTS, { [PAGE]: 2, '<p>x</p>': MAX }],
    ['fills placeholders nested up to the depth limit', nested(MAX_FALLBACK_DEPTH, 'missing', placeholder('default', NONE)), SLOTS, { [PAGE]: 1 }],
    ['keeps placeholders nested past the depth limit as plain fallback HTML', nested(MAX_FALLBACK_DEPTH + 1, 'missing', placeholder('default', NONE)), SLOTS, { [PAGE]: 0, [NONE]: 0 }],
  ])('%s', async (_, island, slots, counts) => {
    expectCounts(await expectSamePlaceholders(island, slots), counts)
  })

  it('fills the same placeholders on random islands', async () => {
    const random = seededRandom(7)
    for (let round = 0; round < 10; round++) { await expectSamePlaceholders(randomIsland(random, 0), PAGE_SLOTS) }
  })

  it('gives placeholders in enabled teleport content their own budget', async () => {
    const target = document.createElement('div')
    target.id = 'placeholder-target'
    document.body.append(target)
    try {
      const filler = placeholder('a', NONE).repeat(600)
      const island = `<!--${MARKERS.teleport}${encodeMarker(['#placeholder-target', false, filler])}--><!--teleport start--><!--teleport end-->${filler}`
      expect(count(await serverHtml(island, PAGE_SLOTS), '<b>A</b>')).toBe(600)
      expect(count(await clientHtml(island, PAGE_SLOTS), '<b>A</b>')).toBe(600)
      expect(count(target.innerHTML, '<b>A</b>')).toBe(600)
    } finally {
      target.remove()
    }
  })

  it('reserves the placeholders in a client component\'s HTML in document order for its loader', async () => {
    const slotHtml = placeholders(50, 'default')
    const component = `<!--${MARKERS.component}${encodeMarker([null, '/c.vue', 'default', { default: slotHtml }])}--><div>${slotHtml}</div><!--${MARKERS.componentEnd}-->`
    const island = placeholders(1000, 'default') + component + placeholders(10, 'default')
    expect(count(await serverHtml(island, SLOTS), PAGE)).toBe(MAX)

    const tree = htmlToVNode(`<div>${island}</div>`, { nonce: NONCE, slots: SLOTS })!
    expect(filledOf(flatten(tree))).toEqual([...Array.from({ length: 1000 }, () => true), ...Array.from({ length: 10 }, () => false)])
    // The loader renders the slot HTML with the budget it gets, after the rest of the island.
    const suspense = flatten(tree).find(vnode => vnode.type === Suspense)!
    const { placeholders: budgets } = (suspense.children as { default: () => VNode }).default().props!
    expect(filledOf(htmlToVNodes(slotHtml, { nonce: NONCE, slots: SLOTS }, budgets))).toEqual([...Array.from({ length: 24 }, () => true), ...Array.from({ length: 26 }, () => false)])
  })

  it.each(['end', 'start'])('keeps a placeholder whose page slot renders a stray fragment %s static, still claiming its slot', async (anchor) => {
    vi.stubGlobal('__TEST_DEV__', true)
    const reported = reportedCalls()
    const slots: Slots = { ...SLOTS, stray: () => [h('b', 'x'), createCommentVNode(anchor === 'end' ? ']' : '['), h('u', 'y')] }
    const island = placeholder('stray', NONE) + placeholders(MAX, 'default')
    const server = await serverHtml(island, slots)
    expect(count(server, PAGE)).toBe(MAX - 1)
    const root = parse(server)
    expect(outerHTMLOf(root, NONCE)).toBe(`<div>${island}</div>`)
    expect(filledOf(flatten(domToVNode(root, { nonce: NONCE, slots })!))).toEqual([...Array.from({ length: MAX - 1 }, () => true), false])
    expect(reported().some(message => message.includes('NUXT_E4026'))).toBe(true)
    expect(hydrationWarnings(server, slots)).toEqual([])
  })
})

// Inputs a hostile remote island response or page slot can produce must cost linear work.
describe('linear work on hostile island HTML', () => {
  it('server render never copies the rest of an async buffer per item', async () => {
    const buffer: SSRBuffer = []
    for (let i = 0; i < 3000; i++) { buffer.push(Promise.resolve([`<p${i}>`]), `<s${i}>`) }
    let copied = 0
    for (const method of ['slice', 'concat'] as const) {
      const original = Array.prototype[method] as (...args: unknown[]) => unknown[]
      vi.spyOn(Array.prototype, method).mockImplementation(function (this: unknown[], ...args: unknown[]) {
        const result = original.apply(this, args)
        copied += result.length
        return result
      })
    }
    try {
      await unroll(buffer)
    } finally {
      vi.restoreAllMocks()
    }
    // A copy per awaited item would copy about `length² / 4` items.
    expect(copied).toBeLessThan(buffer.length)
  })

  it.each([
    ['openers without any comment end', `<!--${MARKERS.slot}[`, ''],
    ['openers each closing their comment, without a placeholder end', `<!--${MARKERS.slot}["a",null,null,""]-->`, ''],
    ['openers that share one comment end and placeholder end', `<!--${MARKERS.slot}["`, `--><!--${MARKERS.slotEnd}-->`],
  ])('server scan for slot placeholders stays linear on %s', (_, unit, end) => {
    const html = `${unit.repeat(SIZE / unit.length)}${end}`
    expect(scannedCharsOf(() => renderIslandSlots(html, MARKERS, {}))).toBeLessThan(4 * html.length)
  })

  it('server scan parses no marker data for openers that share one comment end and placeholder end', () => {
    const html = `${`<!--${MARKERS.slot}[`.repeat(80_000)}--><!--${MARKERS.slotEnd}-->`
    const parse = vi.spyOn(JSON, 'parse')
    renderIslandSlots(html, MARKERS, {})
    // Only the last opener has no other opener in its comment.
    expect(parse.mock.calls.length).toBeLessThanOrEqual(1)
  })

  it('client walk decodes each comment with work independent of the accepted nonces', () => {
    const comments = 200
    // Markers of the last accepted nonce, and of an unknown one, are the worst case for a scan.
    const html = `<section>${`<!--i:c:${'f'.repeat(24)}[null,"/a.vue"]-->`.repeat(comments)}${CLOSED_COMPONENT}</section>`
    const workWith = (count: number) => {
      const nonces = Array.from({ length: count }, (_, i) => `${i}`.padStart(24, 'a'))
      const startsWith = vi.spyOn(String.prototype, 'startsWith')
      const get = vi.spyOn(Map.prototype, 'get')
      htmlToVNode(html.replace(`i:c:${'f'.repeat(24)}`, `i:c:${nonces.at(-1)}`), { nonce: NONCE, nonces })
      const work = startsWith.mock.calls.length + get.mock.calls.length
      vi.restoreAllMocks()
      return work
    }
    expect(workWith(256)).toBe(workWith(1))
  })

  // Each row builds an input of size `n` and returns the work whose DOM reads are measured.
  it.each<[string, (n: number) => () => unknown, number?]>([
    ['walking client component openers without a closing comment', n => walk(`<section>${COMPONENT_OPEN.repeat(n)}${CLOSED_COMPONENT}</section>`)],
    ['walking fragment starts without an end', n => walk(`<section>${'<!--[-->'.repeat(n)}${CLOSED_COMPONENT}</section>`)],
    ['walking teleport anchors without an end', n => walk(`<section>${`<!--${MARKERS.teleport}${encodeMarker(['body', false, ''])}--><!--teleport start-->`.repeat(n)}${CLOSED_COMPONENT}</section>`)],
    ['walking fragment-rooted islands that share one parent', (n) => {
      const starts = childrenOf('<!--[--><b>x</b><!--]-->'.repeat(n)).filter(node => node.nodeType === 8 && node.nodeValue === '[')
      return () => starts.forEach(start => domToVNode(start, { nonce: NONCE }))
    }, 200],
    ['walking filled slot placeholders nested in an element', n => walk(`<div>${`${OPEN}<!--[--><!--]-->${CLOSE}`.repeat(n)}</div>`), 500],
    ['walking slot placeholders holding a stray fragment start nested in an element', n => walk(`<div>${STRAY_PLACEHOLDER.repeat(n)}</div>`), 500],
    // Each capture starts with no cache, so its placeholder search must not read the later islands.
    ['capturing fragment-rooted islands that share one parent and fill a placeholder', (n) => {
      const nodes = childrenOf(`<!--[--><li></li>${OPEN}<!--[--><b></b><!--]-->${CLOSE}<!--]-->`.repeat(n))
      const starts = Array.from({ length: n }, (_, i) => nodes[8 * i]!)
      return () => starts.forEach(start => expect(outerHTMLOf(start, NONCE)).not.toBe(''))
    }, 200],
    // Each island has its own nonce, so the later islands hold no closing comment for its placeholder.
    ['capturing fragment-rooted islands that share one parent and leave a filled placeholder open', (n) => {
      const { starts, nonces } = openPlaceholderIslands(n)
      return () => starts.forEach((start, i) => expect(outerHTMLOf(start, nonces[i]!)).toBe(''))
    }, 200],
    ['walking fragment-rooted islands that share one parent and leave a filled placeholder open', (n) => {
      const { starts, nonces } = openPlaceholderIslands(n)
      return () => starts.forEach((start, i) => domToVNode(start, { nonce: nonces[i]! }))
    }, 200],
    ['capturing a fragment-rooted island with placeholders holding a stray fragment start', (n) => {
      const root = parse(`<!--[-->${STRAY_PLACEHOLDER.repeat(n)}<!--]-->`)
      return () => outerHTMLOf(root, NONCE)
    }, 500],
    // A region holds as many slot calls as its HTML, so they need no budget of their own.
    ['reading the slot calls of one `v-load-client` region, with nested regions', n => walk(`<section>${COMPONENT_OPEN}<ul>${`${SLOT_CALL}${CLOSED_COMPONENT}`.repeat(n)}</ul><!--${MARKERS.componentEnd}--></section>`)],
    ['reading slot call openers without a closing comment', n => walk(`<section>${COMPONENT_OPEN}${SLOT_CALL_OPEN.repeat(n)}<div>${`${SLOT_CALL_OPEN}${COMPONENT_OPEN}`.repeat(n)}</div><!--${MARKERS.componentEnd}--></section>`)],
    ['walking one `v-load-client` region holding placeholders with a stray fragment start', n => walk(`<section>${COMPONENT_OPEN}${STRAY_PLACEHOLDER.repeat(n)}<!--${MARKERS.componentEnd}--></section>`, true), 500],
    ['walking disabled teleports holding a placeholder with a stray fragment start', n => walk(`<section>${`${DISABLED_TELEPORT}<!--teleport start-->${STRAY_PLACEHOLDER}<!--teleport end-->`.repeat(n)}</section>`, true), 500],
    ['walking slot placeholder openers followed by a fragment start, without any end', n => walk(`<section>${`${OPEN}<!--[-->`.repeat(n)}</section>`, true), 500],
    ['refetching placeholders with fallback HTML with the previous tree', (n) => {
      const html = `<i>x</i><!--${MARKERS.slot}${encodeMarker(['a', null, null, '<u>f</u>'])}-->${CLOSE}`.repeat(n)
      const previous = htmlToVNode(html, { nonce: NONCE })
      return () => htmlToVNode(html, { nonce: NONCE, previous })
    }],
    ['refetching static runs that all differ from the previous ones', (n) => {
      const previous = htmlToVNode('<i>a</i><!---->'.repeat(n), { nonce: NONCE })
      return () => htmlToVNode('<i>b</i><!---->'.repeat(n), { nonce: NONCE, previous })
    }],
  ])('client stays linear %s', (_, setup, n = 2000) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Work on twice the input relative to the input, so constant factors cancel out.
    const base = domReadsOf(setup(n))
    if (base === 0) { throw new Error('The DOM read counter counted no reads, so growth cannot be measured.') }
    expect(domReadsOf(setup(2 * n)) / base).toBeLessThan(MAX_GROWTH)
  })

  it('compares each previous static run at most once on refetch', () => {
    const html = '<i>ab</i><!---->'.repeat(500)
    const previous = htmlToVNode(html, { nonce: NONCE })!
    splitStaticText(previous)
    const owner = ownerOf(document.createElement('i'), 'isEqualNode') as Node
    const isEqualNode = owner.isEqualNode
    let compared = 0
    // Only run roots are counted, as an implementation may compare children through the same method.
    vi.spyOn(owner, 'isEqualNode').mockImplementation(function (this: Node, other: Node | null) {
      if (this.parentNode?.nodeType === Node.DOCUMENT_FRAGMENT_NODE) { compared++ }
      return isEqualNode.call(this, other)
    })
    const next = htmlToVNode(html, { nonce: NONCE, previous })!
    expect(compared).toBeGreaterThan(0)
    expect(compared).toBeLessThanOrEqual(500)
    expect(staticEls(next).some(el => staticEls(previous).includes(el))).toBe(false)
  })

  it('renders server output within a constant factor of deeply nested fallback HTML', async () => {
    const island = nested(8, 'missing', 'a'.repeat(100_000))
    expect((await serverHtml(island, {})).length).toBeLessThan(5 * island.length)
  })
})

describe('static runs reused on refetch', () => {
  it.each<[string, string, string, boolean, ((previous: VNode) => void)?]>([
    ['an identical run', '<i>a</i><!----><b>c</b>', '<i>a</i><!----><b>c</b>', true],
    // The parser never splits text, so the previous tree's live DOM is split by hand.
    ['a run with the same HTML but split text nodes', '<i>ab</i>', '<i>ab</i>', false, splitStaticText],
    ['a run whose attributes come in another order', '<i a="1" b="2">x</i>', '<i b="2" a="1">x</i>', false],
  ])('%s', (_, before, after, reused, mutate) => {
    const previous = htmlToVNode(before, { nonce: NONCE })!
    mutate?.(previous)
    const next = htmlToVNode(after, { nonce: NONCE, previous })!
    const previousEls = staticEls(previous)
    expect(staticEls(next).length).toBeGreaterThan(0)
    expect(staticEls(next).every(el => previousEls.includes(el))).toBe(reused)
  })

  it.each([0, 5])('reuses identical runs in document order with the first %i previous runs changed', (changed) => {
    const html = '<i>ab</i><!---->'.repeat(50)
    const previous = htmlToVNode(html, { nonce: NONCE })!
    splitStaticText(previous, changed)
    const next = htmlToVNode(html, { nonce: NONCE, previous })!
    // Each new run first drops the changed runs, then takes the next equal one in order.
    expect(staticEls(next).slice(0, 50 - changed)).toEqual(staticEls(previous).slice(changed))
  })
})

// Checks that a client render matches the server one and that hydration reports no mismatch.
async function expectSamePlaceholders (island: string, slots: Slots): Promise<string> {
  const server = await serverHtml(island, slots)
  // The server render wraps each rendered slot in fragment anchors.
  // A client render has them as empty text.
  expect(await clientHtml(island, slots)).toBe(server.replaceAll('<!--[!-->', '').replaceAll('<!--[-->', '').replaceAll('<!--]-->', ''))
  expect(hydrationWarnings(server, slots)).toEqual([])
  return server
}

function expectCounts (html: string, counts: Record<string, number>): void {
  for (const [part, n] of Object.entries(counts)) { expect(count(html, part), part).toBe(n) }
}

// The catalog picks `console.warn` in dev or `console.error` in prod when the module first loads.
// This collects the calls of either.
function reportedCalls (): () => string[] {
  const spies = [
    vi.spyOn(console, 'warn').mockImplementation(() => {}),
    vi.spyOn(console, 'error').mockImplementation(() => {}),
  ]
  return () => spies.flatMap(spy => spy.mock.calls.map(call => call.join(' ')))
}

function hydrationWarnings (html: string, slots: Slots): string[] {
  const warnings: string[] = []
  const root = parse(html)
  const vnode = domToVNode(root, { nonce: NONCE, slots })!
  const app = createSSRApp({ render: () => vnode })
  app.config.warnHandler = (message) => { warnings.push(message) }
  app.mount(root.parentNode as Element)
  app.unmount()
  return warnings
}

// Placeholders for slots the page passes, renders empty, lacks or reserves.
// They nest in fallbacks and elements, next to regions the server leaves alone.
// Runs are long enough to reach the cap.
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
        html += `<!--${MARKERS.slot}${encodeMarker([name(), null, null, fallback()])}--><p>x</p>${CLOSE}`
        break
      case 'element':
        html += depth < 3 ? `<section>${randomIsland(random, depth + 1)}</section>` : ''
        break
    }
  }
  return html
}

function placeholder (name: string, fallback: string): string {
  return `<!--${MARKERS.slot}${encodeMarker([name, null, null, fallback])}-->${CLOSE}`
}

function placeholders (n: number, name: string): string {
  return placeholder(name, NONE).repeat(n)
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

// Whether each slot placeholder in `vnodes` takes a page slot.
function filledOf (vnodes: VNode[]): boolean[] {
  return vnodes.filter(vnode => vnode.type === slotPlaceholder).map(vnode => !!vnode.props!.pageSlots())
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

function count (html: string, part: string): number {
  return html.split(part).length - 1
}

function parse (html: string): ChildNode {
  return childrenOf(html)[0]!
}

function childrenOf (html: string): ChildNode[] {
  const container = document.createElement('div')
  container.innerHTML = html
  return Array.from(container.childNodes)
}

// The walk of the island DOM in `html`, with a page slot for `a` when `withSlot` is set.
function walk (html: string, withSlot = false): () => unknown {
  const root = parse(html)
  const slots = withSlot ? { a: () => [h('i')] } : undefined
  return () => domToVNode(root, { nonce: NONCE, slots })
}

function openPlaceholderIslands (n: number): { starts: ChildNode[], nonces: string[] } {
  const nonces = Array.from({ length: n }, (_, i) => i.toString(16).padStart(24, '0'))
  const nodes = childrenOf(nonces.map(nonce => `<!--[--><!--${createMarkerSet(nonce).slot}${encodeMarker(['default', null, null, ''])}--><!--[-->x<!--]-->${'<!---->'.repeat(20)}<!--]-->`).join(''))
  return { starts: nodes.filter((_, i) => i % 26 === 0), nonces }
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
  const restore: Array<() => void> = []
  const samples = [document.createElement('i'), document.createTextNode(''), document.createComment('')]
  for (const name of DOM_READS) {
    const owners = new Set(samples.map(sample => ownerOf(sample, name)).filter(owner => owner !== null))
    if (owners.size === 0) { throw new Error(`The DOM read counter found no accessor for \`${name}\` on the happy-dom node prototypes.`) }
    for (const owner of owners) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, name)!
      if (!descriptor.get && typeof descriptor.value !== 'function') { throw new Error(`\`${name}\` is neither an accessor nor a method.`) }
      Object.defineProperty(owner, name, descriptor.get
        ? { ...descriptor, get () { reads++; return descriptor.get!.call(this) } }
        : { ...descriptor, value (this: Node, ...args: unknown[]) { reads++; return descriptor.value.apply(this, args) } })
      restore.push(() => Object.defineProperty(owner, name, descriptor))
    }
  }
  try {
    fn()
  } finally {
    for (const undo of restore) { undo() }
  }
  return reads
}

function staticVNodes (vnode: VNode): VNode[] {
  if (vnode.type === Static) { return [vnode] }
  return Array.isArray(vnode.children) ? (vnode.children as VNode[]).flatMap(staticVNodes) : []
}

function staticEls (vnode: VNode): unknown[] {
  return staticVNodes(vnode).map(run => run.el)
}

// Splits the text of the first `count` static `<i>` in two adjacent text nodes, keeping their HTML.
function splitStaticText (vnode: VNode, count = Number.POSITIVE_INFINITY): void {
  for (const run of staticVNodes(vnode).slice(0, count)) { ((run.el as Element).firstChild as Text).splitText(1) }
}

function ownerOf (node: Node, name: string): object | null {
  let owner: object | null = Object.getPrototypeOf(node)
  while (owner && !Object.hasOwn(owner, name)) { owner = Object.getPrototypeOf(owner) }
  return owner
}
