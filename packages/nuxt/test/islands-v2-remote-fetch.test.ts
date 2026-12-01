import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { stringify } from 'devalue'
import { createHead } from 'unhead/server'

import type { IslandFetchOptions } from '../src/app/components/island-fetch.ts'

const { nuxtApp, prerenderRoutes, raw, push } = vi.hoisted(() => ({
  nuxtApp: { payload: { data: {} as Record<string, any> }, runWithContext: (fn: () => unknown) => fn() } as Record<string, any>,
  prerenderRoutes: vi.fn(),
  raw: vi.fn(),
  push: vi.fn(() => ({ patch: vi.fn(), dispose: vi.fn() })),
}))

vi.mock('#build/nuxt.config.mjs', () => ({ remoteComponentIslands: true }))
vi.mock('#build/fetch', () => ({ $fetch: { raw } }))
vi.mock('../src/app/nuxt', () => ({ useNuxtApp: () => nuxtApp }))
vi.mock('../src/app/composables/ssr', () => ({ prerenderRoutes, useRequestFetch: () => ({ raw }) }))
vi.mock('../src/app/composables/head', () => ({ injectHead: () => ({ push }) }))
vi.mock('../src/app/composables/error', () => ({
  createError: (input: { status: number, statusText: string }) => Object.assign(new Error(input.statusText), input),
}))

const NONCE = 'abcdef0123456789abcdef01'
const TRUSTED = { dangerouslyLoadClientComponents: true }

