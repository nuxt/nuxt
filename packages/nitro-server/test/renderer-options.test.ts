import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { RendererEvent } from 'nuxt/internal/renderer/runtime'

const clearErrorReport = vi.hoisted(() => vi.fn())

vi.mock('#internal/nuxt/nitro-config.mjs', () => ({ NUXT_SHARED_DATA: false }))
vi.mock('#internal/nuxt/error-channel', () => ({ clearErrorReport }))
vi.mock('nitro/app', async importOriginal => ({ ...await importOriginal<typeof import('nitro/app')>(), useNitroApp: () => ({}) }))

describe('renderer options', () => {
  beforeAll(() => {
    vi.stubGlobal('__TEST_DEV__', true)
  })

  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('clears the dev error reports of the URL the app was given', async () => {
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const appURL = new URL('http://localhost/foo/url')
    const event = { 'url': new URL('http://localhost/url'), '~app': { url: appURL } } as unknown as RendererEvent

    rendererOptions.onRenderSuccess!(event)

    await vi.waitFor(() => expect(clearErrorReport).toHaveBeenCalledWith(appURL))
  })

  it('marks a request the renderer answers with its own error page', async () => {
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const { isRenderedErrorPage } = await import('../src/runtime/utils/error-page.ts')
    const event = (context: object) => ({ req: new Request('http://localhost/page'), url: new URL('http://localhost/page'), context }) as unknown as RendererEvent

    const page = {}
    await rendererOptions.captureError!(new Error('page'), { event: event(page) })
    const nested = {}
    await rendererOptions.captureError!(new Error('error page'), { event: event(nested), tags: ['error-page'] })
    const streamed = {}
    await rendererOptions.captureError!(new Error('stream'), { event: event(streamed), tags: ['streaming'] })

    expect([isRenderedErrorPage(page), isRenderedErrorPage(nested), isRenderedErrorPage(streamed)]).toEqual([true, true, false])
  })

  it('does not mark a request for an error captured with another tag', async () => {
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const { isRenderedErrorPage } = await import('../src/runtime/utils/error-page.ts')
    const context = {}
    const event = { req: new Request('http://localhost/page'), url: new URL('http://localhost/page'), context } as unknown as RendererEvent

    await rendererOptions.captureError!(new Error('masked'), { event, tags: ['async-data'] })
    await rendererOptions.captureError!(new Error('other'), { event, tags: ['custom'] })

    expect(isRenderedErrorPage(context)).toBe(false)
  })

  it('responds with 508 to a prerender request for a URL that is already rendering', async () => {
    vi.resetModules()
    vi.stubGlobal('__TEST_PRERENDER__', true)
    const { prerenderDiagnostics } = await import('nuxt/internal/renderer/diagnostics')
    const loop = vi.spyOn(prerenderDiagnostics, 'NUXT_E8018').mockImplementation(() => ({}) as any)
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const { wrapRender } = rendererOptions.prerender!
    const event = (url: string) => ({ url: new URL(url, 'http://localhost') }) as RendererEvent

    const nested = wrapRender!(event('/page'), () => wrapRender!(event('/other'), () => wrapRender!(event('/page'), () => Promise.resolve(new Response('page')))))

    expect((await nested).status).toBe(508)
    expect(loop).toHaveBeenCalledOnce()
    expect(loop).toHaveBeenCalledWith({ url: '/page', chain: '`/page` -> `/other` -> `/page`' })
  })

  it('passes the render event to a callable island handler and falls back to fetch for stubs', async () => {
    const callable = vi.fn(() => Promise.resolve(new Response('callable')))
    vi.doMock('#internal/nuxt/island-renderer.mjs', () => ({ default: callable }))
    vi.resetModules()
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const event = { req: new Request('http://localhost/__nuxt_island/Test_1.json'), url: new URL('http://localhost/__nuxt_island/Test_1.json'), res: { headers: new Headers({ 'set-cookie': 'a=1' }) } } as unknown as RendererEvent

    const res = await rendererOptions.renderIsland!(event)

    expect(callable).toHaveBeenCalledWith(event)
    expect(await res?.text()).toBe('callable')

    const stubFetch = vi.fn(() => undefined)
    vi.doMock('#internal/nuxt/island-renderer.mjs', () => ({ default: { fetch: stubFetch } }))
    vi.resetModules()
    const { rendererOptions: stubOptions } = await import('../src/runtime/utils/renderer/options.ts')

    await stubOptions.renderIsland!(event)

    expect(stubFetch).toHaveBeenCalledWith(event.req)
    vi.doUnmock('#internal/nuxt/island-renderer.mjs')
  })

  it.each([204, 205, 304])('omits the body for null-body status %i in createResponse and createDocumentResponse', async (status) => {
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')

    const docRes = rendererOptions.createDocumentResponse!(['<html></html>'], { status })
    expect(docRes.status).toBe(status)
    expect(docRes.body).toBeNull()

    const strRes = rendererOptions.createResponse('<html></html>', { status })
    expect(strRes.status).toBe(status)
    expect(strRes.body).toBeNull()

    let cancelled = false
    const stream = new ReadableStream({ cancel () { cancelled = true } })
    const streamRes = rendererOptions.createResponse(stream, { status })
    expect(streamRes.status).toBe(status)
    expect(streamRes.body).toBeNull()
    expect(cancelled).toBe(true)

    const okRes = rendererOptions.createDocumentResponse!(['<html></html>'], { status: 201 })
    expect(okRes.status).toBe(201)
    expect(await okRes.text()).toBe('<html></html>')
  })
})

describe('renderer options while prerendering', () => {
  afterAll(() => {
    vi.unstubAllGlobals()
  })

  it('leaves logging a 5xx error of a prerender request to the prerenderer', async () => {
    vi.resetModules()
    vi.stubGlobal('__TEST_DEV__', false)
    vi.stubGlobal('__TEST_PRERENDER__', true)
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { rendererOptions } = await import('../src/runtime/utils/renderer/options.ts')
    const event = (headers: Record<string, string>) => ({ req: new Request('http://localhost/page', { headers }), url: new URL('http://localhost/page'), context: {} }) as unknown as RendererEvent
    const prerender = { 'x-nitro-prerender': '/page' }

    await rendererOptions.captureError!(Object.assign(new Error('handled'), { status: 500 }), { event: event(prerender) })
    expect(log).not.toHaveBeenCalled()

    await rendererOptions.captureError!(Object.assign(new Error('not prerendering'), { status: 500 }), { event: event({}) })
    await rendererOptions.captureError!(new Error('without status'), { event: event(prerender) })
    await rendererOptions.captureError!(Object.assign(new Error('unhandled'), { status: 500, unhandled: true }), { event: event(prerender) })
    expect(log).toHaveBeenCalledTimes(3)
    log.mockRestore()
  })
})
