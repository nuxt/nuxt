import { beforeEach, describe, expect, it, vi } from 'vitest'
import { H3, setCookie, toEventHandler } from 'nitro/h3'
import type { H3Event } from 'nitro/h3'
import { routeRules } from 'h3/rules'
import { cache } from 'h3/rules/cache'
import type { RendererEvent } from 'nuxt/internal/renderer/runtime'

const renderMock = vi.hoisted(() => vi.fn<(event: RendererEvent) => Response | Promise<Response>>())

vi.mock('#internal/nuxt/nitro-config.mjs', () => ({ NUXT_ASYNC_CONTEXT: false, NUXT_SHARED_DATA: false }))
vi.mock('nitro/app', () => ({ useNitroApp: () => ({}), useNitroHooks: () => ({ callHook: vi.fn() }) }))
vi.mock('nuxt/internal/renderer', () => ({
  createNuxtRenderer: () => ({ fetch: (event: RendererEvent) => Promise.resolve().then(() => renderMock(event)) }),
}))
vi.mock('../src/runtime/utils/renderer/options', () => ({
  isNullBodyStatus: (status: number | undefined) => status === 204 || status === 205 || status === 304,
  rendererInstance: {},
  rendererOptions: { createResponse: (body: BodyInit | null, init?: ResponseInit) => new Response(body, init) },
}))

const { default: rendererHandler } = await import('../src/runtime/handlers/renderer.ts')
const { setReadingRouteRules } = await import('../src/runtime/utils/route-rule-readings.ts')

function buildResponse (event: RendererEvent, body = 'ok'): Response {
  const headers = new Headers(event.res.headers)
  headers.set('content-type', 'text/html;charset=utf-8')
  headers.set('x-powered-by', 'Nuxt')
  return new Response(body, {
    status: event.res.status,
    statusText: event.res.statusText,
    headers,
  })
}

beforeEach(() => {
  renderMock.mockReset()
  renderMock.mockImplementation(event => buildResponse(event))
})

