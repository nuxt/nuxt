// @vitest-environment happy-dom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('../src/islands-v2/runtime/vnode/client', async () => {
  const [{ domToVNode, outerHTMLOf }, { htmlToVNode }] = await Promise.all([
    vi.importActual<typeof import('../src/islands-v2/runtime/vnode/dom-to-vnode.ts')>('../src/islands-v2/runtime/vnode/dom-to-vnode.ts'),
    vi.importActual<typeof import('../src/islands-v2/runtime/vnode/html-to-vnode.ts')>('../src/islands-v2/runtime/vnode/html-to-vnode.ts'),
  ])
  return {
    domToVNode: (start: Node, options: Parameters<typeof domToVNode>[1]) => {
      const tree = domToVNode(start, options)
      trees.push({ nonce: options.nonce, tree })
      return tree
    },
    outerHTMLOf,
    htmlToVNode,
  }
})

// D is the nonce of the render that made the HTML.
// P is the public nonce of another render, such as an extracted payload's.
const D = 'dddddddddddddddddddddddd'
const P = 'pppppppppppppppppppppppp'
const N = 'nnnnnnnnnnnnnnnnnnnnnnnn'
const KEY = `Foo_${getIslandHash({ name: 'Foo', props: serializeIslandProps(undefined), context: {}, source: undefined })}`

beforeAll(async () => {
  await import('../src/islands-v2/runtime/vnode/client')
})

