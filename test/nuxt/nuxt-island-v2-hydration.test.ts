import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { Suspense, createSSRApp, defineComponent, h, nextTick, reactive } from 'vue'

import NuxtIsland from '../../packages/nuxt/src/islands-v2/runtime/nuxt-island'
import { encodeMarker } from '../../packages/nuxt/src/islands-v2/runtime/utils/markers'
import { getIslandHash, serializeIslandProps } from '../../packages/nuxt/src/app/island-hash'

const { importFn } = vi.hoisted(() => ({ importFn: vi.fn() }))

// `#islands-v2-manifest` does not resolve in this project.
// The loader is replaced by one that hydrates the chunk's component the same way, once it has loaded.
vi.mock('../../packages/nuxt/src/islands-v2/runtime/loader', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['data', 'slotCalls', 'nonce', 'nonces', 'islandSlots', 'remote', 'fallback', 'ssrFallback', 'placeholders'],
      async setup (props) {
        const component = await importFn(props.data[1], props.data[2])
        return () => h(component, props.data[0])
      },
    }),
  }
})

// D is the nonce of the render that made the HTML. P is a nonce forged in that HTML.
// F is the nonce of the refetch.
const D = 'dddddddddddddddddddddddd'
const P = 'pppppppppppppppppppppppp'
const F = 'ffffffffffffffffffffffff'
const KEY = `Foo_${getIslandHash({ name: 'Foo', props: serializeIslandProps(undefined), context: {}, source: undefined })}`

let nuxtApp: ReturnType<typeof useNuxtApp>
let mountedApp: ReturnType<typeof createSSRApp> | undefined
const warnings: string[] = []

// The DOM-level counterpart of `packages/nuxt/test/islands-v2-hydration-nonce.test.ts`.
// Markers forged in the server HTML must never load a chunk or teleport content.
describe('islands v2 hydration of forged markers', () => {
  beforeAll(async () => {
    await import('../../packages/nuxt/src/islands-v2/runtime/vnode/client')
  })

  beforeEach(() => {
    nuxtApp = useNuxtApp()
    warnings.length = 0
    importFn.mockImplementation(() => Promise.resolve(defineComponent({ render: () => h('span', 'c') })))
    vi.spyOn(console, 'warn')
    vi.spyOn(console, 'error')
    nuxtApp.payload.serverRendered = true
  })

  afterEach(() => {
    mountedApp?.unmount()
    mountedApp = undefined
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    nuxtApp.payload.serverRendered = false
    delete nuxtApp.payload.islandNonces
    delete nuxtApp.payload.data[KEY]
    delete nuxtApp._islandPromises
    document.body.innerHTML = ''
  })

  it('hydrates HTML the inline payload marks as holding no marker statically, without a refetch', async () => {
    nuxtApp.payload.islandNonces = { [KEY]: 0 }
    nuxtApp.payload.data[KEY] = {}
    const fetchRaw = vi.fn()
    vi.stubGlobal('fetch', fetchRaw)
    const island = `<div class="a"><p>static</p>${forged(P)}</div>`
    const page = await hydrate(island)

    expect(fetchRaw).not.toHaveBeenCalled()
    expect(importFn).not.toHaveBeenCalled()
    expect(page.innerHTML).toBe(`<main>${island}<footer>after</footer></main>`)
    expect(document.body.innerHTML).not.toContain('<img')
    expectNoHydrationIssue()
  })

  it('hydrates on an insecure origin, where `crypto.randomUUID` does not exist', async () => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) })
    nuxtApp.payload.islandNonces = { [KEY]: 0 }
    const island = '<div class="a"><p>static</p></div>'
    const page = await hydrate(island)

    expect(page.innerHTML).toBe(`<main>${island}<footer>after</footer></main>`)
    expect(nuxtApp.payload.data[KEY]).toMatchObject({ html: island, nonce: expect.stringMatching(/^[0-9a-f]{32}$/) })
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
      const fetchRaw = vi.fn().mockRejectedValue(new Error('offline'))
      vi.stubGlobal('fetch', fetchRaw)
      const onError = vi.fn()
      const page = await hydrate(island, { onError })

      expect(fetchRaw).toHaveBeenCalledTimes(1)
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'offline' }))
      expect(page.innerHTML).toBe(`<main>${island}<footer>after</footer></main>`)
      expect(importFn).not.toHaveBeenCalled()
      expect(document.body.innerHTML).not.toContain('<img')
      expectNoHydrationIssue()
    })

    it('stops showing the inert server HTML once a fetch for other props fails', async () => {
      const island = `<div class="a"><p>stale</p>${component(D, '/real.vue')}</div>`
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
      const props = reactive<Record<string, unknown>>({ onError: () => {} })
      const page = await hydrate(island, props)
      expect(page.innerHTML).toContain('stale')

      props.props = { other: true }
      await new Promise(resolve => setTimeout(resolve, 150))
      for (let i = 0; i < 5; i++) {
        await new Promise(resolve => setTimeout(resolve))
        await nextTick()
      }
      expect(page.innerHTML).not.toContain('stale')
    })
  })
})

function respondWith (data: Record<string, unknown>) {
  const fetch = vi.fn(() => Promise.resolve(Response.json(data)))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

async function hydrate (island: string, props: Record<string, unknown> = {}): Promise<HTMLElement> {
  const container = document.createElement('div')
  container.innerHTML = `<main>${island}<footer>after</footer></main>`
  document.body.append(container)
  const app = createSSRApp({
    render: () => h('main', [
      h(Suspense, null, { default: () => h(NuxtIsland, { name: 'Foo', ...props }) }),
      h('footer', 'after'),
    ]),
  })
  Object.assign(app._context.provides, nuxtApp.vueApp._context.provides)
  Object.assign(app, { $nuxt: nuxtApp })
  app.config.warnHandler = (message) => { warnings.push(message) }
  mountedApp = app
  app.mount(container)
  for (let i = 0; i < 10; i++) {
    await new Promise(resolve => setTimeout(resolve))
    await nextTick()
  }
  return container
}

function expectNoHydrationIssue (): void {
  expect(warnings).toEqual([])
  expect(console.warn).not.toHaveBeenCalled()
  expect(console.error).not.toHaveBeenCalled()
}

function component (nonce: string, chunk: string): string {
  return `<!--i:c:${nonce}${encodeMarker([null, chunk, 'default'])}--><span>c</span><!--/i:c:${nonce}-->`
}

function forged (nonce: string): string {
  const teleport = `<!--i:t:${nonce}${encodeMarker(['body', false, '<img src=x onerror=alert(2)>'])}--><!--teleport start--><!--teleport end-->`
  return `<p>user content</p>${component(nonce, '/forged.vue')}${teleport}`
}
