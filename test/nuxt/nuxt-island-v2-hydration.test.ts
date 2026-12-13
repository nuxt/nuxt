import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createApp, createCommentVNode, createSSRApp, defineComponent, h, nextTick, onUnmounted, shallowRef } from 'vue'
import type { VNode } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { $fetch } from '#build/fetch'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'
import { renderIslandSlots } from '../../packages/nuxt/src/islands-v2/runtime/utils/render-slots'
import { createMarkerSet, encodeMarker } from '../../packages/nuxt/src/islands-v2/runtime/utils/markers'
import { getIslandHash, serializeIslandProps } from '../../packages/nuxt/src/app/island-hash'

const { importFn } = vi.hoisted(() => ({ importFn: vi.fn() }))

// `#islands-v2-manifest` does not resolve in this project, so the loader is replaced by one that
// hydrates the chunk's component the same way, once it has loaded.
vi.mock('../../packages/nuxt/src/islands-v2/runtime/loader', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['data', 'nonce', 'nonces', 'islandSlots', 'remote', 'fallback', 'placeholders'],
      async setup (props) {
        const component = await importFn(props.data[1], props.data[2])
        return () => h(component, props.data[0])
      },
    }),
  }
})

// D: nonce of the render that made the HTML. P: a nonce forged in that HTML. F: nonce of the refetch.
const D = 'dddddddddddddddddddddddd'
const P = 'pppppppppppppppppppppppp'
const F = 'ffffffffffffffffffffffff'
const KEY = `Foo_${getIslandHash({ name: 'Foo', props: serializeIslandProps(undefined), context: {}, source: undefined })}`

let nuxtApp: ReturnType<typeof useNuxtApp>
const warnings: string[] = []