describe('renderer response headers', () => {
  it('exposes middleware cookies and headers on the SSR event without duplicating Set-Cookie', async () => {
    const app = new H3()
    app.use((event) => {
      setCookie(event, 'foo', 'bar')
      setCookie(event, 'session', 'abc', { httpOnly: true })
      event.res.headers.set('x-middleware', 'preserved')
    })
    app.get('/**', toEventHandler(rendererHandler)!)

    let seenCookies: string[] = []
    let seenHeader: string | null = null
    renderMock.mockImplementation((event) => {
      seenCookies = event.res.headers.getSetCookie()
      seenHeader = event.res.headers.get('x-middleware')
      event.res.headers.append('set-cookie', 'ssr=1; Path=/')
      return buildResponse(event)
    })

    const res = await app.request('/')

    expect(seenCookies).toEqual(['foo=bar; Path=/', 'session=abc; Path=/; HttpOnly'])
    expect(seenHeader).toBe('preserved')
    expect(res.headers.getSetCookie()).toEqual([
      'foo=bar; Path=/',
      'session=abc; Path=/; HttpOnly',
      'ssr=1; Path=/',
    ])
    expect(res.headers.get('x-middleware')).toBe('preserved')
  })

  it('lets SSR override or delete headers and cookies set by earlier middleware', async () => {
    const app = new H3()
    app.use((event) => {
      setCookie(event, 'foo', 'bar')
      event.res.headers.set('x-override', 'from-middleware')
      event.res.headers.set('x-remove', 'from-middleware')
    })
    app.get('/**', toEventHandler(rendererHandler)!)

    renderMock.mockImplementation((event) => {
      event.res.headers.set('x-override', 'from-ssr')
      event.res.headers.delete('x-remove')
      event.res.headers.delete('set-cookie')
      event.res.headers.append('set-cookie', 'foo=baz; Path=/')
      return buildResponse(event)
    })

    const res = await app.request('/')

    expect(res.headers.get('x-override')).toBe('from-ssr')
    expect(res.headers.get('x-remove')).toBeNull()
    expect(res.headers.getSetCookie()).toEqual(['foo=baz; Path=/'])
  })

  it('carries response status and statusText set by middleware into the SSR event', async () => {
    const app = new H3()
    app.use((event) => {
      event.res.status = 201
      event.res.statusText = 'Created'
    })
    app.get('/**', toEventHandler(rendererHandler)!)

    let seenStatus: number | undefined
    renderMock.mockImplementation((event) => {
      seenStatus = event.res.status
      return buildResponse(event)
    })

    const res = await app.request('/')

    expect(seenStatus).toBe(201)
    expect(res.status).toBe(201)
    expect(res.statusText).toBe('Created')
  })

  it('preserves headers written by middleware both before and after next()', async () => {
    const app = new H3()
    app.use(async (event, next) => {
      setCookie(event, 'before', '1')
      const res = await next()
      setCookie(event, 'after', '3')
      return res
    })
    app.get('/**', toEventHandler(rendererHandler)!)

    renderMock.mockImplementation((event) => {
      event.res.headers.append('set-cookie', 'ssr=2; Path=/')
      return buildResponse(event)
    })

    const res = await app.request('/')

    expect(res.headers.getSetCookie()).toEqual([
      'before=1; Path=/',
      'ssr=2; Path=/',
      'after=3; Path=/',
    ])
  })

  it('respects cache isolation so middleware headers do not leak into cached responses', async () => {
    const app = new H3()
    app.use((event) => {
      const user = event.req.headers.get('x-user')
      if (user) {
        event.res.headers.set('x-private', `secret-${user}`)
        setCookie(event, 'csrf', `token-${user}`)
      }
    })
    app.use(routeRules({ '/cached': { cache: { maxAge: 60 } } }, { handlers: { cache } }))
    app.get('/**', toEventHandler(rendererHandler)!)

    renderMock.mockImplementation((event) => {
      const cookies = event.res.headers.getSetCookie().join(',')
      const priv = event.res.headers.get('x-private') ?? ''
      return buildResponse(event, `cookies=${cookies};private=${priv}`)
    })

    const control = await app.request('/uncached', { headers: { 'x-user': 'alice' } })
    expect(await control.text()).toBe('cookies=csrf=token-alice; Path=/;private=secret-alice')
    renderMock.mockClear()

    const first = await app.request('/cached', { headers: { 'x-user': 'alice' } })
    const second = await app.request('/cached')

    expect(renderMock).toHaveBeenCalledTimes(1)
    expect(await first.text()).toBe('cookies=;private=')
    expect(first.headers.get('x-private')).toBe('secret-alice')
    expect(first.headers.getSetCookie()).toEqual(['csrf=token-alice; Path=/'])

    expect(await second.text()).toBe('cookies=;private=')
    expect(second.headers.get('x-private')).toBeNull()
    expect(second.headers.getSetCookie()).toEqual([])
  })

  it('sends the cache-control of the rules recorded for a request whose path matches other rules when read another way, so a cache rule does not store it', async () => {
    const app = new H3()
    app.use((event) => {
      if (event.url.pathname === '/cached/a%2Fb') {
        setReadingRouteRules(event.context, { headers: { 'cache-control': 'private, no-store' } })
      }
    })
    app.use(routeRules({ '/cached/**': { cache: { maxAge: 60 } } }, { handlers: { cache } }))
    app.get('/**', toEventHandler(rendererHandler)!)

    const first = await app.request('/cached/a%2Fb')
    await app.request('/cached/a%2Fb')
    expect(renderMock).toHaveBeenCalledTimes(2)
    expect(first.headers.get('cache-control')).toBe('private, no-store')

    renderMock.mockClear()
    await app.request('/cached/a/b')
    await app.request('/cached/a/b')
    expect(renderMock).toHaveBeenCalledTimes(1)
  })

  it('preserves middleware headers on payload responses that build their own headers', async () => {
    const app = new H3()
    app.use((event) => {
      event.res.headers.set('x-middleware', 'preserved')
      setCookie(event, 'session', 'abc')
    })
    app.get('/**', toEventHandler(rendererHandler)!)

    renderMock.mockImplementation(async (event) => {
      const { renderPayloadResponse } = await import('nuxt/internal/renderer/payload')
      const payload = renderPayloadResponse({ payload: { data: {} } } as any, event)
      return new Response(payload.body, payload)
    })

    const res = await app.request('/page/_payload.json')

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json;charset=utf-8')
    expect(res.headers.get('x-middleware')).toBe('preserved')
    expect(res.headers.getSetCookie()).toEqual(['session=abc; Path=/'])
  })

  it('still lets headers route rules apply after the handler', async () => {
    const app = new H3()
    app.use(routeRules({ '/ruled': { headers: { 'x-rule': 'from-rule', 'x-powered-by': 'Custom' } } }))
    app.get('/**', toEventHandler(rendererHandler)!)

    renderMock.mockImplementation((event) => {
      event.res.headers.set('x-rule', 'from-ssr')
      return buildResponse(event)
    })

    const res = await app.request('/ruled')

    expect(res.headers.get('x-rule')).toBe('from-rule')
    expect(res.headers.get('x-powered-by')).toBe('Custom')
  })

  it('preserves middleware and SSR headers on the error context when rendering throws', async () => {
    let capturedEvent: H3Event | undefined
    const app = new H3({
      silent: true,
      onError (_error, event) {
        capturedEvent = event
        return new Response('err', { status: 500 })
      },
    })
    app.use((event) => {
      setCookie(event, 'mw', '1')
      event.res.headers.set('x-mw', 'from-mw')
    })
    app.get('/**', toEventHandler(rendererHandler)!)

    renderMock.mockImplementation((event) => {
      event.res.headers.append('set-cookie', 'ssr=2; Path=/')
      event.res.headers.set('x-mw', 'from-ssr')
      throw new Error('render failed')
    })

    const res = await app.request('/')

    expect(res.status).toBe(500)
    const responseHeaders = (capturedEvent?.context as { nuxt?: { '~response-headers'?: Headers } })?.nuxt?.['~response-headers']
    expect(responseHeaders).toBeInstanceOf(Headers)
    expect(responseHeaders!.getSetCookie()).toEqual(['mw=1; Path=/', 'ssr=2; Path=/'])
    expect(responseHeaders!.get('x-mw')).toBe('from-ssr')
  })

  it('supports direct .fetch() calls and propagates errors without swallowing them', async () => {
    const res = await rendererHandler.fetch(new Request('http://localhost/'))
    expect(res.status).toBe(200)

    const boom = new Error('boom')
    renderMock.mockRejectedValueOnce(boom)
    await expect(rendererHandler.fetch(new Request('http://localhost/'))).rejects.toBe(boom)
  })

  it('forwards the render event and its context and app instance', async () => {
    const app = new H3()
    app.use((event) => {
      event.context.fromMiddleware = true
    })
    app.get('/**', toEventHandler(rendererHandler)!)

    let receivedEvent: RendererEvent | undefined
    renderMock.mockImplementation((event) => {
      receivedEvent = event
      return buildResponse(event)
    })

    await app.request('/')

    expect(receivedEvent?.context.fromMiddleware).toBe(true)
    expect((receivedEvent as unknown as H3Event)?.app).toBe(app)
  })
})
