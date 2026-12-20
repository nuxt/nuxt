import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { stringify } from 'devalue'
import { createHead } from 'unhead/server'
import { isIslandsV2 } from '../src/islands-v2/options.ts'

import type { IslandFetchOptions } from '../src/app/components/island-fetch.ts'
import { createImportFn, createRemoteImportFn } from '../src/islands-v2/runtime/utils/import-fn.ts'
import { isChunkPath, readBoundedText, readChunkPaths, readRemoteHead, readRemoteResponse } from '../src/islands-v2/runtime/utils/remote.ts'

const { config, nuxtApp, prerenderRoutes, push, raw, revivers, tasks } = vi.hoisted(() => ({
  config: { remoteComponentIslands: true },
  nuxtApp: { isHydrating: false, payload: { data: {} as Record<string, any> }, runWithContext: (fn: () => unknown) => fn() } as Record<string, any>,
  prerenderRoutes: vi.fn(),
  push: vi.fn(() => ({ patch: vi.fn(), dispose: vi.fn() })),
  raw: vi.fn(),
  revivers: {} as Record<string, (data: any) => any>,
  tasks: [] as { run: (signal: AbortSignal) => unknown }[],
}))

vi.mock('#build/nuxt.config.mjs', () => ({ componentIslands: true, get remoteComponentIslands () { return config.remoteComponentIslands } }))
vi.mock('#build/fetch', () => ({ $fetch: { raw } }))
vi.mock('../src/app/nuxt', () => ({
  defineNuxtPlugin: (plugin: unknown) => plugin,
  useNuxtApp: () => nuxtApp,
  useRuntimeConfig: () => ({ app: { baseURL: '/' } }),
}))
vi.mock('../src/app/composables/payload', () => ({
  definePayloadReviver: (name: string, fn: (data: any) => any) => { revivers[name] = fn },
  getNuxtClientPayload: () => ({}),
}))
vi.mock('../src/app/internal/prefetch-scheduler', () => ({
  usePrefetchScheduler: () => ({ schedule: (task: { run: (signal: AbortSignal) => unknown }) => { tasks.push(task) } }),
}))
vi.mock('../src/app/composables/ssr', () => ({ prerenderRoutes, useRequestFetch: () => ({ raw }) }))
vi.mock('../src/app/composables/head', () => ({ injectHead: () => ({ push }) }))
vi.mock('../src/app/composables/error', () => ({
  createError: (input: { status?: number, statusText?: string, statusCode?: number, statusMessage?: string }) => Object.assign(new Error(input.statusText ?? input.statusMessage), input),
}))

let fetchMock: ReturnType<typeof vi.fn>
const NONCE = 'abcdef0123456789abcdef01'
const KEY = 'Foo_abc'
const REMOTE = { name: 'Remote', source: 'https://remote.test' }
const TRUSTED = { dangerouslyLoadClientComponents: true }
const V2: Partial<IslandFetchOptions> = { shareServerFetch: true, readRemoteResponse }
const SHAPES: [string, Partial<IslandFetchOptions>][] = [['legacy', {}], ['islands v2', V2]]

beforeAll(async () => {
  vi.stubGlobal('window', {})
  const { default: plugin } = await import('../src/app/plugins/revive-payload.client.ts')
  await (plugin as any).setup(nuxtApp)
  vi.unstubAllGlobals()
})