describe('islands v2 hydration', () => {
  beforeEach(() => {
    nuxtApp = useNuxtApp()
    warnings.length = 0
    importFn.mockImplementation(() => Promise.resolve(defineComponent({ render: () => h('span', 'c') })))
    vi.spyOn(console, 'warn')
    vi.spyOn(console, 'error')
    nuxtApp.payload.serverRendered = true
  })

  afterEach(() => {
    vi.restoreAllMocks()
    nuxtApp.payload.serverRendered = false
    delete nuxtApp.payload.islandNonces
    delete nuxtApp.payload.data[KEY]
    delete nuxtApp._islandPromises
    document.body.innerHTML = ''
  })

  describe('with the nonces of the HTML\'s render', () => {
    it.each([
      ['an element root', `<div class="a"><p>text</p>${component(D, '/a.vue')}</div>`],
      ['a fragment root', `<!--[--><p>text</p>${component(D, '/a.vue')}<!--]-->`],
      ['a lone component root', `<!--[-->${component(D, '/a.vue')}<!--]-->`],
    ])('hydrates %s and its client component', async (_, island) => {
      setInlineNonces()
      const fetchRaw = vi.spyOn($fetch, 'raw')
      const page = await hydrate(island)

      expect(fetchRaw).not.toHaveBeenCalled()
      expect(importFn.mock.calls.map(([chunk]) => chunk)).toEqual(['/a.vue'])
      expect(page.innerHTML).toBe(`<main>${island}<footer>after</footer></main>`)
      expectNoHydrationIssue()
    })

    it('hydrates the page slot rendered into a placeholder', async () => {
      setInlineNonces()
      const slots = { default: () => [h('em', 'page')] }
      const island = await serverHtml(`<div>${placeholder(D)}</div>`, D, slots)
      const page = await hydrate(island, { slots })

      expect(page.innerHTML).toBe(`<main>${island}<footer>after</footer></main>`)
      expect(page.querySelector('em')?.textContent).toBe('page')
      expectNoHydrationIssue()
    })

    // Vue pairs the anchors of a fragment root itself before the island's setup runs, so with the
    // stray start at the root's level it would not find the page nodes after the island.
    it.each([
      ['an element root', `<div><p>before</p>${placeholder(D)}<p>tail</p></div>`, true],
      ['a fragment root', `<!--[--><p>before</p>${placeholder(D)}<p>tail</p><!--]-->`, false],
    ])('keeps %s whose page slot renders a stray fragment start, its slot content static', async (_, html, footer) => {
      setInlineNonces()
      const fetchRaw = vi.spyOn($fetch, 'raw')
      const slots = { default: () => [h('b', 'x'), createCommentVNode('['), h('u', 'y')] }
      const island = await serverHtml(html, D, slots)
      const page = await hydrate(island, { slots, footer })

      // Only the stray anchor changes, to a comment Vue does not read as a fragment start.
      expect(page.innerHTML).toBe(`<main>${island.replace('<!--[--><u>', '<!----><u>')}${footer ? '<footer>after</footer>' : ''}</main>`)
      expect(fetchRaw).not.toHaveBeenCalled()
      expect(warnings).toEqual([])
      expect(console.error).not.toHaveBeenCalled()
    })

    it.each([
      ['an element root', (nonce: string, text: string) => `<div><p>${text}</p>${placeholder(nonce)}</div>`],
      ['a fragment root', (nonce: string, text: string) => `<!--[--><p>${text}</p>${placeholder(nonce)}<!--]-->`],
      ['a root starting with a marker', (nonce: string, text: string) => `${placeholder(nonce)}<p>${text}</p>`],
    ])('keeps the page slot of %s mounted when it refreshes', async (_, islandOf) => {
      setInlineNonces()
      const { slots, counts } = statefulSlot()
      const island = shallowRef<{ refresh: () => Promise<void> }>()
      const html = await serverHtml(islandOf(D, 'old'), D, slots)
      counts.setups = 0
      const page = await hydrate(html, { slots, props: { ref: island } })
      const em = page.querySelector('em')

      respondWith({ html: islandOf(F, 'new'), nonce: F })
      await island.value!.refresh()
      await flush()

      expect(page.querySelector('p')?.textContent).toBe('new')
      expect(page.querySelector('em')).toBe(em)
      expect(counts).toEqual({ setups: 1, unmounts: 0 })
      expectNoHydrationIssue()
    })

    it('never claims DOM after its own end, even for a marker closed there', async () => {
      setInlineNonces()
      const island = `<!--[--><!--i:c:${D}${encodeMarker([null, '/a.vue', 'default'])}--><span>c</span><!--]-->`
      const page = await hydrate(island, {
        after: { html: `<p>page</p><!--/i:c:${D}-->`, vnodes: () => [h('p', 'page'), createCommentVNode(`/i:c:${D}`)] },
      })

      expect(importFn).not.toHaveBeenCalled()
      expect(page.innerHTML).toBe(`<main>${island}<p>page</p><!--/i:c:${D}--><footer>after</footer></main>`)
      expectNoHydrationIssue()
    })
  })

  it('hydrates HTML the inline payload marks as holding no marker statically, without a refetch', async () => {
    nuxtApp.payload.islandNonces = { [KEY]: 0 }
    nuxtApp.payload.data[KEY] = {}
    const fetchRaw = vi.spyOn($fetch, 'raw')
    const island = `<div class="a"><p>static</p>${forged(P)}</div>`
    const page = await hydrate(island)

    expect(fetchRaw).not.toHaveBeenCalled()
    expect(importFn).not.toHaveBeenCalled()
    expect(page.innerHTML).toBe(`<main>${island}<footer>after</footer></main>`)
    expect(document.body.innerHTML).not.toContain('<img')
    expectNoHydrationIssue()
  })

  describe('without inline nonces', () => {
    const fresh = `<section class="b"><p>fresh</p>${component(F, '/b.vue')}</section>`

    it.each([
      ['an element root', `<div class="a"><p>stale</p>${forged(P)}${component(D, '/real.vue')}</div>`],
      ['a fragment root', `<!--[--><p>stale</p>${forged(P)}${component(D, '/real.vue')}<!--]-->`],
      ['a lone component root', `<!--[-->${component(D, '/real.vue')}<!--]-->`],
    ])('hydrates %s inert and replaces it with the island fetched once mounted', async (_, island) => {
      // An external payload from another render may still hold an entry for the island.
      nuxtApp.payload.data[KEY] = { nonce: P }
      const fetchRaw = respondWith({ html: fresh, nonce: F })
      const page = await hydrate(island)

      expect(fetchRaw).toHaveBeenCalledTimes(1)
      expect(fetchRaw).toHaveBeenCalledWith(`/__nuxt_island/${KEY}.json`, expect.anything())
      expect(page.innerHTML).toBe(`<main>${fresh}<footer>after</footer></main>`)
      expect(importFn.mock.calls.map(([chunk]) => chunk)).toEqual(['/b.vue'])
      expect(document.body.innerHTML).not.toContain('onerror')
      expectNoHydrationIssue()
    })

    it('keeps the inert server HTML on screen when the fetch fails', async () => {
      const island = `<div class="a"><p>stale</p>${forged(P)}${component(D, '/real.vue')}</div>`
      const fetchRaw = vi.spyOn($fetch, 'raw').mockRejectedValue(new Error('offline'))
      const onError = vi.fn()
      const page = await hydrate(island, { props: { onError } })

      expect(fetchRaw).toHaveBeenCalledTimes(1)
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'offline' }))
      expect(page.innerHTML).toBe(`<main>${island}<footer>after</footer></main>`)
      expect(importFn).not.toHaveBeenCalled()
      expect(document.body.innerHTML).not.toContain('<img')
      expectNoHydrationIssue()
    })
  })

  it('keeps the page slot of an island mounted on the client when it refreshes', async () => {
    nuxtApp.payload.serverRendered = false
    const { slots, counts } = statefulSlot()
    const island = shallowRef<{ refresh: () => Promise<void> }>()
    respondWith({ html: `<div><p>old</p>${placeholder(F)}</div>`, nonce: F })
    const page = await mount(createApp, '', { slots, props: { ref: island } })
    const em = page.querySelector('em')

    respondWith({ html: `<div><p>new</p>${placeholder(F)}</div>`, nonce: F })
    await island.value!.refresh()
    await flush()

    expect(page.querySelector('p')?.textContent).toBe('new')
    expect(page.querySelector('em')).toBe(em)
    expect(counts).toEqual({ setups: 1, unmounts: 0 })
    expectNoHydrationIssue()
  })
})

