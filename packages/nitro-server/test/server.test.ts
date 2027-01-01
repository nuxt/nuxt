import { describe, expect, it } from 'vitest'
import { resolve } from 'pathe'
import { resolveModuleExportNames } from '@nuxt/kit/internal'
import { H3Event } from 'nitro/h3'
import * as h3 from 'nitro/h3'
import * as shipped from 'nuxt/server'
import type { RequestEvent } from 'nuxt/server'
import { captureConsole, withDiagnostics } from '../../../test/capture-console.ts'

const delegatePath = resolve(import.meta.dirname, '../src/runtime/server.ts')

describe('the h3-backed `nuxt/server` implementations', () => {
  it('exports every name the portable surface does', async () => {
    const [surface, delegate] = await Promise.all([
      resolveModuleExportNames('nuxt/server', { url: import.meta.url }),
      resolveModuleExportNames(delegatePath, { url: import.meta.url, extensions: ['.ts'] }),
    ])

    expect(surface.length).toBeGreaterThan(0)
    expect(surface.filter(name => !delegate.includes(name))).toEqual([])
  })
})

/**
 * The shipped implementations and h3's have to agree, or a handler behaves differently
 * depending on which server builder the application configured.
 */
describe('parity between the shipped implementations and h3', () => {
  function events (request: Request) {
    const fallback: RequestEvent = {
      req: request.clone(),
      url: new URL(request.url),
      res: { headers: new Headers() },
      context: {},
    }

    return { fallback, h3: new H3Event(request) satisfies RequestEvent }
  }

  async function compare<T> (request: Request, read: (api: typeof shipped, event: RequestEvent) => T | Promise<T>) {
    const { fallback, h3: h3Event } = events(request)
    const settle = async (run: () => T | Promise<T>) => {
      try {
        return { value: await run() }
      } catch (error) {
        return { error: { status: (error as { status?: number }).status } }
      }
    }
    return {
      shipped: await settle(() => read(shipped, fallback)),
      h3: await settle(() => read(h3 as unknown as typeof shipped, h3Event)),
    }
  }

  const post = (body: BodyInit, contentType?: string) => new Request('https://nuxt.com/api', {
    method: 'POST',
    body,
    headers: contentType ? { 'content-type': contentType } : undefined,
  })

  it.for([
    ['a JSON body', post(JSON.stringify({ name: 'nuxt' }), 'application/json')],
    ['a JSON body with charset', post(JSON.stringify({ name: 'nuxt' }), 'application/json; charset=utf-8')],
    ['a suffixed JSON media type', post(JSON.stringify({ ok: true }), 'application/problem+json; charset=utf-8')],
    ['a JSON body with no content type', post(JSON.stringify({ name: 'nuxt' }))],
    ['a URL-encoded body', post('name=nuxt&tag=a&tag=b', 'application/x-www-form-urlencoded')],
    ['an empty body', post('', 'application/json')],
    ['a body that is not JSON', post('not json', 'text/plain')],
  ] as const)('reads %s the same way', async ([, request]) => {
    const { shipped, h3 } = await compare(request, (api, event) => api.readBody(event))
    expect(shipped).toEqual(h3)
  })

  it.for([
    ['no query', 'https://nuxt.com/api'],
    ['one parameter', 'https://nuxt.com/api?name=nuxt'],
    ['a repeated parameter', 'https://nuxt.com/api?tag=a&tag=b'],
    ['an empty value', 'https://nuxt.com/api?name='],
  ] as const)('reads %s the same way', async ([, url]) => {
    const { shipped, h3 } = await compare(new Request(url), (api, event) => api.getQuery(event))
    expect(shipped).toEqual(h3)
  })

  it('reads cookies the same way', async () => {
    const request = new Request('https://nuxt.com/api', { headers: { cookie: 'a=1; b=2' } })
    const { shipped, h3 } = await compare(request, (api, event) => [api.getCookie(event, 'a'), api.getCookie(event, 'missing')])
    expect(shipped).toEqual(h3)
  })

  it.for([
    ['a cookie', (api: typeof shipped, event: RequestEvent) => api.setCookie(event, 'a', '1')],
    ['a cookie with options', (api: typeof shipped, event: RequestEvent) => api.setCookie(event, 'a', '1', { httpOnly: true, path: '/admin' })],
    ['an expired cookie', (api: typeof shipped, event: RequestEvent) => api.deleteCookie(event, 'a')],
    ['an expired cookie with a path', (api: typeof shipped, event: RequestEvent) => api.deleteCookie(event, 'a', { path: '/admin' })],
  ] as const)('writes %s the same way', ([, write]) => {
    const { fallback, h3: h3Event } = events(new Request('https://nuxt.com/api'))
    write(shipped, fallback)
    write(h3 as unknown as typeof shipped, h3Event)

    expect(fallback.res.headers.getSetCookie()).toEqual(h3Event.res.headers.getSetCookie())
  })

  it('reads the request URL the same way', async () => {
    const { shipped, h3 } = await compare(new Request('https://nuxt.com/api?a=1#hash'), (api, event) => api.getRequestURL(event).href)
    expect(shipped).toEqual(h3)
  })

  it.for([
    ['no params', undefined],
    ['encoded params', { id: 'a%20b', path: 'x%2Fy%5Cz%252Fw' }],
  ] as const)('reads %s the same way', ([, params]) => {
    const { fallback, h3: h3Event } = events(new Request('https://nuxt.com/api'))
    fallback.context.params = params
    h3Event.context.params = params
    for (const decode of [false, true]) {
      expect(shipped.getRouterParams(fallback, { decode })).toEqual(h3.getRouterParams(h3Event, { decode }))
      expect(shipped.getRouterParam(fallback, 'id', { decode })).toEqual(h3.getRouterParam(h3Event, 'id', { decode }))
    }
  })

  it.for([
    ['no header', {}],
    ['forwarded headers', { 'host': 'internal:3000', 'x-forwarded-host': ' nuxt.com:8443 , proxy', 'x-forwarded-proto': 'https, http' }],
    ['an unsupported forwarded protocol', { 'x-forwarded-proto': 'ftp' }],
    ['a forwarded IPv6 host', { 'x-forwarded-host': '[::1]:99999' }],
  ] as const)('reads the host, protocol and URL from %s the same way', async ([, headers]) => {
    for (const trust of [false, true]) {
      const options = { xForwardedHost: trust, xForwardedProto: trust }
      const { shipped: a, h3: b } = await compare(new Request('http://internal:3000/api?a=1', { headers }), (api, event) => [api.getRequestURL(event, options).href, api.getRequestHost(event, options), api.getRequestProtocol(event, options)])
      expect(a).toEqual(b)
    }
  })

  it('parses every cookie the same way', async () => {
    const { shipped: a, h3: b } = await compare(new Request('https://nuxt.com/', { headers: { cookie: 'a=1; b=%20; a=2' } }), (api, event) => api.parseCookies(event))
    expect(a).toEqual(b)
  })

  it.for([
    ['no header', {}],
    ['a forwarded chain', { 'x-forwarded-for': ' 203.0.113.1 , 10.0.0.1' }],
    ['an empty forwarded header', { 'x-forwarded-for': ' ' }],
  ] as const)('reads the client IP from %s the same way', async ([, headers]) => {
    for (const xForwardedFor of [false, true]) {
      const { shipped: a, h3: b } = await compare(new Request('https://nuxt.com/api', { headers }), (api, event) => api.getRequestIP(event, { xForwardedFor }))
      expect(a).toEqual(b)
    }
  })

  const schema = {
    '~standard': {
      version: 1 as const,
      vendor: 'test',
      validate: (value: unknown) => (value as { name?: unknown })?.name === 'nuxt' ? { value: { ok: true } } : { issues: [{ message: 'no', path: ['name'] }] },
    },
  }

  it.for<[string, unknown, Record<string, string>]>([
    ['a schema accepting', schema, { name: 'nuxt' }],
    ['a schema refusing', schema, { name: 'vue' }],
    ['a function returning a value', () => ({ ok: 1 }), {}],
    ['a function returning `true`', () => true, { name: 'nuxt' }],
    ['a function refusing', () => false, {}],
    ['a function throwing', () => { throw new Error('bad') }, {}],
  ])('validates a body with %s the same way', async ([, validate, body]) => {
    const settle = (promise: Promise<unknown>) => promise.then(value => ({ value }), (error: any) => ({ error: { status: error.status, statusText: error.statusText, message: error.message, data: error.data } }))
    const { fallback, h3: h3Event } = events(post(JSON.stringify(body), 'application/json'))
    expect(await settle(shipped.readValidatedBody(fallback, validate as never)))
      .toEqual(await settle(h3.readValidatedBody(h3Event, validate as never)))

    const query = events(new Request(`https://nuxt.com/api?${new URLSearchParams(body as Record<string, string>)}`))
    expect(await settle(shipped.getValidatedQuery(query.fallback, validate as never)))
      .toEqual(await settle(h3.getValidatedQuery(query.h3, validate as never)))
  })

  const origin = 'https://nuxt.com'
  const preflight = { origin, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'x-custom' }

  it.for([
    ['defaults on a request', 'GET', { origin }, undefined],
    ['defaults on a preflight', 'OPTIONS', preflight, undefined],
    ['an allowed origin with credentials', 'GET', { origin }, { origin: [origin], credentials: true }],
    ['a refused origin', 'GET', { origin: 'https://evil.test' }, { origin: [/^https:\/\/nuxt\.com$/] }],
    ['a missing origin', 'GET', {}, { origin: () => true }],
    ['a credentialed preflight', 'OPTIONS', preflight, { origin: [origin], credentials: true, maxAge: '600', preflight: { statusCode: 200 } }],
    ['an explicit preflight', 'OPTIONS', preflight, { origin: [origin], methods: ['GET', 'PUT'], allowHeaders: ['x-custom'], exposeHeaders: ['x-exposed'] }],
    ['an OPTIONS request that is not a preflight', 'OPTIONS', { origin }, undefined],
  ] as const)('applies CORS for %s the same way', ([name, method, headers, options]) => {
    const logs = captureConsole()
    try {
      const { fallback, h3: h3Event } = events(new Request('https://nuxt.com/api', { method, headers }))
      const a = shipped.handleCors(fallback, options as never)
      const b = h3.handleCors(h3Event, (options ?? {}) as never)
      expect(a && a.status).toEqual(b && b.status)
      expect([...fallback.res.headers]).toEqual([...h3Event.res.headers])
    } finally {
      logs.restore()
    }
    if (name === 'an allowed origin with credentials') {
      logs.expectOnly([/^\[h3\] CORS:/])
    } else {
      logs.expectNoLogs()
    }
  })

  it.for([
    ['an h3 error', () => new h3.HTTPError({ status: 404 })],
    ['a Nuxt error', () => shipped.createError({ status: 404 })],
    ['a plain error', () => new Error('oops')],
  ] as const)('recognises %s the same way h3 does', ([, construct]) => {
    expect(shipped.isNuxtError(construct())).toBe(h3.HTTPError.isError(construct()))
  })
})