describe('guarded remote island fetch', () => {
  beforeEach(() => {
    vi.stubGlobal('__TEST_SERVER__', true)
    vi.stubGlobal('__TEST_PRERENDER__', true)
    nuxtApp.payload.data = {}
    delete nuxtApp._islandPromises
    // `useIslandFetch` runs outside a component here, so Vue warns about `onBeforeUnmount`.
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('fetches without following redirects or retrying, bounded in time, as a stream', async () => {
    await fetchWith(Response.json({ html: 'x' }))
    expect(raw).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/remote\.test\/__nuxt_island\/Remote_/), expect.objectContaining({ redirect: 'manual', timeout: 10_000, retry: 0, responseType: 'stream' }))
  })

  it('refuses a redirect, on the server and in a browser', async () => {
    expect(await fetchWith(new Response(null, { status: 302, headers: { location: '/internal' } }))).toMatchObject({ status: 502, message: expect.stringContaining('redirects') })
    const opaque = Object.defineProperty(new Response(null, { status: 200 }), 'type', { value: 'opaqueredirect' })
    expect(await fetchWith(opaque)).toMatchObject({ status: 502, message: expect.stringContaining('redirects') })
  })

  it('refuses a response whose content-length is over the cap, without reading it', async () => {
    const body = new ReadableStream()
    const getReader = vi.spyOn(body, 'getReader')
    const cancel = vi.spyOn(body, 'cancel')
    const error = await fetchWith(new Response(body, { headers: { 'content-length': String(6 * 1024 * 1024) } }))
    expect(error).toMatchObject({ status: 502, message: expect.stringContaining('larger than') })
    expect(getReader).not.toHaveBeenCalled()
    expect(cancel).toHaveBeenCalled()
  })

  it.each(['', '<html>', '{"html":'])('refuses the non-JSON body %j', async (body) => {
    expect(await fetchWith(new Response(body))).toMatchObject({ status: 502, message: expect.stringContaining('is not JSON') })
  })

  it.each(['null', '"x"', '[]', '{"html":1}'])('refuses the non-island body %s', async (body) => {
    expect(await fetchWith(new Response(body))).toMatchObject({ status: 502, message: expect.stringContaining('not an island response') })
  })

  it('keeps only the island keys with valid values', async () => {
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
    const result = apply.mock.calls[0]![0]
    expect(result).toEqual({ html: '<div>x</div>', chunks: { '/a.vue': '/_nuxt/a.js' }, head: { style: [{ textContent: 'a {}' }] } })
    // The payload must stay serializable, or the whole page fails to render.
    expect(() => stringify(nuxtApp.payload.data)).not.toThrow()
  })

  it('keeps valid nonces, but not too many of them', async () => {
    const { apply } = await fetchWith(Response.json({ html: 'x', nonce: NONCE, nonces: [NONCE] }))
    expect(apply.mock.calls[0]![0]).toMatchObject({ nonce: NONCE, nonces: [NONCE] })
    const many = await fetchWith(Response.json({ html: 'x', nonce: NONCE, nonces: Array.from({ length: 300 }, () => NONCE) }))
    expect(many.apply.mock.calls[0]![0]).not.toHaveProperty('nonces')
  })

  it.each([
    ['nested too deeply', '{"script":[' + '{"a":'.repeat(100) + '1' + '}'.repeat(100) + ']}'],
    ['with a `__proto__` key in a tag', '{"script":[{"__proto__":{}}]}'],
    ['with a `__proto__` key in its content', '{"script":[{"type":"application/ld+json","textContent":{"__proto__":{}}}]}'],
    ['with a `__proto__` key at its root', '{"__proto__":[]}'],
    ['with an object in a body attribute array', '{"bodyAttrs":{"style":[{}]}}'],
    ['with an object in a link attribute array', '{"link":[{"rel":"x","class":[{}]}]}'],
    ['that is an array', '[]'],
    ['that is a string', '"x"'],
  ])('refuses a trusted head %s', async (_, head) => {
    const error = await fetchWith(new Response(`{"html":"x","head":${head}}`), TRUSTED)
    expect(error).toMatchObject({ status: 502, message: expect.stringContaining('cannot be rendered') })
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
    const options = { shareServerFetch: true }
    const trusted = await fetchWith(Response.json({ html: 'x', head }), TRUSTED, options)
    const untrusted = await fetchWith(Response.json({ html: 'x', head }), {}, options)
    expect(raw).toHaveBeenCalledTimes(2)
    // The remote is asked for the same island either way.
    expect(raw.mock.calls[0]![0]).toBe(raw.mock.calls[1]![0])
    expect(trusted.apply.mock.calls[0]![0].head).toEqual(head)
    expect(untrusted.apply.mock.calls[0]![0].head).toEqual({})
    expect(Object.keys(nuxtApp.payload.data).sort()).toEqual([expect.stringMatching(/^Remote_[^_]+$/), expect.stringMatching(/^Remote_[^_]+_trusted$/)])
  })

  it('keeps the key of a local island with `dangerouslyLoadClientComponents`', async () => {
    await fetchWith(Response.json({ html: 'x' }), { source: undefined, ...TRUSTED })
    expect(Object.keys(nuxtApp.payload.data)).toEqual([expect.stringMatching(/^Remote_[^_]+$/)])
  })

  it('never reads prerender hints or registers the remote URL', async () => {
    const response = Response.json({ html: 'x' }, { headers: { 'x-nuxt-prerender': '/secret' } })
    const get = vi.spyOn(response.headers, 'get')
    await fetchWith(response)
    expect(get).not.toHaveBeenCalledWith('x-nuxt-prerender')
    expect(prerenderRoutes).not.toHaveBeenCalled()
  })

  it('keeps registering a local island and its hints', async () => {
    await fetchWith(Response.json({ html: 'x' }, { headers: { 'x-nuxt-prerender': '/a' } }), { source: undefined })
    expect(raw).toHaveBeenCalledWith(expect.any(String), expect.not.objectContaining({ redirect: 'manual' }))
    expect(prerenderRoutes).toHaveBeenCalledWith(expect.stringMatching(/^\/__nuxt_island\/Remote_/))
    expect(prerenderRoutes).toHaveBeenCalledWith(['/a'])
  })

  it.each(['../admin', 'a/b', 'a?x=1', 'a#x', 'a%2F', 'a b', 'a\n', '_a', '1a', ''])('refuses the island name %j before any request, for remote, local and legacy islands', async (name) => {
    // A remote and a local islands v2 instance, then a legacy one without the v2 options.
    const cases: [Record<string, unknown>, Partial<IslandFetchOptions>][] = [[{}, {}], [{ source: undefined }, {}], [{ source: undefined }, { guardRemote: false }]]
    for (const [props, options] of cases) {
      raw.mockClear()
      const error = await fetchWith(Response.json({ html: 'x' }), { ...props, name }, options)
      expect(error).toMatchObject({ status: 400, message: 'Invalid island component name' })
      expect(raw).not.toHaveBeenCalled()
      expect(prerenderRoutes).not.toHaveBeenCalled()
      expect(error.apply).not.toHaveBeenCalled()
    }
  })

  it('builds the request from the name it validated when the name changes while the payload is awaited', async () => {
    const { useIslandFetch } = await import('../src/app/components/island-fetch.ts')
    const props = { name: 'Remote', source: 'https://remote.test' }
    nuxtApp.payload.data = new Proxy({}, {
      get: () => Promise.resolve().then(() => { props.name = '../admin' }),
    })
    raw.mockResolvedValue(Response.json({ html: 'x' }))
    const { fetchComponent } = useIslandFetch({ props, emit: () => {}, toPayload: data => ({ revive: data, data }), apply: () => {}, guardRemote: true })
    await fetchComponent()
    expect(raw).toHaveBeenCalledWith(expect.stringMatching(/^https:\/\/remote\.test\/__nuxt_island\/Remote_/), expect.anything())
  })

  it.each(['Remote', 'page_users-id', 'Foo.Bar', 'a_b-c'])('fetches the island name %j', async (name) => {
    expect(await fetchWith(Response.json({ html: 'x' }), { name })).not.toHaveProperty('status')
    expect(raw).toHaveBeenCalledWith(expect.stringContaining(`/__nuxt_island/${name}_`), expect.anything())
  })
})

/**
 * Fetch an island whose response is `response`, read as ofetch would with `responseType: 'stream'`.
 */
async function fetchWith (response: Response, props: Record<string, unknown> = {}, options: Partial<IslandFetchOptions> = {}) {
  const { useIslandFetch } = await import('../src/app/components/island-fetch.ts')
  raw.mockImplementation(async (_url: string, fetchOptions: { responseType?: string }) => {
    (response as any)._data = fetchOptions.responseType === 'stream' ? response.body : await response.json()
    return response
  })
  const apply = vi.fn()
  let error: any
  const { fetchComponent } = useIslandFetch({
    props: { name: 'Remote', source: 'https://remote.test', ...props },
    emit: (_, e) => { error = e },
    toPayload: ({ html, ...data }) => ({ revive: data, data }),
    apply,
    guardRemote: true,
    ...options,
  } satisfies IslandFetchOptions)
  await fetchComponent()
  return Object.assign(error ?? {}, { apply })
}
