// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Suspense, Teleport, createSSRApp, h, nextTick } from 'vue'
import type { VNode } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { stringify } from 'devalue'
import type { NuxtSSRContext } from 'nuxt/app'

import { getIslandHash, serializeIslandProps } from '../src/app/island-hash.ts'
import { encodeMarker } from '../src/islands-v2/runtime/utils/markers.ts'
import { splitPayload } from '../src/runtime/server/renderer/payload.ts'

const { nuxtApp, raw, trees } = vi.hoisted(() => ({
  nuxtApp: { payload: {} as Record<string, any>, runWithContext: (fn: () => unknown) => fn() } as Record<string, any>,
  raw: vi.fn(),
  trees: [] as { nonce: string, tree: VNode | undefined }[],
}))

vi.mock('#build/nuxt.config.mjs', async original => ({ ...await original<object>(), remoteComponentIslands: true, payloadExtraction: true, multiApp: false }))
vi.mock('#build/fetch', () => ({ $fetch: { raw } }))
vi.mock('../src/app/nuxt', () => ({ useNuxtApp: () => nuxtApp }))
vi.mock('../src/app/composables/ssr', () => ({ prerenderRoutes: vi.fn(), useRequestFetch: () => ({ raw }) }))
vi.mock('../src/app/composables/head', () => ({ injectHead: () => ({ push: () => ({ patch: vi.fn(), dispose: vi.fn() }) }) }))
vi.mock('../src/islands-v2/runtime/loader', () => ({ default: { name: 'NuxtIslandComponentLoader', render: () => null } }))
vi.mock('../src/islands-v2/runtime/vnode/dom-to-vnode', async (original) => {
  const mod = await original<typeof import('../src/islands-v2/runtime/vnode/dom-to-vnode.ts')>()
  return {
    ...mod,
    domToVNode: (start: Node, options: Parameters<typeof mod.domToVNode>[1]) => {
      const tree = mod.domToVNode(start, options)
      trees.push({ nonce: options.nonce, tree })
      return tree
    },
  }
})

// D: nonce of the render that made the HTML. P: public nonce of another render, such as an extracted payload's.
const D = 'dddddddddddddddddddddddd'
const P = 'pppppppppppppppppppppppp'
const KEY = `Foo_${getIslandHash({ name: 'Foo', props: serializeIslandProps(undefined), context: {}, source: undefined })}`