beforeEach(() => {
  nuxtApp.payload.data = {}
  delete nuxtApp._islandPromises
  tasks.length = 0
  raw.mockImplementation(() => Promise.resolve(respond('<div>fresh</div>')))
  fetchMock = vi.fn(() => Promise.resolve(Response.json({ html: '<div>fresh</div>' })))
  vi.stubGlobal('fetch', fetchMock)
  // `useIslandFetch` runs outside a component here, so Vue warns about `onBeforeUnmount`.
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('remote island response helpers', () => {
  type ComponentIslands = Parameters<typeof isIslandsV2>[0]['experimental']['componentIslands']
  const islandsV2 = (componentIslands: ComponentIslands, compatibilityVersion: 4 | 5) => isIslandsV2({ experimental: { componentIslands }, future: { compatibilityVersion } })

  it.each([
    ['the string form', 'v2'],
    ['the object form', { version: 'v2', remoteIsland: true }],
  ] as [string, ComponentIslands][])('isIslandsV2 on %s with any compatibility version', (_, value) => {
    expect(islandsV2(value, 4)).toBe(true)
    expect(islandsV2(value, 5)).toBe(true)
  })

  it.each([true, 'auto', 'local', 'local+remote', { remoteIsland: true }, { selectiveClient: 'deep' }] as ComponentIslands[])('isIslandsV2 on %j by compatibility version', (value) => {
    expect(islandsV2(value, 4)).toBe(false)
    expect(islandsV2(value, 5)).toBe(true)
  })

  it.each([false, 'v1', { version: 'v1' }, { version: 'v1', remoteIsland: true }] as ComponentIslands[])('isIslandsV2 on %j with any compatibility version', (value) => {
    expect(islandsV2(value, 4)).toBe(false)
    expect(islandsV2(value, 5)).toBe(false)
  })

  it.each([
    ['a build chunk', '/_nuxt/abc.js', true],
    ['a dev file chunk', '/_nuxt/@fs/D:/repo/app/Counter.vue', true],
    ['a dev file chunk with spaces and brackets', '/_nuxt/@fs/Users/dev/My App/pages/[id]/(group)/Counter.vue', true],
    ['a dev file chunk with a dollar sign', '/_nuxt/components/Price$.vue', true],
    ['an absolute URL', 'https://evil.test/x.js', false],
    ['a protocol-relative URL', '//evil.test/x.js', false],
    ['a backslash', '/\\evil.test/x.js', false],
    ['a parent segment', '/_nuxt/../../x.js', false],
    ['an encoded dot', '/_nuxt/%2e%2e/x.js', false],
    ['a query', '/x.js?y', false],
    ['a data URL', 'data:text/javascript,alert(1)', false],
  ])('isChunkPath on %s', (_, path, expected) => {
    expect(isChunkPath(path)).toBe(expected)
  })

  it('keeps only the chunk paths that are safe to import', () => {
    expect(readChunkPaths({ '/a.vue': '/_nuxt/a.js', '/b.vue': '//evil.test/b.js', '/c.vue': 1 })).toEqual({ '/a.vue': '/_nuxt/a.js' })
    expect(readChunkPaths('/_nuxt/a.js')).toBeUndefined()
    expect(readChunkPaths(undefined)).toBeUndefined()
  })

  it.each([
    ['a chunk the remote response does not list', createRemoteImportFn('https://remote.test', { '/c.vue': '/_nuxt/c.js' }), '/other.vue'],
    ['an inherited key of the remote chunks', createRemoteImportFn('https://remote.test', { '/c.vue': '/_nuxt/c.js' }), '__proto__'],
    ['a chunk spelled differently from its key', createImportFn({ '/components/Foo.vue': () => Promise.resolve({ default: {} }) }), 'components/Foo.vue'],
    ['an inherited key', createImportFn({ '/components/Foo.vue': () => Promise.resolve({ default: {} }) }), 'constructor'],
  ])('refuses to import %s', async (_, importFn, chunk) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(importFn(chunk)).rejects.toMatchObject({ name: 'NUXT_E4027' })
  })

  it('keeps styles and links that load a stylesheet or preload a style, font or image', () => {
    expect(readRemoteHead({
      style: ['a { color: red }', { innerHTML: 'b { color: blue }', media: 'print', id: 'x' }, { textContent: 'c {}' }],
      link: [
        { rel: 'stylesheet', href: '/a.css', crossorigin: 'anonymous', key: 'host-key' },
        { rel: ' Preload ', href: '/font.woff2', as: 'font', type: 'font/woff2' },
        { rel: 'prefetch', href: '/img.png', as: 'IMAGE' },
      ],
    })).toEqual({
      style: [{ textContent: 'a { color: red }' }, { textContent: 'b { color: blue }', media: 'print' }, { textContent: 'c {}' }],
      link: [
        { rel: 'stylesheet', href: '/a.css', crossorigin: 'anonymous' },
        { rel: ' Preload ', href: '/font.woff2', as: 'font', type: 'font/woff2' },
        { rel: 'prefetch', href: '/img.png', as: 'IMAGE' },
      ],
    })
  })

  it('resolves relative remote link hrefs against source and drops unsafe href schemes', () => {
    expect(readRemoteHead({
      link: [
        { rel: 'stylesheet', href: '/_nuxt/a.css' },
        { rel: 'stylesheet', href: '/app/_nuxt/e.css' },
        { rel: 'stylesheet', href: 'assets/b.css' },
        { rel: 'stylesheet', href: 'https://cdn.example/c.css' },
        { rel: 'stylesheet', href: '//evil.test/d.css' },
        { rel: 'stylesheet', href: 'javascript:alert(1)' },
        { rel: 'stylesheet', href: 'data:text/css,body{}' },
      ],
    }, 'https://remote.test/app')).toEqual({
      link: [
        { rel: 'stylesheet', href: 'https://remote.test/app/_nuxt/a.css' },
        { rel: 'stylesheet', href: 'https://remote.test/app/_nuxt/e.css' },
        { rel: 'stylesheet', href: 'https://remote.test/app/assets/b.css' },
        { rel: 'stylesheet', href: 'https://cdn.example/c.css' },
      ],
    })
  })

  it('rejects prototype export names in createImportFn and invalid remote sources in createRemoteImportFn', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const importFn = createImportFn({ '/c.vue': () => Promise.resolve({ default: { name: 'C' } }) })
    await expect(importFn('/c.vue', '__proto__')).rejects.toMatchObject({ name: 'NUXT_E4027' })
    await expect(importFn('/c.vue', 'constructor')).rejects.toMatchObject({ name: 'NUXT_E4027' })
    const badSourceImport = createRemoteImportFn('//evil.test', { '/c.vue': '/_nuxt/c.js' })
    await expect(badSourceImport('/c.vue')).rejects.toMatchObject({ name: 'NUXT_E4027' })
  })

  it('drops head tags and attributes that can run script or rewrite the page, inherited keys and invalid input', () => {
    expect(readRemoteHead({
      title: 'hostile',
      titleTemplate: '%s',
      script: [{ innerHTML: 'alert(1)' }, { src: 'https://evil.test/x.js' }],
      noscript: [{ innerHTML: '<img src=x>' }],
      meta: [{ 'http-equiv': 'refresh', 'content': '0;url=https://evil.test' }],
      base: { href: 'https://evil.test/' },
      htmlAttrs: { onload: 'alert(1)' },
      bodyAttrs: { class: 'x' },
      style: [{ onload: 'alert(1)' }, { textContent: { css: 1 } }, 1, null],
      link: [
        { rel: 'stylesheet', href: '/a.css', onload: 'alert(1)', onerror: 'alert(1)', innerHTML: 'x', referrerpolicy: 'unsafe-url' },
        { rel: 'modulepreload', href: '/x.js' },
        { rel: 'preload', href: '/x.js', as: 'script' },
        { rel: 'preload', href: '/x.js' },
        { rel: 'icon', href: '/favicon.ico' },
        { rel: 'canonical', href: 'https://evil.test' },
        { rel: 'stylesheet' },
        { rel: 'stylesheet alternate', href: '/a.css' },
        'stylesheet',
      ],
    })).toEqual({ link: [{ rel: 'stylesheet', href: '/a.css' }] })
    expect(readRemoteHead({ link: [Object.create({ rel: 'stylesheet', href: '/inherited.css' })] })).toEqual({})
    expect(readRemoteHead(JSON.parse('{"__proto__":{"link":[]},"link":{"rel":"stylesheet","href":"/a.css"}}'))).toEqual({})
    expect(readRemoteHead(undefined)).toEqual({})
    expect(readRemoteHead('x')).toEqual({})
  })

  it('reads a body up to the limit, and stops reading once it grows past it', async () => {
    const streamOf = (...chunks: string[]) => new ReadableStream({
      start (controller) {
        for (const chunk of chunks) { controller.enqueue(new TextEncoder().encode(chunk)) }
        controller.close()
      },
    })
    // `é` is two bytes, so the body is 10 bytes long.
    expect(await readBoundedText(streamOf('{"a":', '"é"}'), 10)).toBe('{"a":"é"}')
    expect(await readBoundedText(streamOf('{"a":', '"é"}'), 9)).toBeUndefined()
    expect(await readBoundedText(null, 1)).toBe('')

    let pulled = 0
    const endless = new ReadableStream<Uint8Array>({ pull (controller) { pulled++; controller.enqueue(new Uint8Array(4)) } })
    expect(await readBoundedText(endless, 10)).toBeUndefined()
    expect(pulled).toBeLessThan(6)
  })
})