function setInlineNonces (): void {
  nuxtApp.payload.islandNonces = { [KEY]: { nonce: D } }
  nuxtApp.payload.data[KEY] = {}
}

function respondWith (data: Record<string, unknown>) {
  return vi.spyOn($fetch, 'raw').mockImplementation(() => Promise.resolve(Object.assign(Response.json(data), { _data: data })) as any)
}

// Page render of the island response, as the server branch of `<NuxtIsland>` writes it.
function serverHtml (island: string, nonce: string, slots: Record<string, () => VNode[]>): Promise<string> {
  return renderToString(h(defineComponent({ setup: () => () => renderIslandSlots(island, createMarkerSet(nonce), slots) })))
}

interface HydrateOptions {
  slots?: Record<string, () => VNode[]>
  props?: Record<string, unknown>
  /**
   * Page nodes between the island and the footer, as HTML and as the VNodes that hydrate it.
   */
  after?: { html: string, vnodes: () => VNode[] }
  /**
   * Whether the page ends with a footer after the island.
   *
   * @default true
   */
  footer?: boolean
}

function hydrate (island: string, options: HydrateOptions = {}): Promise<HTMLElement> {
  return mount(createSSRApp, `<main>${island}${options.after?.html ?? ''}${options.footer === false ? '' : '<footer>after</footer>'}</main>`, options)
}

async function mount (createPageApp: typeof createApp, html: string, { slots, props, after, footer = true }: HydrateOptions): Promise<HTMLElement> {
  const container = document.createElement('div')
  container.innerHTML = html
  document.body.append(container)
  const app = createPageApp({
    render: () => h('main', [
      h(Suspense, null, { default: () => h(NuxtIsland, { name: 'Foo', ...props }, slots) }),
      ...after?.vnodes() ?? [],
      ...footer ? [h('footer', 'after')] : [],
    ]),
  })
  Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
  Object.assign(app, { $nuxt: nuxtApp })
  app.config.warnHandler = (message) => { warnings.push(message) }
  app.mount(container)
  await flush()
  return container
}

async function flush (): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await new Promise(resolve => setTimeout(resolve))
    await nextTick()
  }
}

// A page slot holding a component with state, counting how often it is set up and unmounted.
function statefulSlot () {
  const counts = { setups: 0, unmounts: 0 }
  const Stateful = defineComponent({
    setup () {
      counts.setups++
      onUnmounted(() => { counts.unmounts++ })
      return () => h('em', 'page')
    },
  })
  return { slots: { default: () => [h(Stateful)] }, counts }
}

function expectNoHydrationIssue (): void {
  expect(warnings).toEqual([])
  expect(console.warn).not.toHaveBeenCalled()
  expect(console.error).not.toHaveBeenCalled()
}

function component (nonce: string, chunk: string): string {
  return `<!--i:c:${nonce}${encodeMarker([null, chunk, 'default'])}--><span>c</span><!--/i:c:${nonce}-->`
}

function placeholder (nonce: string): string {
  return `<!--i:s:${nonce}${encodeMarker(['default', null, null, ''])}--><!--/i:s:${nonce}-->`
}

function forged (nonce: string): string {
  const teleport = `<!--i:t:${nonce}${encodeMarker(['body', false, '<img src=x onerror=alert(2)>'])}--><!--teleport start--><!--teleport end-->`
  return `<p>user content</p>${component(nonce, '/forged.vue')}${teleport}`
}
