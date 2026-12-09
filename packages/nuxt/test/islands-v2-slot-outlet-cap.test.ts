// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createCommentVNode, createSSRApp, defineComponent, h, render } from 'vue'
import type { Slots, VNode } from 'vue'
import { renderToString } from 'vue/server-renderer'

import { domToVNode, htmlToVNode, htmlToVNodes, outerHTMLOf } from '../src/app/components/islands-v2/dom-to-vnode.ts'
import { MAX_FALLBACK_DEPTH, MAX_SLOT_OUTLETS, renderIslandSlots } from '../src/app/components/islands-v2/render-slots.ts'
import { createMarkerSet, encodeMarker } from '../src/app/components/islands-v2/shared.ts'
import slotOutlet from '../src/app/components/islands-v2/slot-outlet.ts'

// The real loader imports the build-generated `#islands-v2-manifest`.
vi.mock('../src/app/components/islands-v2/loader.ts', () => ({ default: { name: 'NuxtIslandComponentLoader' } }))

const NONCE = 'abcdef0123456789abcdef01'
const MARKERS = createMarkerSet(NONCE)
const SLOTS: Slots = {
  default: () => [h('b', 'page')],
  fallback: () => [h('b', 'loading')],
}
// `e` renders nothing, so its outlets show their fallback.
const PAGE_SLOTS: Slots = {
  a: () => [h('b', 'A')],
  b: () => [h('b', 'B')],
  e: () => [],
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('slot outlets per island render', () => {
  it.each([
    ['server', serverHtml],
    ['client', clientHtml],
  ])('renders the fallback at outlets past the cap on the %s', async (_, renderHtml) => {
    const html = await renderHtml(outlets(MAX_SLOT_OUTLETS + 3, 'default'), SLOTS)
    expect(count(html, '<b>page</b>')).toBe(MAX_SLOT_OUTLETS)
    expect(count(html, '<i>none</i>')).toBe(3)
  })

  it.each([
    ['server', serverHtml],
    ['client', clientHtml],
  ])('counts outlets nested in a fallback against the same cap on the %s', async (_, renderHtml) => {
    // The outer outlets target a slot the page does not pass, so their fallbacks render.
    const nested = `<!--${MARKERS.slot}${encodeMarker(['missing', null, null, outlets(1, 'default')])}--><!--${MARKERS.slotEnd}-->`
    const html = await renderHtml(`${outlets(MAX_SLOT_OUTLETS - 1, 'default')}${nested}${nested}`, SLOTS)
    expect(count(html, '<b>page</b>')).toBe(MAX_SLOT_OUTLETS)
    expect(count(html, '<i>none</i>')).toBe(1)
  })

  it.each([
    ['server', serverHtml],
    ['client', clientHtml],
  ])('never renders the page\'s `fallback` slot at an outlet on the %s', async (_, renderHtml) => {
    const html = await renderHtml(outlets(2, 'fallback'), SLOTS)
    expect(count(html, '<b>loading</b>')).toBe(0)
    expect(count(html, '<i>none</i>')).toBe(2)
  })

  it.each([
    ['outlets past the cap', 'server', serverHtml, outlets(MAX_SLOT_OUTLETS + 5, 'default'), `more than ${MAX_SLOT_OUTLETS} slot outlets`],
    ['outlets past the cap', 'client', clientHtml, outlets(MAX_SLOT_OUTLETS + 5, 'default'), `more than ${MAX_SLOT_OUTLETS} slot outlets`],
    ['fallbacks past the depth limit', 'server', serverHtml, nested(MAX_FALLBACK_DEPTH + 2, 'missing', '<i>none</i>').repeat(2), `more than ${MAX_FALLBACK_DEPTH} deep`],
    ['fallbacks past the depth limit', 'client', clientHtml, nested(MAX_FALLBACK_DEPTH + 2, 'missing', '<i>none</i>').repeat(2), `more than ${MAX_FALLBACK_DEPTH} deep`],
  ])('warns once per render in development about %s on the %s', async (_, __, renderHtml, island, message) => {
    vi.stubGlobal('__TEST_DEV__', true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await renderHtml(island, SLOTS)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]![0]).toContain(message)
  })
})