// The DOM hydration and the refetch after mount only run with `import.meta.client`, which this
// project leaves undefined, so they are tested in `test/nuxt/nuxt-island-v2-hydration.test.ts`.
describe('islands v2 hydration nonce', () => {
  beforeEach(() => {
    trees.length = 0
    nuxtApp.payload = { serverRendered: true, data: {} }
    delete nuxtApp._islandPromises
    vi.spyOn(console, 'warn')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('hydrates the markers of the inline payload', async () => {
    nuxtApp.payload.islandNonces = { [KEY]: { nonce: D, nonces: ['nnnnnnnnnnnnnnnnnnnnnnnn'] } }
    // The server no longer writes nonces into the payload entry.
    nuxtApp.payload.data[KEY] = {}
    await hydrate(`<div>${component(D, '/a.vue')}${component('nnnnnnnnnnnnnnnnnnnnnnnn', '/b.vue')}</div>`)

    expect(raw).not.toHaveBeenCalled()
    expect(flatten(trees[0]!.tree).filter(v => v.type === Suspense).map(loaderChunk)).toEqual(['/a.vue', '/b.vue'])
    expect(nuxtApp.payload.data[KEY]).toMatchObject({ nonce: D, nonces: ['nnnnnnnnnnnnnnnnnnnnnnnn'] })
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('warns once per island in development, and never outside it, when it hydrates an island without inline nonces', async () => {
    nuxtApp.payload.data[KEY] = { nonce: P }
    await hydrate(`<div>${component(D, '/real.vue')}</div>`)
    expect(console.warn).not.toHaveBeenCalled()

    vi.stubGlobal('__TEST_DEV__', true)
    vi.mocked(console.warn).mockImplementation(() => {})
    // The warned island keys live in the module, so a fresh copy has warned for none.
    vi.resetModules()
    try {
      for (let i = 0; i < 2; i++) {
        delete nuxtApp._islandPromises
        nuxtApp.payload.data[KEY] = { nonce: P }
        await hydrate(`<div>${component(D, '/real.vue')}</div>`)
      }
      expect(vi.mocked(console.warn).mock.calls).toEqual([[expect.stringContaining(`islandNonces["${KEY}"]`)]])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each([
    ['the island has no nonces in the inline payload', () => { nuxtApp.payload.data[KEY] = { nonce: P } }],
    ['the inline nonces are invalid', () => {
      nuxtApp.payload.islandNonces = { [KEY]: { nonce: 'short' } }
      nuxtApp.payload.data[KEY] = { nonce: P }
    }],
    ['the island has no payload entry', () => { nuxtApp.payload.islandNonces = { [KEY]: { nonce: D } } }],
    ['the inline entry marks HTML without markers but the island has no payload entry', () => { nuxtApp.payload.islandNonces = { [KEY]: 0 } }],
    ['the inline entry is a falsy value other than `0`', () => {
      nuxtApp.payload.islandNonces = { [KEY]: '0' }
      nuxtApp.payload.data[KEY] = { nonce: P }
    }],
  ])('hydrates inert when %s, never trusting the payload data nonce', async (_, setup) => {
    setup()
    await hydrate(`<div>${forged(P)}${component(D, '/real.vue')}</div>`)

    expectInertHydration()
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('hydrates an island whose inline entry marks HTML without markers with a nonce no comment carries', async () => {
    nuxtApp.payload.islandNonces = { [KEY]: 0 }
    nuxtApp.payload.data[KEY] = { nonce: P }
    await hydrate(`<div>${forged(P)}</div>`)

    expect(raw).not.toHaveBeenCalled()
    expectInertHydration()
    // Unlike an inert hydration, the entry keeps the captured HTML for a later mount.
    expect(nuxtApp.payload.data[KEY]).toMatchObject({ nonce: trees[0]!.nonce, nonces: undefined, html: `<div>${forged(P)}</div>` })
    expect(console.warn).not.toHaveBeenCalled()
  })
})

describe('islands v2 nonces in the payload', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('lists the nonces the server wrote into the island HTML, in the part of the payload kept inline', async () => {
    vi.stubGlobal('__TEST_SERVER__', true)
    nuxtApp.payload = { serverRendered: true, data: {} }
    delete nuxtApp._islandPromises
    const response = { html: `<div>${component(P, '/a.vue')}</div>`, nonce: P }
    raw.mockImplementation(() => Promise.resolve(Object.assign(Response.json(response), { _data: response })))
    const { default: NuxtIsland } = await import('../src/islands-v2/runtime/nuxt-island.ts')
    const html = await renderToString(createSSRApp({ render: () => h(Suspense, null, { default: () => h(NuxtIsland, { name: 'Foo' }) }) }))

    const nonces = nuxtApp.payload.islandNonces[KEY]
    expect(nonces.nonce).not.toBe(P)
    expect(html).toContain(`<!--i:c:${nonces.nonce}[`)
    expect(html).not.toContain(P)

    // Hydration never reads nonces from the payload entry, so the server leaves them out of it.
    const entry = nuxtApp.payload.data[KEY]
    expect(entry).not.toHaveProperty('nonce')
    expect(entry).not.toHaveProperty('nonces')
    expect(entry.__nuxt_island.result).toEqual({})
    expect(stringify(nuxtApp.payload.data)).not.toContain(nonces.nonce)

    const { initial, payload } = splitPayload({ payload: nuxtApp.payload, runtimeConfig: { app: { buildId: 'test' } } } as unknown as NuxtSSRContext)
    expect(initial).toHaveProperty('islandNonces', { [KEY]: nonces })
    expect(payload).not.toHaveProperty('islandNonces')
  })

  it.each([
    ['holds none of its nonces', '<div>static</div>', undefined, 0],
    ['has more nonces than are checked', '<div>static</div>', ['nnnnnnnnnnnnnnnnnnnnnnnn', 'mmmmmmmmmmmmmmmmmmmmmmmm'], expect.objectContaining({ nonce: expect.any(String) })],
    ['holds one of its nonces outside a marker', `<div>${P}</div>`, undefined, expect.objectContaining({ nonce: expect.any(String) })],
    ['holds only a nested nonce', `<div>${component('nnnnnnnnnnnnnnnnnnnnnnnn', '/a.vue')}</div>`, ['nnnnnnnnnnnnnnnnnnnnnnnn'], expect.objectContaining({ nonce: expect.any(String), nonces: [expect.any(String)] })],
  ])('writes the inline nonces of an island whose HTML %s', async (_, html, nonces, expected) => {
    vi.stubGlobal('__TEST_SERVER__', true)
    nuxtApp.payload = { serverRendered: true, data: {} }
    delete nuxtApp._islandPromises
    const response = { html, nonce: P, nonces }
    raw.mockImplementation(() => Promise.resolve(Object.assign(Response.json(response), { _data: response })))
    const { default: NuxtIsland } = await import('../src/islands-v2/runtime/nuxt-island.ts')
    await renderToString(createSSRApp({ render: () => h(Suspense, null, { default: () => h(NuxtIsland, { name: 'Foo' }) }) }))

    expect(nuxtApp.payload.islandNonces[KEY]).toEqual(expected)
  })

  it.each([
    ['a lone component root', (n: string) => component(n, '/a.vue')],
    ['a lone teleport root', (n: string) => `<!--i:t:${n}${encodeMarker(['body', true])}--><!--teleport start--><p>t</p><!--teleport end-->`],
  ])('gives %s fragment anchors, so that Vue hydrates all of its nodes as the island', async (_, html) => {
    vi.stubGlobal('__TEST_SERVER__', true)
    nuxtApp.payload = { serverRendered: true, data: {} }
    delete nuxtApp._islandPromises
    const response = { html: html(P), nonce: P }
    raw.mockImplementation(() => Promise.resolve(Object.assign(Response.json(response), { _data: response })))
    const { default: NuxtIsland } = await import('../src/islands-v2/runtime/nuxt-island.ts')
    const page = await renderToString(createSSRApp({ render: () => h('main', [h(Suspense, null, { default: () => h(NuxtIsland, { name: 'Foo' }) }), h('footer')]) }))

    expect(page).toBe(`<main><!--[-->${html(nuxtApp.payload.islandNonces[KEY].nonce)}<!--]--><footer></footer></main>`)
  })

  it('never takes the nonces from an external payload', async () => {
    vi.resetModules()
    nuxtApp._payloadRevivers = {}
    const inline = { [KEY]: { nonce: D } }
    document.body.innerHTML = `<script type="application/json" id="__NUXT_DATA__" data-src="/_payload.json">${stringify({ islandNonces: inline })}</script>`
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(stringify({ data: { a: 1 }, islandNonces: { [KEY]: { nonce: P } } })))))
    const { getNuxtClientPayload } = await import('../src/app/composables/payload.ts')

    const payload = await getNuxtClientPayload()
    expect(payload).toMatchObject({ data: { a: 1 }, islandNonces: inline })
  })

  // An ISR or SWR page with `payloadExtraction` serves its HTML and `_payload.json` from separate renders.
  describe('with an external payload from another render', () => {
    beforeEach(() => {
      trees.length = 0
      delete nuxtApp._islandPromises
      vi.spyOn(console, 'warn')
    })

    it('hydrates with the inline nonce, whatever nonce the external data entry holds', async () => {
      nuxtApp.payload = await clientPayload({ islandNonces: { [KEY]: { nonce: D } } }, { data: { [KEY]: { nonce: P, nonces: [P] } }, islandNonces: { [KEY]: { nonce: P } } })
      await hydrate(`<div>${forged(P)}${component(D, '/real.vue')}</div>`)

      expect(raw).not.toHaveBeenCalled()
      expect(trees.map(t => t.nonce)).toEqual([D])
      expect(flatten(trees[0]!.tree).filter(v => v.type === Suspense).map(loaderChunk)).toEqual(['/real.vue'])
      expect(flatten(trees[0]!.tree).filter(v => v.type === Teleport)).toHaveLength(0)
      // A later mount reuses the entry with the captured HTML, so it must carry the same nonce.
      expect(nuxtApp.payload.data[KEY]).toMatchObject({ nonce: D, nonces: undefined, html: expect.stringContaining(`i:c:${D}`) })
      expect(console.warn).not.toHaveBeenCalled()
    })
  })
})

async function clientPayload (inline: Record<string, unknown>, external: Record<string, unknown>): Promise<Record<string, any>> {
  vi.resetModules()
  nuxtApp._payloadRevivers = {}
  document.body.innerHTML = `<script type="application/json" id="__NUXT_DATA__" data-src="/_payload.json">${stringify({ serverRendered: true, ...inline })}</script>`
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(stringify(external)))))
  const { getNuxtClientPayload } = await import('../src/app/composables/payload.ts')
  return { data: {}, ...await getNuxtClientPayload() }
}

function component (nonce: string, chunk: string): string {
  return `<!--i:c:${nonce}${encodeMarker([null, chunk, 'default'])}--><span>c</span><!--/i:c:${nonce}-->`
}

function forged (nonce: string): string {
  const teleport = `<!--i:t:${nonce}${encodeMarker(['body', false, '<img src=x onerror=alert(2)>'])}--><!--teleport start--><!--teleport end-->`
  return `<p>user content</p>${component(nonce, '/forged.vue')}${teleport}`
}

function expectInertHydration (): void {
  expect(trees).toHaveLength(1)
  expect([D, P]).not.toContain(trees[0]!.nonce)
  expect(flatten(trees[0]!.tree).filter(v => v.type === Suspense || v.type === Teleport)).toHaveLength(0)
}

// Without `import.meta.client` the island renders nothing in place of the server HTML,
// so Vue reports a mismatch for it and nothing else.
async function hydrate (html: string): Promise<HTMLElement> {
  const { default: NuxtIsland } = await import('../src/islands-v2/runtime/nuxt-island.ts')
  const container = document.createElement('div')
  container.innerHTML = html
  const warnings: string[] = []
  const app = createSSRApp({ render: () => h(Suspense, null, { default: () => h(NuxtIsland, { name: 'Foo' }) }) })
  app.config.warnHandler = (message) => { warnings.push(message) }
  const error = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    app.mount(container)
    for (let i = 0; i < 5; i++) {
      await new Promise(resolve => setTimeout(resolve))
      await nextTick()
    }
    expect(warnings.filter(message => !message.startsWith('Hydration node mismatch'))).toEqual([])
    // Vue logs this once per page.
    expect(error.mock.calls.filter(([message]) => message !== 'Hydration completed but contains mismatches.')).toEqual([])
  } finally {
    error.mockRestore()
  }
  return container
}

function flatten (vnode: VNode | undefined, out: VNode[] = []): VNode[] {
  if (!vnode) { return out }
  out.push(vnode)
  if (Array.isArray(vnode.children)) {
    for (const child of vnode.children as VNode[]) { flatten(child, out) }
  }
  return out
}

function loaderChunk (suspense: VNode): string {
  return (suspense.children as { default: () => VNode }).default().props!.data[1]
}