describe('defineHandler given an h3 handler object', () => {
  it('throws NUXT_E8016 pointing to `nitro/h3`', async () => {
    const delegate = await import('../src/runtime/server')
    const input = { middleware: [], handler: () => 'ok' }
    const diagnostic = {
      code: 'NUXT_E8016',
      message: expect.stringContaining('received `object`'),
      fix: expect.stringMatching(/import `defineHandler` from `nitro\/h3`.*`onRequest` or `onBeforeResponse`/),
    }
    withDiagnostics(() => {
      expect(() => delegate.defineHandler(input as never)).toThrow(expect.objectContaining(diagnostic))
      expect(() => delegate.defineEventHandler(input as never)).toThrow(expect.objectContaining(diagnostic))
    }, ['NUXT_E8016', 'NUXT_E8016'])
  })
})

describe('session helpers given an h3 v1 event', () => {
  it('throws NUXT_E8012 naming the helper', async () => {
    const delegate = await import('../src/runtime/server')
    const e = { node: { req: {}, res: {} }, context: {} }
    withDiagnostics(() => {
      expect(() => delegate.useSession(e as never, { password: 'x'.repeat(32) })).toThrow(/NUXT_E8012.*useSession.*import `defineHandler` from `nuxt\/server`/is)
      expect(() => delegate.clearSession(e as never, { password: 'x'.repeat(32) })).toThrow(expect.objectContaining({ status: 500 }))
    }, ['NUXT_E8012', 'NUXT_E8012'])
  })

  it('round-trips a session over the event h3 hands a handler', async () => {
    const delegate = await import('../src/runtime/server')
    const config = { password: 'x'.repeat(32) }
    const first = new H3Event(new Request('http://127.0.0.1/'))
    await delegate.updateSession(first, config, { visits: 1 })
    const cookie = first.res.headers.getSetCookie()[0]!.split(';')[0]!

    const second = new H3Event(new Request('http://127.0.0.1/', { headers: { cookie } }))
    await expect(delegate.getSession(second, config)).resolves.toMatchObject({ data: { visits: 1 } })
  })

  it('stores the query and cookies h3 parses', async () => {
    const delegate = await import('../src/runtime/server')
    const config = { password: 'x'.repeat(32) }
    const e = new H3Event(new Request('http://127.0.0.1/?user=daniel', { headers: { cookie: 'theme=dark' } }))

    await delegate.updateSession(e, config, delegate.getQuery<Record<string, string>>(e))
    await delegate.updateSession(e, config, delegate.parseCookies(e))

    const cookie = e.res.headers.getSetCookie()[0]!.split(';')[0]!
    const next = new H3Event(new Request('http://127.0.0.1/', { headers: { cookie } }))
    expect((await delegate.getSession(next, config)).data).toEqual({ user: 'daniel', theme: 'dark' })
  })

  it.each([
    ['no-store', 'no-store'],
    ['public, max-age=60', 'public, max-age=60'],
    [undefined, 'private'],
  ])('sends `cache-control` %s of a returned `Response` as %s', async (own, sent) => {
    const delegate = await import('../src/runtime/server')
    const app = new h3.H3()
    app.get('/', delegate.defineHandler(async (event) => {
      await delegate.getSession(event, { password: 'x'.repeat(32) })
      return new Response('ok', { status: 403, headers: own ? { 'cache-control': own } : {} })
    }) as never)

    const response = await app.request('/')
    expect(response.headers.get('cache-control')).toBe(sent)
    expect(response.headers.get('vary')).toBe('cookie')
  })

  it('lets a render replace the session cookie that middleware set, also on an error response', async () => {
    const delegate = await import('../src/runtime/server')
    const { createEvent } = await import('../src/runtime/utils/base')
    const config = { password: 'x'.repeat(32) }
    const app = new h3.H3()
    app.use(async (event) => { await delegate.updateSession(event as never, config, { user: 'daniel' }) })
    app.get('/', async (event) => {
      const render = createEvent(event.req as never, event)
      await delegate.clearSession(render as never, config)
      return new Response('denied', { status: 403, headers: render.res.headers })
    })

    const response = await app.request('/')
    expect(response.status).toBe(403)
    expect(response.headers.getSetCookie()).toEqual([expect.stringMatching(/^nuxt-session=;.*Max-Age=0/)])
  })

  it('sends the session cookie and `vary` when the handler throws after writing the session', async () => {
    const delegate = await import('../src/runtime/server')
    const config = { password: 'x'.repeat(32) }
    const app = new h3.H3()
    app.get('/login', delegate.defineHandler(async (event) => {
      await delegate.updateSession(event, config, { attempts: 1 })
      throw new h3.HTTPError({ status: 401 })
    }) as never)
    app.get('/logout', delegate.defineHandler(async (event) => {
      await delegate.clearSession(event, config)
      throw new h3.HTTPError({ status: 403 })
    }) as never)

    const failed = await app.request('/login')
    expect(failed.status).toBe(401)
    expect(failed.headers.get('vary')).toBe('cookie')
    expect(failed.headers.getSetCookie()).toEqual([expect.stringMatching(/^nuxt-session=Fe26\.3\*/)])

    const cookie = failed.headers.getSetCookie()[0]!.split(';')[0]!
    const cleared = await app.request('/logout', { headers: { cookie } })
    expect(cleared.status).toBe(403)
    expect(cleared.headers.getSetCookie()).toEqual([expect.stringMatching(/^nuxt-session=;.*Max-Age=0/)])
  })
})