describe('guarded remote island fetch', () => {
  beforeEach(() => {
    vi.stubGlobal('__TEST_SERVER__', true)
    vi.stubGlobal('__TEST_PRERENDER__', true)
  })

  it('fetches without following redirects or retrying, bounded in time, as a stream', async () => {
    await fetchWith(Response.json({ html: 'x' }))
    expect(raw).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/remote\.test\/__nuxt_island\/Remote_/), expect.objectContaining({ redirect: 'manual', signal: expect.any(AbortSignal), retry: 0, responseType: 'stream' }))
  })

  it.each<[string, () => Response, string]>([
    ['a redirect', () => new Response(null, { status: 302, headers: { location: '/internal' } }), 'redirects'],
    ['a redirect a browser makes opaque', () => Object.defineProperty(new Response(null, { status: 200 }), 'type', { value: 'opaqueredirect' }), 'redirects'],
    ...[
      ['', 'is not JSON'],
      ['<html>', 'is not JSON'],
      ['null', 'is not a JSON object'],
      ['[]', 'is not a JSON object'],
      ['"x"', 'is not a JSON object'],
      ['{}', 'not an island response'],
      ['{"html":1}', 'not an island response'],
    ].map(([body, message]) => [`the body ${JSON.stringify(body)}`, () => new Response(body), message] as [string, () => Response, string]),
  ])('refuses %s', async (_, response, message) => {
    expect(await fetchWith(response())).toMatchObject({ status: 502, message: expect.stringContaining(message) })
  })

  it('refuses a response whose content-length is over the cap, without reading it', async () => {
    const body = new ReadableStream()
    const getReader = vi.spyOn(body, 'getReader')
    const cancel = vi.spyOn(body, 'cancel')
    expect(await fetchWith(new Response(body, { headers: { 'content-length': String(6 * 1024 * 1024) } }))).toMatchObject({ status: 502, message: expect.stringContaining('larger than') })
    expect(getReader).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalled()
  })

  it('keeps only the island keys with valid values, and valid nonces but not too many of them', async () => {
    // Too deep for `JSON.stringify` or devalue, but not for `JSON.parse`.
    const deep = '['.repeat(10_000) + ']'.repeat(10_000)
    const { apply } = await fetchWith(new Response(`{
      "html": "<div>x</div>",
      "nonce": ${deep},
      "nonces": ["${NONCE}"],
      "chunks": { "/a.vue": "/_nuxt/a.js", "/b.vue": ${deep}, "__proto__": "/_nuxt/b.js" },
      "head": { "script": [{ "innerHTML": "alert(1)" }], "style": ["a {}"] },
      "__nuxt_island": { "key": "evil" },
      "extra": ${deep}
    }`))
    expect(apply.mock.calls[0]![0]).toEqual({ html: '<div>x</div>', chunks: { '/a.vue': '/_nuxt/a.js' }, head: { style: [{ textContent: 'a {}' }] } })
    // The payload must stay serializable, or the whole page fails to render.
    expect(() => stringify(nuxtApp.payload.data)).not.toThrow()

    nuxtApp.payload.data = {}
    expect((await fetchWith(Response.json({ html: 'x', nonce: NONCE, nonces: [NONCE] }))).apply.mock.calls[0]![0]).toMatchObject({ nonce: NONCE, nonces: [NONCE] })
    nuxtApp.payload.data = {}
    expect((await fetchWith(Response.json({ html: 'x', nonce: NONCE, nonces: Array.from({ length: 300 }, () => NONCE) }))).apply.mock.calls[0]![0]).not.toHaveProperty('nonces')
  })

  it.each([
    ['nested too deeply', '{"script":[' + '{"a":'.repeat(100) + '1' + '}'.repeat(100) + ']}'],
    ['with a `__proto__` key in a tag', '{"script":[{"__proto__":{}}]}'],
    ['with an object in a body attribute array', '{"bodyAttrs":{"style":[{}]}}'],
    ['with an attribute object that cannot become a string', '{"htmlAttrs":{"data-x":{"toString":1}}}'],
    ['with a style value that cannot become a string', '{"link":[{"rel":"stylesheet","href":"/a.css","style":{"color":{"valueOf":1,"toString":1}}}]}'],
    ['that is an array', '[]'],
  ])('refuses a trusted head %s', async (_, head) => {
    expect(await fetchWith(new Response(`{"html":"x","head":${head}}`), TRUSTED)).toMatchObject({ status: 502, message: expect.stringContaining('cannot be rendered') })
  })

  it('passes a trusted head that both the payload serializer and unhead accept', async () => {
    const head = {
      title: 'x',
      htmlAttrs: { class: ['a', 'b'], style: { color: 'red' } },
      bodyAttrs: { class: { a: true } },
      meta: [{ name: 'a', content: 'b' }],
      script: [{ type: 'application/ld+json', textContent: { '@type': 'Thing', 'items': [{ a: 1 }] } }],
    }
    const { apply } = await fetchWith(Response.json({ html: 'x', head }), TRUSTED)
    expect(apply.mock.calls[0]![0].head).toEqual(head)
    expect(() => stringify(nuxtApp.payload.data)).not.toThrow()
    const unhead = createHead({ disableDefaults: true })
    unhead.push(head as Parameters<typeof unhead.push>[0])
    expect(() => unhead.render()).not.toThrow()
  })

  it('pushes a filtered head with a low priority, and a trusted head whole', async () => {
    await fetchWith(Response.json({ html: 'x', head: { style: ['a {}'] } }))
    expect(push).toHaveBeenLastCalledWith({ style: [{ textContent: 'a {}' }] }, { tagPriority: 'low' })
    const head = { script: [{ innerHTML: 'trusted()' }] }
    await fetchWith(Response.json({ html: 'x', head }), TRUSTED)
    expect(push).toHaveBeenLastCalledWith(head, undefined)
  })

  it('never shares a trusted response with an untrusted instance of the same island', async () => {
    const head = { script: [{ innerHTML: 'trusted()' }] }
    const trusted = await fetchWith(Response.json({ html: 'x', head }), TRUSTED, { shareServerFetch: true })
    const untrusted = await fetchWith(Response.json({ html: 'x', head }), {}, { shareServerFetch: true })
    // The remote is asked for the same island either way.
    expect(raw.mock.calls.map(([url]) => url)).toEqual([raw.mock.calls[0]![0], raw.mock.calls[0]![0]])
    expect(trusted.apply.mock.calls[0]![0].head).toEqual(head)
    expect(untrusted.apply.mock.calls[0]![0].head).toEqual({})
    expect(Object.keys(nuxtApp.payload.data).sort()).toEqual([expect.stringMatching(/^Remote_[^_]+$/), expect.stringMatching(/^Remote_[^_]+_trusted$/)])

    nuxtApp.payload.data = {}
    await fetchWith(Response.json({ html: 'x' }), { source: undefined, ...TRUSTED })
    expect(Object.keys(nuxtApp.payload.data)).toEqual([expect.stringMatching(/^Remote_[^_]+$/)])
  })

  it('reads prerender hints and registers the URL of local islands only', async () => {
    const response = Response.json({ html: 'x' }, { headers: { 'x-nuxt-prerender': '/secret' } })
    const get = vi.spyOn(response.headers, 'get')
    await fetchWith(response)
    expect(get).not.toHaveBeenCalledWith('x-nuxt-prerender')
    expect(prerenderRoutes).not.toHaveBeenCalled()

    vi.clearAllMocks()
    await fetchWith(Response.json({ html: 'x' }, { headers: { 'x-nuxt-prerender': '/a' } }), { source: undefined })
    expect(raw).toHaveBeenCalledWith(expect.any(String), expect.not.objectContaining({ redirect: 'manual' }))
    expect(prerenderRoutes).toHaveBeenCalledWith(expect.stringMatching(/^\/__nuxt_island\/Remote_/))
    expect(prerenderRoutes).toHaveBeenCalledWith(['/a'])
  })

  it.each(['../admin', 'a/b', 'a?x=1', 'a%2F', ''])('refuses the island name %j before any request, for remote, local and legacy islands', async (name) => {
    for (const [props, options] of [[{}, {}], [{ source: undefined }, {}], [{ source: undefined }, { readRemoteResponse: undefined }]] as const) {
      raw.mockClear()
      const error = await fetchWith(Response.json({ html: 'x' }), { ...props, name }, options)
      expect(error).toMatchObject({ status: 400, message: 'Invalid island component name' })
      expect(raw).not.toHaveBeenCalled()
      expect(prerenderRoutes).not.toHaveBeenCalled()
      expect(error.apply).not.toHaveBeenCalled()
    }
  })

  it('builds the request from the name it validated when the name changes after validation', async () => {
    const island = await createIsland({ readRemoteResponse }, { ...REMOTE })
    // The payload is read between the name check and the request. The name changes in between.
    nuxtApp.payload.data = new Proxy({}, { get: () => { island.props.name = '../admin' } })
    raw.mockResolvedValue(Response.json({ html: 'x' }))
    await island.fetchComponent()
    expect(island.props.name).toBe('../admin')
    expect(raw).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/remote\.test\/__nuxt_island\/Remote_/), expect.anything())
  })

  it.each(['page_users-id', 'Foo.Bar'])('fetches the island name %j', async (name) => {
    expect(await fetchWith(Response.json({ html: 'x' }), { name })).not.toHaveProperty('status')
    expect(raw).toHaveBeenCalledWith(expect.stringContaining(`/__nuxt_island/${name}_`), expect.anything())
  })
})

