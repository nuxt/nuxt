import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RendererEvent } from 'nuxt/internal/renderer/runtime'
import { prerenderDiagnostics } from 'nuxt/internal/renderer/diagnostics'

vi.mock('#internal/nuxt/nitro-config.mjs', () => ({ NUXT_SHARED_DATA: false }))
vi.mock('#internal/nuxt/route-rules.mjs', () => ({ normalizeRouteRulePath: (path: string) => path, routePathReadings: (path: string) => [path] }))
vi.mock('nuxt/internal/renderer-config', async importOriginal => ({ ...await importOriginal<object>(), NUXT_INLINE_ERROR_RENDERING: true }))
vi.mock('#internal/nuxt/runtime-config-schema', () => ({ buildTimeValues: {} }))
vi.mock('nitropack/runtime', () => ({
  useNitroApp: () => ({}),
  useRuntimeConfig: () => ({ app: {} }),
  useStorage: () => ({ getItem: () => null, setItem: () => {} }),
}))

describe('renderer options while prerendering', () => {
  beforeAll(() => {
    vi.stubGlobal('__TEST_PRERENDER__', true)
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('responds with 508 to a prerender request for a URL that is already rendering', async () => {
    const loop = vi.spyOn(prerenderDiagnostics, 'NUXT_E8018').mockImplementation(() => ({}) as any)
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const { wrapRender } = rendererOptions.prerender!
    const event = (path: string) => ({ '~app': { path } }) as unknown as RendererEvent

    const nested = wrapRender!(event('/page'), () => wrapRender!(event('/other'), () => wrapRender!(event('/page'), () => Promise.resolve(new Response('page')))))

    expect((await nested).status).toBe(508)
    expect(loop).toHaveBeenCalledOnce()
    expect(loop).toHaveBeenCalledWith({ url: '/page', chain: '`/page` -> `/other` -> `/page`' })
  })
})

describe('renderer options', () => {
  it('creates an error that describeError reads the status and reason of', async () => {
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const { describeError } = await import('nuxt/internal/renderer/error')
    const error = rendererOptions.createError({ status: 404, statusText: 'Page Not Found: /__nuxt_error' })

    expect(error).toMatchObject({ statusCode: 404, statusMessage: 'Page Not Found: /__nuxt_error' })
    expect(describeError(error)).toMatchObject({ status: 404, statusText: 'Page Not Found: /__nuxt_error' })
  })

  it('creates an error the renderer treats as raised by the app, with its headers', async () => {
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const { describeError, isExpectedError } = await import('nuxt/internal/renderer/error')
    const error = rendererOptions.createError({ status: 404, statusText: 'Page not found: /x', data: { path: '/x' }, headers: { 'cache-control': 'public, max-age=60' } })
    const described = describeError(error)

    expect(isExpectedError(error, described)).toBe(true)
    expect(described.data).toEqual({ path: '/x' })
    expect(described.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('keeps falsy data on the error it creates', async () => {
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    expect(rendererOptions.createError({ status: 400, data: 0 })).toHaveProperty('data', 0)
  })

  it('marks a request the renderer answers with its own error page', async () => {
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const { isRenderedErrorPage } = await import('../src/runtime/utils/error-page.ts')
    const event = (context: object) => ({ context, '~app': { method: 'GET', path: '/page', context, node: { req: { headers: { host: 'localhost' } } } } }) as unknown as RendererEvent
    const error = new Error('page')
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    const page = {}
    await rendererOptions.captureError!(error, { event: event(page) })
    const nested = {}
    await rendererOptions.captureError!(error, { event: event(nested), tags: ['error-page'] })
    const streamed = {}
    await rendererOptions.captureError!(error, { event: event(streamed), tags: ['streaming'] })

    logged.mockRestore()

    expect([isRenderedErrorPage(page), isRenderedErrorPage(nested), isRenderedErrorPage(streamed)]).toEqual([true, true, false])
  })
})