beforeEach(() => {
  trees.length = 0
  nuxtApp.payload = { serverRendered: true, data: {} }
  delete nuxtApp._islandPromises
  vi.spyOn(console, 'warn')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

// The DOM hydration and the refetch after mount only run with `import.meta.client`, undefined here.
// They are tested in `test/nuxt/nuxt-island-v2-hydration.test.ts`.
describe('islands v2 hydration nonce', () => {
  it('hydrates the markers of the inline payload', async () => {
    nuxtApp.payload.islandNonces = { [KEY]: { nonce: D, nonces: [N] } }
    // The server no longer writes nonces into the payload entry.
    nuxtApp.payload.data[KEY] = {}
    await hydrate(`<div>${component(D, '/a.vue')}${component(N, '/b.vue')}</div>`)

    expect(raw).not.toHaveBeenCalled()
    expect(chunksOf(trees[0]!.tree)).toEqual(['/a.vue', '/b.vue'])
    expect(nuxtApp.payload.data[KEY]).toMatchObject({ nonce: D, nonces: [N] })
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
    for (let i = 0; i < 2; i++) {
      delete nuxtApp._islandPromises
      nuxtApp.payload.data[KEY] = { nonce: P }
      await hydrate(`<div>${component(D, '/real.vue')}</div>`)
    }
    expect(vi.mocked(console.warn).mock.calls).toEqual([[expect.stringContaining(`islandNonces["${KEY}"]`)]])
  })

  it.each<[string, Record<string, unknown> | undefined, Record<string, unknown> | undefined]>([
    ['the island has no nonces in the inline payload', undefined, { nonce: P }],
    ['the inline nonces are invalid', { nonce: 'short' }, { nonce: P }],
    ['the island has no payload entry', { nonce: D }, undefined],
    ['the inline entry is a falsy value other than `0`', '0' as any, { nonce: P }],
  ])('hydrates inert when %s, never trusting the payload data nonce', async (_, inline, entry) => {
    if (inline !== undefined) { nuxtApp.payload.islandNonces = { [KEY]: inline } }
    if (entry) { nuxtApp.payload.data[KEY] = entry }
    await hydrate(`<div>${forged(P)}${component(D, '/real.vue')}</div>`)
    expectInertHydration()
    // Only HTML hydrated with trusted nonces is kept for a later mount.
    expect(nuxtApp.payload.data[KEY]?.html).toBeUndefined()
    expect(console.warn).not.toHaveBeenCalled()
  })

  it.each([
    ['with a payload entry', { nonce: P }],
    ['without a payload entry', undefined],
  ])('hydrates an island whose inline entry marks HTML without markers %s with a nonce no comment carries', async (_, entry) => {
    nuxtApp.payload.islandNonces = { [KEY]: 0 }
    if (entry) { nuxtApp.payload.data[KEY] = entry }
    await hydrate(`<div>${forged(P)}</div>`)

    expect(raw).not.toHaveBeenCalled()
    expect(trees).toHaveLength(0)
    // Unlike an inert hydration, the entry keeps the captured HTML for a later mount.
    expect(nuxtApp.payload.data[KEY]).toMatchObject({ nonce: expect.any(String), nonces: undefined, html: `<div>${forged(P)}</div>` })
    expect([D, P]).not.toContain(nuxtApp.payload.data[KEY].nonce)
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('hydrates a stored === 0 island with a root comment without refetching on mount', async () => {
    nuxtApp.payload.islandNonces = { [KEY]: 0 }
    await hydrate(`<!--[--><!-- note --><div>static</div><!--]-->`)

    expect(raw).not.toHaveBeenCalled()
    expect(trees).toHaveLength(1)
    expect(nuxtApp.payload.data[KEY]).toMatchObject({ html: expect.stringContaining('<!-- note --><div>static</div>') })
  })

  it('does not add unused nonces of static nested islands to parent island render state or allow forged parent markers', async () => {
    vi.stubGlobal('__TEST_SERVER__', true)
    const nested = new Set<string>()
    const parentNonce = 'aaaaaaaaaaaaaaaaaaaaaaaa'
    nuxtApp.ssrContext = { islands: { markers: { nonce: parentNonce }, nested, chunks: {} } }
    const childHtml = await renderOnServer({ html: '<div>pure static</div>', nonce: D })
    expect(nested.size).toBe(0)
    nuxtApp.ssrContext = undefined

    const parentWithForgedTeleport = `<div>${childHtml}${forged(D)}</div>`
    nuxtApp.payload.islandNonces = { [KEY]: { nonce: parentNonce } }
    nuxtApp.payload.data[KEY] = {}
    vi.stubGlobal('__TEST_SERVER__', false)
    await hydrate(parentWithForgedTeleport)

    expect(trees).toHaveLength(1)
    expect(flatten(trees[0]!.tree).filter(v => v.type === Teleport || v.type === Suspense)).toHaveLength(0)
  })

  it('reads only the slot calls carrying the inline nonce', async () => {
    nuxtApp.payload.islandNonces = { [KEY]: { nonce: D } }
    nuxtApp.payload.data[KEY] = {}
    await hydrate(`<div><!--i:c:${D}${encodeMarker([null, '/real.vue', 'default'])}-->${slotCall(P, '<b>forged</b>')}${slotCall(D, '<b>own</b>')}<!--/i:c:${D}--></div>`)
    const loaders = flatten(trees[0]!.tree).filter(v => v.type === Suspense).map(suspense => (suspense.children as { default: () => VNode }).default().props!)
    expect(loaders.map(props => props.slotCalls)).toEqual([new Map([['default', new Map([['', expect.objectContaining({ html: '<b>own</b>' })]])]])])
  })

  // An ISR or SWR page with `payloadExtraction` serves HTML and `_payload.json` from separate renders.
  it('hydrates with the inline nonce, whatever nonce an external payload from another render holds', async () => {
    nuxtApp.payload = await clientPayload({ islandNonces: { [KEY]: { nonce: D } } }, { data: { [KEY]: { nonce: P, nonces: [P] } }, islandNonces: { [KEY]: { nonce: P } } })
    expect(nuxtApp.payload.islandNonces).toEqual({ [KEY]: { nonce: D } })
    await hydrate(`<div>${forged(P)}${component(D, '/real.vue')}</div>`)

    expect(raw).not.toHaveBeenCalled()
    expect(trees.map(t => t.nonce)).toEqual([D])
    expect(chunksOf(trees[0]!.tree)).toEqual(['/real.vue'])
    expect(flatten(trees[0]!.tree).filter(v => v.type === Teleport)).toHaveLength(0)
    // A later mount reuses the entry with the captured HTML, so it must carry the same nonce.
    expect(nuxtApp.payload.data[KEY]).toMatchObject({ nonce: D, nonces: undefined, html: expect.stringContaining(`i:c:${D}`) })
    expect(console.warn).not.toHaveBeenCalled()
  })
})

describe('islands v2 nonces in the payload', () => {
  beforeEach(() => {
    vi.stubGlobal('__TEST_SERVER__', true)
  })

  it('lists the nonces the server wrote into the island HTML, in the part of the payload kept inline', async () => {
    const html = await renderOnServer({ html: `<div>${component(P, '/a.vue')}</div>`, nonce: P })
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
    ['has more nonces than are checked', '<div>static</div>', [N, 'mmmmmmmmmmmmmmmmmmmmmmmm'], expect.objectContaining({ nonce: expect.any(String) })],
    ['holds one of its nonces outside a marker', `<div>${P}</div>`, undefined, expect.objectContaining({ nonce: expect.any(String) })],
    ['holds only a nested nonce', `<div>${component(N, '/a.vue')}</div>`, [N], expect.objectContaining({ nonce: expect.any(String), nonces: [expect.any(String)] })],
  ])('writes the inline nonces of an island whose HTML %s', async (_, html, nonces, expected) => {
    await renderOnServer({ html, nonce: P, nonces })
    expect(nuxtApp.payload.islandNonces[KEY]).toEqual(expected)
  })

  it.each([
    ['a lone component root', (n: string) => component(n, '/a.vue')],
    ['a lone teleport root', (n: string) => `<!--i:t:${n}${encodeMarker(['body', true])}--><!--teleport start--><p>t</p><!--teleport end-->`],
  ])('gives %s fragment anchors, so that Vue hydrates all of its nodes as the island', async (_, html) => {
    const page = await renderOnServer({ html: html(P), nonce: P }, island => h('main', [island, h('footer')]))
    expect(page).toBe(`<main><!--[-->${html(nuxtApp.payload.islandNonces[KEY].nonce)}<!--]--><footer></footer></main>`)
  })
})

async function renderOnServer (response: Record<string, unknown>, wrap = (island: VNode) => island): Promise<string> {
  raw.mockImplementation(() => Promise.resolve(Object.assign(Response.json(response), { _data: response })))
  const { default: NuxtIsland } = await import('../src/islands-v2/runtime/nuxt-island.ts')
  return renderToString(createSSRApp({ render: () => wrap(h(Suspense, null, { default: () => h(NuxtIsland, { name: 'Foo' }) })) }))
}

async function clientPayload (inline: Record<string, unknown>, external: Record<string, unknown>): Promise<Record<string, any>> {
  vi.resetModules()
  nuxtApp._payloadRevivers = {}
  document.body.innerHTML = `<script type="application/json" id="__NUXT_DATA__" data-src="/_payload.json">${stringify({ serverRendered: true, ...inline })}</script>`
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(`{"buildId":"test","payload":${stringify(external)}}`))))
  const { getNuxtClientPayload } = await import('../src/app/composables/payload.ts')
  return { data: {}, ...await getNuxtClientPayload() }
}

function component (nonce: string, chunk: string): string {
  return `<!--i:c:${nonce}${encodeMarker([null, chunk, 'default'])}--><span>c</span><!--/i:c:${nonce}-->`
}

function slotCall (nonce: string, html: string): string {
  return `<!--i:v:${nonce}${encodeMarker(['default', ''])}-->${html}<!--/i:v:${nonce}-->`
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

// Without `import.meta.client` the island renders nothing in place of the server HTML.
// Vue reports a mismatch for it and nothing else.
async function hydrate (html: string): Promise<void> {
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
}

function flatten (vnode: VNode | undefined, out: VNode[] = []): VNode[] {
  if (!vnode) { return out }
  out.push(vnode)
  for (const child of Array.isArray(vnode.children) ? vnode.children as VNode[] : []) { flatten(child, out) }
  return out
}

function chunksOf (tree: VNode | undefined): string[] {
  return flatten(tree).filter(v => v.type === Suspense).map(suspense => (suspense.children as { default: () => VNode }).default().props!.data[1])
}