describe('payload entry of an island', () => {
  it.each([
    ['that never settles', () => new Promise(() => {})],
    ['that resolved with HTML', () => Promise.resolve({ html: '<div>prefetched</div>' })],
  ])('fetches over a prefetch promise that is not in flight, %s', async (_, prefetch) => {
    const island = await createIsland(V2)
    nuxtApp.payload.data[island.islandKey.value] = prefetch()
    expect(await Promise.race([island.fetchComponent().then(() => true), new Promise(resolve => setTimeout(resolve, 200, false))])).toBe(true)
    expectFresh(island)
  })

  it('fetches instead of failing on a prefetch that rejected', async () => {
    const island = await createIsland(V2)
    const rejected = Promise.reject(Object.assign(new Error('Bad Request'), { status: 400 }))
    rejected.catch(() => {})
    nuxtApp.payload.data[island.islandKey.value] = rejected
    await island.fetchComponent()
    expectFresh(island)
  })

  it('reuses an entry the prefetch already replaced with its response, but not one without HTML', async () => {
    const island = await createIsland(V2)
    nuxtApp.payload.data[island.islandKey.value] = { html: '<div>prefetched</div>' }
    await island.fetchComponent()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(island.apply).toHaveBeenCalledWith({ html: '<div>prefetched</div>' })

    nuxtApp.payload.data = {}
    delete nuxtApp._islandPromises
    const revived = await createIsland(V2)
    nuxtApp.payload.data[revived.islandKey.value] = { html: '' }
    await revived.fetchComponent()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each(SHAPES)('marks the entry of a remote island so the payload reviver does not ask this app for it, %s options', async (_, options) => {
    const remote = await createIsland(options, { source: 'https://remote.test' })
    await remote.fetchComponent()
    const local = await createIsland(options)
    await local.fetchComponent()
    expect(nuxtApp.payload.data[remote.islandKey.value].__nuxt_island).toMatchObject({ remote: true })
    expect(nuxtApp.payload.data[local.islandKey.value].__nuxt_island).not.toHaveProperty('remote')
  })

  it.each(SHAPES)('leaves the entry unmarked when remote islands are disabled, %s options', async (_, options) => {
    config.remoteComponentIslands = false
    try {
      const island = await createIsland(options, { source: 'https://remote.test' })
      await island.fetchComponent()
      expect(fetchMock).toHaveBeenLastCalledWith(expect.stringMatching(/^\/__nuxt_island\/Foo_/), expect.anything())
      expect(nuxtApp.payload.data[island.islandKey.value].__nuxt_island).not.toHaveProperty('remote')
    } finally {
      config.remoteComponentIslands = true
    }
  })
})

describe('island payload reviver prefetch', () => {
  const prefetched = () => Promise.resolve(Response.json({ html: '<div>prefetched</div>' }))

  it('fetches once when the island mounts while the prefetch is queued', async () => {
    const fetch = stubFetch(prefetched)
    const island = await createIsland(V2)
    const promise = revive(island.islandKey.value)
    await island.fetchComponent()
    tasks[0]!.run(new AbortController().signal)
    await promise
    expect(fetch).toHaveBeenCalledTimes(1)
    expectFresh(island, 1, '<div>prefetched</div>')
  })

  it('reuses the prefetch when the island mounts while it is in flight', async () => {
    const fetch = stubFetch(prefetched)
    const island = await createIsland(V2)
    revive(island.islandKey.value)
    tasks[0]!.run(new AbortController().signal)
    await island.fetchComponent()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(island.apply).toHaveBeenCalledWith({ html: '<div>prefetched</div>' })
    expect(nuxtApp.payload.data[island.islandKey.value]).toEqual({ html: '<div>prefetched</div>' })
  })

  it.each([
    ['rejects', () => Promise.resolve(new Response(null, { status: 500 })), () => {}],
    ['is aborted', (_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason))
    }), (controller: AbortController) => controller.abort()],
  ])('fetches for itself when the prefetch in flight %s', async (_, impl, settle) => {
    const fetch = stubFetch(impl)
    fetch.mockImplementationOnce(impl)
    fetch.mockImplementation(() => Promise.resolve(Response.json({ html: '<div>fresh</div>' })))
    const island = await createIsland(V2)
    revive(island.islandKey.value)
    const controller = new AbortController()
    tasks[0]!.run(controller.signal)
    const fetching = island.fetchComponent()
    settle(controller)
    await fetching
    expect(fetch).toHaveBeenCalledTimes(2)
    expectFresh(island, 2)
  })

  it('still fetches on a forced refresh while the prefetch is in flight', async () => {
    const fetch = stubFetch(prefetched)
    const island = await createIsland(V2)
    const promise = revive(island.islandKey.value)
    tasks[0]!.run(new AbortController().signal)
    await island.fetchComponent(true)
    await promise
    expect(fetch).toHaveBeenCalledTimes(2)
    expectFresh(island, 2, '<div>prefetched</div>')
  })

  it('stores the prefetched response in place of its pending promise', async () => {
    const fetch = stubFetch(() => Promise.resolve(Response.json({ html: '<div>x</div>' })))
    expect(revivers.Island!({ key: KEY, params: { a: '1' }, result: { head: {} } })).toEqual({ html: '', head: {} })
    const promise = nuxtApp.payload.data[KEY]
    expect(promise).toBeInstanceOf(Promise)
    tasks[0]!.run(new AbortController().signal)
    await expect(promise).resolves.toEqual({ html: '<div>x</div>' })
    expect(fetch).toHaveBeenCalledWith(`/__nuxt_island/${KEY}.json?a=1`, expect.anything())
    expect(nuxtApp.payload.data[KEY]).toEqual({ html: '<div>x</div>' })
  })

  it.each([
    ['took the key over', undefined],
    ['stored its response', { html: '<div>new</div>' }],
  ])('does not fetch when the island %s before the prefetch ran', async (_, own) => {
    const fetch = stubFetch(() => Promise.resolve(Response.json({ html: '<div>old</div>' })))
    revivers.Island!({ key: KEY, result: {} })
    const promise = nuxtApp.payload.data[KEY]
    if (own) {
      nuxtApp.payload.data[KEY] = own
    } else {
      delete nuxtApp.payload.data[KEY]
    }
    tasks[0]!.run(new AbortController().signal)
    await expect(promise).resolves.toBe(own)
    expect(fetch).not.toHaveBeenCalled()
    expect(nuxtApp.payload.data[KEY]).toBe(own)
    expect(KEY in nuxtApp.payload.data).toBe(own !== undefined)
  })

  it('drops its promise when the prefetch fails, but not a response the island stored', async () => {
    stubFetch(() => Promise.resolve(new Response(null, { status: 500 })))
    revivers.Island!({ key: KEY, result: {} })
    tasks[0]!.run(new AbortController().signal)
    await expect(nuxtApp.payload.data[KEY]).rejects.toMatchObject({ statusCode: 500 })
    expect(nuxtApp.payload.data).not.toHaveProperty(KEY)

    revivers.Island!({ key: KEY, result: {} })
    const promise = nuxtApp.payload.data[KEY]
    tasks[1]!.run(new AbortController().signal)
    const own = { html: '<div>new</div>' }
    nuxtApp.payload.data[KEY] = own
    await expect(promise).rejects.toMatchObject({ statusCode: 500 })
    expect(nuxtApp.payload.data[KEY]).toBe(own)
  })

  it('never prefetches a remote island', () => {
    const fetch = stubFetch(() => Promise.resolve(Response.json({ html: 'x' })))
    expect(revivers.Island!({ key: KEY, remote: true, result: {} })).toEqual({ html: '' })
    expect(tasks).toHaveLength(0)
    expect(fetch).not.toHaveBeenCalled()
    expect(nuxtApp.payload.data).not.toHaveProperty(KEY)
  })
  it('aborts a stalled body stream when its signal aborts', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      start (controller) {
        controller.enqueue(new TextEncoder().encode('{"html":"partial'))
      },
      cancel () {
        cancelled = true
      },
    })
    const controller = new AbortController()
    const promise = readBoundedText(stream, 1024, controller.signal)
    controller.abort(new Error('timed out'))
    await expect(promise).rejects.toThrow('timed out')
    expect(cancelled).toBe(true)
  })

  it('fetches updated props while a previous fetch is still in flight and ignores stale responses', async () => {
    const { reactive } = await import('vue')
    const first = deferred<Response>()
    const second = deferred<Response>()
    fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const props = reactive({ name: 'Foo', props: { count: 1 } })
    const { useIslandFetch } = await import('../src/app/components/island-fetch.ts')
    const apply = vi.fn()
    const island = useIslandFetch({
      props,
      emit: vi.fn(),
      toPayload: ({ html, ...data }) => ({ revive: data, data: { ...data, html } }),
      apply,
    })

    const req1 = island.fetchComponent()
    props.props = { count: 2 }
    const req2 = island.fetchComponent()

    expect(fetchMock).toHaveBeenCalledTimes(2)

    second.resolve(respond('<div>second</div>'))
    await req2
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ html: '<div>second</div>' }))

    first.resolve(respond('<div>first</div>'))
    await req1
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['is granted client components', { dangerouslyLoadClientComponents: true }],
    ['loses its remote source', { source: undefined }],
  ])('drops a remote response when the island %s while it is fetched', async (_, change) => {
    const { reactive } = await import('vue')
    const head = { script: [{ innerHTML: 'trusted()' }] }
    const pending = deferred<Response>()
    fetchMock.mockReturnValueOnce(pending.promise)
    const props = reactive<IslandFetchOptions['props']>({ ...REMOTE })
    const { useIslandFetch } = await import('../src/app/components/island-fetch.ts')
    const apply = vi.fn()
    const island = useIslandFetch({
      props,
      emit: vi.fn(),
      toPayload: ({ html, ...data }) => ({ revive: data, data: { ...data, html } }),
      apply,
      readRemoteResponse,
    })
    const key = island.islandKey.value

    const fetched = island.fetchComponent()
    Object.assign(props, change)
    pending.resolve(Response.json({ html: '<div>remote</div>', head }))
    await fetched

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(apply).not.toHaveBeenCalled()
    expect(push).not.toHaveBeenCalled()
    expect(nuxtApp.payload.data[key]).toBeUndefined()
  })

  it.each([
    ['the grant it was applied under is withdrawn', { dangerouslyLoadClientComponents: false }],
    ['the island moves to another trusted source', { source: 'https://other.test' }],
  ])('removes a whole remote head once %s', async (_, change) => {
    const { reactive } = await import('vue')
    fetchMock.mockReturnValueOnce(Promise.resolve(Response.json({ html: '<div>remote</div>', head: { script: [{ innerHTML: 'trusted()' }] } })))
    const props = reactive<IslandFetchOptions['props']>({ ...REMOTE, ...TRUSTED })
    const { useIslandFetch } = await import('../src/app/components/island-fetch.ts')
    const island = useIslandFetch({
      props,
      emit: vi.fn(),
      toPayload: ({ html, ...data }) => ({ revive: data, data: { ...data, html } }),
      apply: vi.fn(),
      readRemoteResponse,
    })
    await island.fetchComponent()
    const entry = push.mock.results.at(-1)!.value as { dispose: ReturnType<typeof vi.fn> }
    expect(entry.dispose).not.toHaveBeenCalled()

    Object.assign(props, change)
    fetchMock.mockReturnValueOnce(Promise.resolve(new Response('nope', { status: 500 })))
    await island.fetchComponent()
    expect(entry.dispose).toHaveBeenCalledTimes(1)
  })

  it('pushes a remote head with a low priority when a local island switches to a remote source', async () => {
    const { reactive } = await import('vue')
    const response = () => Promise.resolve(Response.json({ html: '<div>x</div>', head: { style: [{ textContent: 'a {}' }] } }))
    fetchMock.mockImplementationOnce(response).mockImplementationOnce(response)
    const props = reactive<IslandFetchOptions['props']>({ name: 'Remote' })
    const { useIslandFetch } = await import('../src/app/components/island-fetch.ts')
    const island = useIslandFetch({
      props,
      emit: vi.fn(),
      toPayload: ({ html, ...data }) => ({ revive: data, data: { ...data, html } }),
      apply: vi.fn(),
      readRemoteResponse,
    })
    await island.fetchComponent()
    expect(push).toHaveBeenLastCalledWith({ style: [{ textContent: 'a {}' }] }, undefined)
    const local = push.mock.results.at(-1)!.value as { dispose: ReturnType<typeof vi.fn> }

    props.source = REMOTE.source
    await island.fetchComponent()
    expect(local.dispose).toHaveBeenCalledTimes(1)
    expect(push).toHaveBeenLastCalledWith({ style: [{ textContent: 'a {}' }] }, { tagPriority: 'low' })
  })

  it('reads a remote response under the grant the request started with', async () => {
    const { reactive } = await import('vue')
    const head = { script: [{ innerHTML: 'trusted()' }] }
    const pending = deferred<Response>()
    fetchMock.mockReturnValueOnce(pending.promise)
    const props = reactive<IslandFetchOptions['props']>({ ...REMOTE })
    const { useIslandFetch } = await import('../src/app/components/island-fetch.ts')
    const apply = vi.fn()
    const island = useIslandFetch({
      props,
      emit: vi.fn(),
      toPayload: ({ html, ...data }) => ({ revive: data, data: { ...data, html } }),
      apply,
      readRemoteResponse: (...args: Parameters<typeof readRemoteResponse>) => {
        props.dangerouslyLoadClientComponents = false
        return readRemoteResponse(...args)
      },
    })
    const key = island.islandKey.value

    const fetched = island.fetchComponent()
    props.dangerouslyLoadClientComponents = true
    pending.resolve(Response.json({ html: '<div>remote</div>', head }))
    await fetched

    expect(island.islandKey.value).toBe(key)
    expect(nuxtApp.payload.data[key]?.head ?? {}).not.toHaveProperty('script')
    expect(apply.mock.calls[0]?.[0]?.head ?? {}).not.toHaveProperty('script')
  })

  it('starts a new client fetch when force is true while a previous fetch is in flight', async () => {
    const first = deferred<Response>()
    const second = deferred<Response>()
    fetchMock.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const island = await createIsland({})
    const req1 = island.fetchComponent()
    const req2 = island.fetchComponent(true)

    expect(fetchMock).toHaveBeenCalledTimes(2)

    second.resolve(respond('<div>forced</div>'))
    await req2
    first.resolve(respond('<div>stale</div>'))
    await req1

    expect(island.apply).toHaveBeenCalledTimes(1)
    expect(island.apply).toHaveBeenLastCalledWith(expect.objectContaining({ html: '<div>forced</div>' }))
    expect(nuxtApp.payload.data[island.islandKey.value]).toMatchObject({ html: '<div>forced</div>' })
  })
})