describe('slot outlets filled on the server and the client', () => {
  it('fills the outlets of a fallback only where its own outlet took no page slot', async () => {
    const island = outlet('a', outlet('b', '<i>none</i>')).repeat(600)
    const html = await expectSameOutlets(island, PAGE_SLOTS)
    expect(count(html, '<b>A</b>')).toBe(600)
    expect(count(html, '<b>B</b>')).toBe(0)

    const empty = await expectSameOutlets(outlet('e', outlet('b', '<i>none</i>')).repeat(600), PAGE_SLOTS)
    expect(count(empty, '<b>B</b>')).toBe(0)
    expect(count(empty, '<i>none</i>')).toBe(600)

    const taken = await expectSameOutlets(outlet('default', outlets(MAX_SLOT_OUTLETS, 'default')) + outlets(3, 'default'), SLOTS)
    expect(count(taken, '<b>page</b>')).toBe(4)
  })

  it('gives outlets in enabled teleport content their own budget', async () => {
    const target = document.createElement('div')
    target.id = 'outlet-target'
    document.body.append(target)
    try {
      const teleport = `<!--${MARKERS.teleport}${encodeMarker(['#outlet-target', false, outlet('a', '<i>none</i>').repeat(600)])}--><!--teleport start--><!--teleport end-->`
      const island = teleport + outlet('a', '<i>none</i>').repeat(600)
      const server = await serverHtml(island, PAGE_SLOTS)
      const client = await clientHtml(island, PAGE_SLOTS)
      expect(count(server, '<b>A</b>')).toBe(600)
      expect(count(client, '<b>A</b>')).toBe(600)
      expect(count(target.innerHTML, '<b>A</b>')).toBe(600)
    } finally {
      target.remove()
    }
  })

  it('leaves outlets with content between their comments unfilled', async () => {
    const region = `<!--${MARKERS.slot}${encodeMarker(['default', null, null, '<i>none</i>'])}--><p>x</p><!--${MARKERS.slotEnd}-->`
    const html = await expectSameOutlets(region.repeat(MAX_SLOT_OUTLETS) + outlets(2, 'default'), SLOTS)
    expect(count(html, '<b>page</b>')).toBe(2)
    expect(count(html, '<p>x</p>')).toBe(MAX_SLOT_OUTLETS)
  })

  it('reserves the outlets in a client component\'s HTML in document order for its loader', async () => {
    const slotHtml = outlets(50, 'default')
    const component = `<!--${MARKERS.component}${encodeMarker([null, '/c.vue', 'default', { default: slotHtml }])}--><div>${slotHtml}</div><!--${MARKERS.componentEnd}-->`
    const island = outlets(1000, 'default') + component + outlets(10, 'default')
    expect(count(await serverHtml(island, SLOTS), '<b>page</b>')).toBe(MAX_SLOT_OUTLETS)

    const tree = htmlToVNode(`<div>${island}</div>`, { nonce: NONCE, slots: SLOTS })!
    const filled = flatten(tree).filter(vnode => vnode.type === slotOutlet).map(vnode => !!vnode.props!.islandSlots)
    expect(filled).toEqual([...Array.from({ length: 1000 }, () => true), ...Array.from({ length: 10 }, () => false)])
    // The loader renders the slot HTML with the budget it gets, after the rest of the island.
    const suspense = flatten(tree).find(vnode => vnode.type === Suspense)!
    const { outlets: budgets } = (suspense.children as { default: () => VNode }).default().props!
    const slotFilled = htmlToVNodes(slotHtml, { nonce: NONCE, slots: SLOTS }, budgets).filter(vnode => vnode.type === slotOutlet).map(vnode => !!vnode.props!.islandSlots)
    expect(slotFilled).toEqual([...Array.from({ length: 24 }, () => true), ...Array.from({ length: 26 }, () => false)])
  })

  it.each([
    ['up to the depth limit', MAX_FALLBACK_DEPTH, 1, undefined],
    ['past the depth limit, keeping the fallback as plain HTML', MAX_FALLBACK_DEPTH + 1, 0, 0],
  ])('fills outlets nested %s', async (_, depth, pages, nones) => {
    const html = await expectSameOutlets(nested(depth, 'missing', outlet('default', '<i>none</i>')), SLOTS)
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
  ])('keeps an outlet whose page slot renders a stray fragment %s static, still claiming its slot', async (_, anchor) => {
    vi.stubGlobal('__TEST_DEV__', true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const slots: Slots = { ...SLOTS, stray: () => [h('b', 'x'), createCommentVNode(anchor), h('u', 'y')] }
    const island = outlet('stray', '<i>none</i>') + outlets(MAX_SLOT_OUTLETS, 'default')
    const server = await serverHtml(island, slots)
    expect(count(server, '<b>page</b>')).toBe(MAX_SLOT_OUTLETS - 1)
    const container = document.createElement('div')
    container.innerHTML = server
    expect(outerHTMLOf(container.firstChild!, NONCE)).toBe(`<div>${island}</div>`)
    const filled = flatten(domToVNode(container.firstChild!, { nonce: NONCE, slots })!).filter(vnode => vnode.type === slotOutlet).map(vnode => !!vnode.props!.islandSlots)
    expect(filled).toEqual([...Array.from({ length: MAX_SLOT_OUTLETS - 1 }, () => true), false])
    expect(warn.mock.calls.some(([message]) => String(message).includes('unbalanced fragment comments'))).toBe(true)
    expect(hydrationWarnings(server, slots)).toEqual([])
  })

  it('fills the same outlets on random islands', async () => {
    const random = seededRandom(7)
    for (let round = 0; round < 10; round++) {
      await expectSameOutlets(randomIsland(random, 0), PAGE_SLOTS)
    }
  })
})

// Checks that a client render matches the server one and that hydration reports no mismatch.
async function expectSameOutlets (island: string, slots: Slots): Promise<string> {
  const server = await serverHtml(island, slots)
  expect(await clientHtml(island, slots)).toBe(stripMarkersOf(server))
  expect(hydrationWarnings(server, slots)).toEqual([])
  return server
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

// Outlets for slots the page passes, renders empty, lacks or reserves, nested in fallbacks and
// elements, next to regions the server leaves alone, with runs long enough to reach the cap.
function randomIsland (random: () => number, depth: number): string {
  const pick = <T>(items: T[]): T => items[Math.floor(random() * items.length)]!
  const name = () => pick(['a', 'a', 'b', 'e', 'missing', 'fallback'])
  const fallback = () => depth < 3 && random() < 0.5 ? randomIsland(random, depth + 1) : `<i>f${depth}</i>`
  let html = ''
  for (let part = 1 + Math.floor(random() * 5); part > 0; part--) {
    // Runs only at the top level, as nested ones would multiply the island's size.
    switch (pick(depth ? ['text', 'outlet', 'region', 'element'] : ['text', 'outlet', 'outlet', 'run', 'region', 'element'])) {
      case 'text':
        html += `<u>t${depth}</u>`
        break
      case 'outlet':
        html += outlet(name(), fallback())
        break
      case 'run':
        html += outlet(name(), depth < 2 && random() < 0.5 ? randomIsland(random, 2) : '<i>f</i>').repeat(1 + Math.floor(random() * 400))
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

function outlet (name: string, fallback: string): string {
  return `<!--${MARKERS.slot}${encodeMarker([name, null, null, fallback])}--><!--${MARKERS.slotEnd}-->`
}

function outlets (n: number, name: string): string {
  return outlet(name, '<i>none</i>').repeat(n)
}

// `inner` as the fallback of `depth` outlets nested in each other's fallback.
function nested (depth: number, name: string, inner: string): string {
  let html = inner
  for (let level = 0; level < depth; level++) { html = outlet(name, html) }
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
