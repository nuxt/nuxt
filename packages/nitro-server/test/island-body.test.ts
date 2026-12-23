import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { H3Event } from 'nitro/h3'
import { getIslandHash } from '#app/island-hash'
import { MAX_ISLAND_PROPS_BYTES, MAX_ISLAND_PROP_DEPTH } from '../src/runtime/utils/island-props.ts'

vi.mock('#internal/nuxt/nitro-config.mjs', () => ({ NUXT_SHARED_DATA: false }))
vi.mock('#internal/nuxt/dev-client-css', () => ({ getDevClientCss: () => undefined }))
vi.mock('nitro/kv', () => ({ useKV: () => ({ getItem: () => null, setItem: () => {} }) }))

const ISLAND_URL = 'http://localhost/__nuxt_island/Foo_abc.json'

describe('island handler', () => {
  beforeAll(() => {
    vi.stubGlobal('__TEST_PRERENDER__', false)
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])('refuses a %s request without reading its body', async (method) => {
    const { rendererInstance } = await import('../src/runtime/utils/renderer/options.ts')
    const renderer = vi.spyOn(rendererInstance, 'getSSRRenderer')
    const body = countedStream()
    const request = new Request(ISLAND_URL, { method, body: body.stream, duplex: 'half' } as RequestInit)

    try {
      const error = await callHandler(request).catch(error => error)
      expect(error).toMatchObject({ status: 405 })
      expect(new Headers(error.headers).get('allow')).toBe('GET, HEAD')
      expect(body.pulled()).toBe(0)
      expect(request.bodyUsed).toBe(false)
      expect(renderer).not.toHaveBeenCalled()
    } finally {
      renderer.mockRestore()
    }
  })

  it.each(['GET', 'HEAD'])('reads the props of a %s request from its query', async (method) => {
    const { rendererInstance } = await import('../src/runtime/utils/renderer/options.ts')
    const runtimeConfig = vi.spyOn(rendererInstance.options, 'runtimeConfig').mockReturnValue({ public: {}, app: {} } as any)
    const callHook = vi.spyOn(rendererInstance.hooks, 'callHook').mockResolvedValue(undefined as never)
    let props: unknown
    const renderer = vi.spyOn(rendererInstance, 'getSSRRenderer').mockResolvedValue({
      renderToString: (context: any) => {
        props = context.islandContext.props
        return Promise.resolve({ html: '<p>content</p>' })
      },
    } as any)
    const serialized = JSON.stringify({ count: 1 })
    const url = `http://localhost/__nuxt_island/Foo_${getIslandHash({ name: 'Foo', props: serialized })}.json?props=${encodeURIComponent(serialized)}`
    try {
      const response = await callHandler(new Request(url, { method }))
      expect(response.status).toBe(200)
      expect(props).toEqual({ count: 1 })
    } finally {
      renderer.mockRestore()
      callHook.mockRestore()
      runtimeConfig.mockRestore()
    }
  })

  it('limits the size and depth of the props in the query', async () => {
    const large = JSON.stringify('x'.repeat(MAX_ISLAND_PROPS_BYTES))
    const deep = '['.repeat(MAX_ISLAND_PROP_DEPTH + 1)
    await expect(callHandler(new Request(`${ISLAND_URL}?props=${encodeURIComponent(large)}`))).rejects.toMatchObject({ status: 413 })
    await expect(callHandler(new Request(`${ISLAND_URL}?props=${encodeURIComponent(deep)}`))).rejects.toMatchObject({ status: 400, statusText: 'Island request props too deeply nested' })
  })

  it('rejects dot-segment urls and detects recursion cycles in renderIslandInProcess', async () => {
    const { renderIslandInProcess } = await import('../src/runtime/handlers/island.ts')
    const pageEvent = new H3Event(new Request('http://localhost/page?secret=1'))
    expect(() => renderIslandInProcess(pageEvent, { name: 'Foo', context: { url: '/a/../secret' } })).toThrow(/Invalid island request url/)
    expect(() => renderIslandInProcess(pageEvent, { name: 'Foo', id: 'abc' }, ['Foo_abc'])).toThrow(/Loop Detected/)
    expect(() => renderIslandInProcess(pageEvent, { name: 'Foo', id: 'next' }, Array.from({ length: 32 }, (_, i) => `A_${i}`))).toThrow(/Loop Detected/)
  })

  it.each<[number, string | undefined]>([
    [201, undefined],
    [302, 'Found'],
    [403, 'Members only'],
    [503, 'Busy'],
    [204, undefined],
  ])('only accepts a success status from an in-process island render, given %i', async (status, statusText) => {
    const { renderIslandInProcess } = await import('../src/runtime/handlers/island.ts')
    const { rendererInstance } = await import('../src/runtime/utils/renderer/options.ts')
    const parent = new H3Event(new Request('http://localhost/page'))
    const runtimeConfig = vi.spyOn(rendererInstance.options, 'runtimeConfig').mockReturnValue({ public: {}, app: {} } as any)
    const callHook = vi.spyOn(rendererInstance.hooks, 'callHook').mockResolvedValue(undefined as never)
    const renderer = vi.spyOn(rendererInstance, 'getSSRRenderer').mockResolvedValue({
      renderToString: (context: any) => {
        Object.assign(context.event.res, { status, statusText })
        return Promise.resolve({ html: '<p>content</p>' })
      },
    } as any)
    try {
      const rendered = renderIslandInProcess(parent, { name: 'Foo', id: 'abc' })
      if (status === 201) {
        await expect(rendered).resolves.toMatchObject({ html: '<p>content</p>' })
      } else {
        await expect(rendered).rejects.toMatchObject(status === 204 ? { status: 500 } : { status, statusText })
      }
      expect(parent.res.status).toBeUndefined()
    } finally {
      renderer.mockRestore()
      callHook.mockRestore()
      runtimeConfig.mockRestore()
    }
  })

  it('isolates an in-process island request and its response state from the parent event', async () => {
    const { renderIslandInProcess } = await import('../src/runtime/handlers/island.ts')
    const { rendererInstance } = await import('../src/runtime/utils/renderer/options.ts')
    const parent = new H3Event(new Request('http://localhost/page?secret=1', {
      method: 'POST',
      body: 'x=1',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'content-length': '3',
        'if-none-match': 'page-etag',
        'cookie': 'session=abc',
        'authorization': 'Bearer token',
      },
    }))
    parent.context.nuxt = { noSSR: false }
    parent.context.tenant = 'tenant-a'
    const runtime = { name: 'cloudflare', cloudflare: { env: { DB: 'binding' } } } as any
    const waitUntil = vi.fn()
    Object.assign(parent.req, { runtime, ip: '203.0.113.1', waitUntil })
    parent.res.headers.set('x-page', 'kept')
    const parentState = parent.context.nuxt
    const stop = new Error('stop after observing render event')
    let child: H3Event | undefined
    const runtimeConfig = vi.spyOn(rendererInstance.options, 'runtimeConfig').mockReturnValue({ public: {}, app: {} } as any)
    const renderer = vi.spyOn(rendererInstance, 'getSSRRenderer').mockResolvedValue({
      renderToString: (context: any) => {
        child = context.event
        child!.res.headers.set('x-island', 'private')
        child!.res.status = 201
        child!.context.nuxt = { noSSR: true }
        return Promise.reject(stop)
      },
    } as any)
    try {
      await expect(renderIslandInProcess(parent, {
        name: 'Foo', id: 'abc', serializedProps: '{"n":1}', context: { url: '/island-view', locale: 'fr', props: 'ignored' },
      })).rejects.toBe(stop)
      expect(child).toBeDefined()
      expect(child).not.toBe(parent)
      expect(child!.req.method).toBe('GET')
      expect(child!.url.pathname).toBe('/__nuxt_island/Foo_abc.json')
      expect(child!.url.searchParams.get('props')).toBe('{"n":1}')
      expect(child!.url.searchParams.get('url')).toBe('/island-view')
      expect(child!.url.searchParams.get('locale')).toBe('fr')
      expect(child!.url.searchParams.has('secret')).toBe(false)
      expect(child!.req.headers.get('accept')).toBe('application/json')
      for (const name of ['content-type', 'content-length', 'if-none-match']) {
        expect(child!.req.headers.has(name)).toBe(false)
      }
      expect(child!.req.headers.get('cookie')).toBe('session=abc')
      expect(child!.req.headers.get('authorization')).toBe('Bearer token')
      expect(child!.context.tenant).toBe('tenant-a')
      expect(child!.req.runtime).toBe(runtime)
      expect(child!.req.ip).toBe('203.0.113.1')
      const pending = Promise.resolve()
      child!.req.waitUntil!(pending)
      expect(waitUntil).toHaveBeenCalledWith(pending)
      expect(parent.context.nuxt).toBe(parentState)
      expect(parent.context.nuxt.noSSR).toBe(false)
      expect(parent.res.headers.get('x-page')).toBe('kept')
      expect(parent.res.headers.has('x-island')).toBe(false)
      expect(parent.res.status).not.toBe(201)
      expect(parent.url.href).toBe('http://localhost/page?secret=1')
    } finally {
      renderer.mockRestore()
      runtimeConfig.mockRestore()
    }
  })
})

async function callHandler (request: Request): Promise<Response> {
  const { default: handler } = await import('../src/runtime/handlers/island.ts')
  return handler(new H3Event(request))
}

function countedStream () {
  let pulled = 0
  const stream = new ReadableStream<Uint8Array>({
    pull (controller) {
      pulled++
      controller.enqueue(new Uint8Array(64 * 1024))
    },
  }, { highWaterMark: 0 })
  return { stream, pulled: () => pulled }
}