async function createIsland (options: Partial<IslandFetchOptions>, props: Record<string, unknown> = {}) {
  const { useIslandFetch } = await import('../src/app/components/island-fetch.ts')
  const apply = vi.fn()
  let error: any
  const islandProps = { name: 'Foo', ...props }
  const island = useIslandFetch({
    props: islandProps,
    emit: (_, e) => { error = e },
    toPayload: ({ html, ...data }) => ({ revive: data, data: { ...data, html } }),
    apply,
    ...options,
  } satisfies IslandFetchOptions)
  return { ...island, props: islandProps, apply, error: () => error }
}

// Fetches a guarded remote island whose response is `response`.
// The body is read as ofetch would with `responseType: 'stream'`.
async function fetchWith (response: Response, props: Record<string, unknown> = {}, options: Partial<IslandFetchOptions> = {}) {
  raw.mockImplementation(async (_url: string, fetchOptions: { responseType?: string }) => {
    (response as any)._data = fetchOptions.responseType === 'stream' ? response.body : await response.json()
    return response
  })
  const island = await createIsland({ readRemoteResponse, ...options }, { ...REMOTE, ...props })
  await island.fetchComponent()
  return Object.assign(island.error() ?? {}, { apply: island.apply })
}

function expectFresh (island: Awaited<ReturnType<typeof createIsland>>, times = 1, html = '<div>fresh</div>'): void {
  expect(island.error()).toBeUndefined()
  expect(fetchMock).toHaveBeenCalledTimes(times)
  expect(island.apply).toHaveBeenCalledWith(expect.objectContaining({ html }))
  expect(nuxtApp.payload.data[island.islandKey.value]).toMatchObject({ html })
}

function revive (key: string): Promise<unknown> {
  revivers.Island!({ key, result: {} })
  return nuxtApp.payload.data[key].catch(() => {})
}

function stubFetch (impl: (url: string, init?: RequestInit) => Promise<Response>) {
  fetchMock = vi.fn(impl)
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function respond (html: string) {
  return Object.assign(Response.json({ html }), { _data: { html } })
}

function deferred<T> () {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}
