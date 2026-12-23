import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createApp, toWebHandler } from 'h3'
import { getIslandHash } from '#app/island-hash'
import { MAX_ISLAND_PROPS_BYTES, MAX_ISLAND_PROP_DEPTH } from '../src/runtime/utils/island-props.ts'

vi.mock('#internal/nuxt/nitro-config.mjs', () => ({ NUXT_LEGACY_H3: false, NUXT_SHARED_DATA: false }))
vi.mock('#internal/nuxt/route-rules.mjs', () => ({ normalizeRouteRulePath: (path: string) => path, routePathReadings: (path: string) => [path] }))
vi.mock('#internal/nuxt/dev-client-css', () => ({ getDevClientCss: () => undefined }))
vi.mock('#internal/nuxt/runtime-config-schema', () => ({ buildTimeValues: {} }))
vi.mock('nitropack/runtime', () => ({
  useNitroApp: () => ({}),
  useRuntimeConfig: () => ({ app: {} }),
  useStorage: () => ({ getItem: () => null, setItem: () => {} }),
}))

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
    let pulled = 0
    const body = new ReadableStream<Uint8Array>({
      pull (controller) {
        pulled++
        controller.enqueue(new Uint8Array(64 * 1024))
      },
    }, { highWaterMark: 0 })
    const request = new Request('http://localhost/__nuxt_island/Foo_abc.json', { method, body, duplex: 'half' } as RequestInit)

    try {
      const response = await callHandler(request)
      expect(response.status).toBe(405)
      expect(response.headers.get('allow')).toBe('GET, HEAD')
      expect(pulled).toBe(0)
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
    const url = 'http://localhost/__nuxt_island/Foo_abc.json?props='
    expect((await callHandler(new Request(url + encodeURIComponent(large)))).status).toBe(413)
    const response = await callHandler(new Request(url + encodeURIComponent(deep)))
    expect(response.status).toBe(400)
    expect(response.statusText).toBe('Island request props too deeply nested')
  })
})

async function callHandler (request: Request): Promise<Response> {
  const { default: handler } = await import('../src/runtime/handlers/island.ts')
  return toWebHandler(createApp().use(handler))(request)
}
