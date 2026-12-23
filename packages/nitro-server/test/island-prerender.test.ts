import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { H3Event, setCookie } from 'nitro/h3'
import { prerenderDiagnostics } from 'nuxt/internal/renderer/diagnostics'

vi.mock('#internal/nuxt/nitro-config.mjs', () => ({ NUXT_SHARED_DATA: false }))
vi.mock('#internal/nuxt/dev-client-css', () => ({ getDevClientCss: () => undefined }))
vi.mock('nitro/kv', () => ({ useKV: () => ({ getItem: () => null, setItem: () => {} }) }))

describe('island handler while prerendering', () => {
  beforeAll(() => {
    vi.stubGlobal('__TEST_PRERENDER__', true)
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('responds with 508 to a request for an island that is already rendering', async () => {
    const loop = vi.spyOn(prerenderDiagnostics, 'NUXT_E8019').mockImplementation(() => ({}) as any)
    const { prerenderRenderingURLs } = await import('../src/runtime/utils/cache.ts')
    const { default: handler } = await import('../src/runtime/handlers/island.ts')
    const island = '/__nuxt_island/Self_abc.json'

    const response = await prerenderRenderingURLs!.run(['/page', island], () => handler.fetch(new Request(`http://localhost${island}`)))

    expect(response.status).toBe(508)
    expect(loop).toHaveBeenCalledOnce()
    expect(loop).toHaveBeenCalledWith({ url: island, chain: `\`/page\` -> \`${island}\` -> \`${island}\`` })
  })
})

describe('island handler event passthrough', () => {
  it('preserves response headers staged on the passed event', async () => {
    vi.stubGlobal('__TEST_PRERENDER__', false)
    try {
      const { default: handler } = await import('../src/runtime/handlers/island.ts')
      const event = new H3Event(new Request('http://localhost/not-an-island'))
      setCookie(event, 'middleware', '1')
      event.res.headers.set('x-middleware', 'preserved')

      await expect(handler(event)).rejects.toMatchObject({ status: 400 })

      const headers = (event.context as { nuxt?: { '~response-headers'?: Headers } }).nuxt?.['~response-headers']
      expect(headers).toBeInstanceOf(Headers)
      expect(headers!.get('x-middleware')).toBe('preserved')
      expect(headers!.getSetCookie()).toEqual(['middleware=1; Path=/'])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
