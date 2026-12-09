import { describe, expect, expectTypeOf, it, vi } from 'vitest'

import {
  createError,
  defineEventHandler,
  deleteCookie,
  getCookie,
  getQuery,
  getRequestHeader,
  getRequestHeaders,
  getRequestHost,
  getRequestIP,
  getRequestProtocol,
  getRequestURL,
  getRouterParam,
  getRouterParams,
  isNuxtError,
  parseCookies,
  readBody,
  readValidatedBody,
  sendRedirect,
  setCookie,
  setResponseStatus,
} from '../src/server/index'
import type { NuxtErrorLike, RequestEvent } from '../src/server/index'

function event (request: Request): RequestEvent {
  return {
    req: request,
    url: new URL(request.url),
    res: { headers: new Headers() },
    context: {},
  }
}

function response (event: RequestEvent) {
  return event.res
}

describe('`defineEventHandler`', () => {
  it('preserves the return type, which the generated route typings read', () => {
    const handler = defineEventHandler(() => ({ hello: 'world' }))
    expectTypeOf(handler).returns.toEqualTypeOf<{ hello: string }>()
  })

  it('contextually types the event it hands the handler', () => {
    defineEventHandler((event) => {
      expectTypeOf(event).toEqualTypeOf<RequestEvent>()
      return null
    })
  })
})

describe('request', () => {
  it('reads the request URL', () => {
    expect(getRequestURL(event(new Request('https://nuxt.com/api/hello?a=1'))).pathname).toBe('/api/hello')
  })

  it('falls back to the request when the runtime has not parsed the URL', () => {
    const e = { req: new Request('https://nuxt.com/api/hello?a=1') }
    expect(getRequestURL(e).pathname).toBe('/api/hello')
    expect(getQuery(e)).toEqual({ a: '1' })
  })

  it('reads a request header case-insensitively, or `undefined`', () => {
    const e = event(new Request('https://nuxt.com/', { headers: { 'X-Custom': 'value' } }))
    expect(getRequestHeader(e, 'x-custom')).toBe('value')
    expect(getRequestHeader(e, 'X-Custom')).toBe('value')
    expect(getRequestHeader(e, 'x-missing')).toBeUndefined()
  })

  it('reads every request header, keyed by lowercased name', () => {
    const e = event(new Request('https://nuxt.com/', { headers: { 'X-Custom': 'value' } }))
    expect(getRequestHeaders(e)).toMatchObject({ 'x-custom': 'value' })
  })

  it('parses the query, resolving a repeated parameter to an array', () => {
    const e = event(new Request('https://nuxt.com/?name=nuxt&tag=a&tag=b'))
    expect(getQuery(e)).toEqual({ name: 'nuxt', tag: ['a', 'b'] })
  })
})

describe('forwarded headers', () => {
  const forwarded = () => event(new Request('http://internal:3000/api?a=1', { headers: { 'host': 'internal:3000', 'x-forwarded-host': 'nuxt.com, proxy', 'x-forwarded-proto': 'https, http' } }))

  it('trusts no forwarded header by default', () => {
    const e = forwarded()
    expect(getRequestURL(e).href).toBe('http://internal:3000/api?a=1')
    expect(getRequestHost(e)).toBe('internal:3000')
    expect(getRequestProtocol(e)).toBe('http')
  })

  it('reads the first forwarded host and protocol when opted in', () => {
    const e = forwarded()
    expect(getRequestURL(e, { xForwardedHost: true, xForwardedProto: true }).href).toBe('https://nuxt.com/api?a=1')
    expect(getRequestHost(e, { xForwardedHost: true })).toBe('nuxt.com')
    expect(getRequestProtocol(e, { xForwardedProto: true })).toBe('https')
  })

  it('falls back to the host of the request URL when there is no `Host` header', () => {
    const e = event(new Request('http://internal:3000/api?a=1'))
    expect(getRequestHost(e)).toBe('internal:3000')
  })

  it('falls back to the host of the event URL, which is not a forwarded host', () => {
    const e = event(new Request('http://internal:3000/api?a=1'))
    e.url = new URL('http://public.example/api?a=1')

    expect(getRequestHost(e)).toBe('public.example')
    expect(getRequestURL(e, { xForwardedHost: true }).href).toBe('http://public.example/api?a=1')
  })

  it('ignores a forwarded protocol other than http or https', () => {
    const e = event(new Request('http://nuxt.com/', { headers: { 'x-forwarded-proto': 'javascript' } }))
    expect(getRequestProtocol(e, { xForwardedProto: true })).toBe('http')
  })

  it('leaves the URL on the event untouched', () => {
    const e = forwarded()
    getRequestURL(e, { xForwardedHost: true, xForwardedProto: true }).pathname = '/changed'
    expect(e.url.href).toBe('http://internal:3000/api?a=1')
  })
})

describe('router params', () => {
  function routed (params?: Record<string, string | undefined>): RequestEvent {
    const e = event(new Request('https://nuxt.com/'))
    return { ...e, context: { params } }
  }

  it('reads the params the server builder matched, still encoded', () => {
    const e = routed({ id: 'a%20b' })
    expect(getRouterParams(e)).toEqual({ id: 'a%20b' })
    expect(getRouterParam(e, 'id')).toBe('a%20b')
    expect(getRouterParam(e, 'missing')).toBeUndefined()
  })

  it('reads no params for a route without any', () => {
    expect(getRouterParams(routed())).toEqual({})
  })

  it('decodes on request, keeping encoded path separators', () => {
    const e = routed({ path: 'a%20b%2Fc%5Cd%252Fe', name: 'caf%C3%A9' })
    expect(getRouterParam(e, 'path', { decode: true })).toBe('a b%2Fc%5Cd%252Fe')
    expect(getRouterParams(e, { decode: true })).toEqual({ path: 'a b%2Fc%5Cd%252Fe', name: 'café' })
  })
})

describe('`getRequestIP`', () => {
  const forwarded = () => new Request('https://nuxt.com/', { headers: { 'x-forwarded-for': ' 203.0.113.1 , 10.0.0.1' } })

  it('trusts no forwarded header by default', () => {
    expect(getRequestIP(event(forwarded()))).toBeUndefined()
  })

  it('reads the first forwarded hop when opted in', () => {
    expect(getRequestIP(event(forwarded()), { xForwardedFor: true })).toBe('203.0.113.1')
  })

  it('reads the address the runtime reports for the connection', () => {
    const request = Object.assign(forwarded(), { ip: '198.51.100.7' })
    expect(getRequestIP(event(request))).toBe('198.51.100.7')
    expect(getRequestIP(event(new Request('https://nuxt.com/')), { xForwardedFor: true })).toBeUndefined()
  })
})

describe('`readBody`', () => {
  function post (body: BodyInit, contentType?: string) {
    return event(new Request('https://nuxt.com/', {
      method: 'POST',
      body,
      headers: contentType ? { 'content-type': contentType } : undefined,
    }))
  }

  it.for([
    ['application/json'],
    ['application/json; charset=utf-8'],
    ['application/merge-patch+json'],
    ['application/problem+json; charset=utf-8'],
    // h3 parses an unrecognised type as JSON rather than sniffing it
    ['text/plain'],
    ['application/jsonp'],
    ['application/x-www-form-urlencoded+json'],
    ['multipart/form-data+json'],
    [undefined],
  ] as const)('parses a JSON body sent as %s', async ([contentType]) => {
    await expect(readBody(post(JSON.stringify({ name: 'nuxt' }), contentType))).resolves.toEqual({ name: 'nuxt' })
  })

  it('parses a URL-encoded body into its fields, collecting a repeated field', async () => {
    const body = 'name=nuxt&tag=a&tag=b'
    await expect(readBody(post(body, 'application/x-www-form-urlencoded'))).resolves.toEqual({ name: 'nuxt', tag: ['a', 'b'] })
    await expect(readBody(post(body, 'application/x-www-form-urlencoded; charset=utf-8'))).resolves.toEqual({ name: 'nuxt', tag: ['a', 'b'] })
    await expect(readBody(post(body, ' Application/X-WWW-Form-Urlencoded ; charset=utf-8'))).resolves.toEqual({ name: 'nuxt', tag: ['a', 'b'] })
  })

  it('reads an empty body as undefined', async () => {
    await expect(readBody(post('', 'application/json'))).resolves.toBeUndefined()
  })

  it('rejects a body that is not valid JSON with a 400', async () => {
    await expect(readBody(post('not json', 'text/plain'))).rejects.toMatchObject({ status: 400, statusText: 'Bad Request' })
  })

  it('rejects a multipart body with a 415 and leaves it unread for `event.req.formData()`', async () => {
    const form = new FormData()
    form.append('name', 'nuxt')
    const e = post(form)

    await expect(readBody(e)).rejects.toMatchObject({ status: 415, statusText: 'Unsupported Media Type', message: 'Multipart bodies are not supported' })
    expect((await e.req.formData()).get('name')).toBe('nuxt')
  })

  it('matches `multipart/form-data` case-insensitively and ignores surrounding whitespace', async () => {
    await expect(readBody(post('body', ' Multipart/Form-Data ; boundary=abc'))).rejects.toMatchObject({
      status: 415,
      statusText: 'Unsupported Media Type',
      message: 'Multipart bodies are not supported',
    })
  })

  it('rejects a multipart body with a 415 in `readValidatedBody` without invoking the validator', async () => {
    const form = new FormData()
    form.append('name', 'nuxt')
    const e = post(form)
    const validate = vi.fn(() => true)

    await expect(readValidatedBody(e, validate)).rejects.toMatchObject({ status: 415, statusText: 'Unsupported Media Type', message: 'Multipart bodies are not supported' })
    expect(validate).not.toHaveBeenCalled()
    expect((await e.req.formData()).get('name')).toBe('nuxt')
  })
})

describe('response', () => {
  it('sets the status and reason phrase', () => {
    const e = event(new Request('https://nuxt.com/'))
    setResponseStatus(e, 201)
    expect(response(e).status).toBe(201)
    expect(response(e).statusText).toBeUndefined()

    setResponseStatus(e, 418, 'Teapot')
    expect(response(e)).toMatchObject({ status: 418, statusText: 'Teapot' })
  })
})

describe('cookies', () => {
  it('reads a cookie sent with the request, or `undefined`', () => {
    const e = event(new Request('https://nuxt.com/', { headers: { cookie: 'a=1; b=2' } }))
    expect(getCookie(e, 'b')).toBe('2')
    expect(getCookie(e, 'c')).toBeUndefined()
  })

  it('reads every cookie sent with the request', () => {
    expect(parseCookies(event(new Request('https://nuxt.com/', { headers: { cookie: 'a=1; b=%20' } })))).toEqual({ a: '1', b: ' ' })
    expect(parseCookies(event(new Request('https://nuxt.com/')))).toEqual({})
  })

  it('reads no cookie from a request that sent none', () => {
    expect(getCookie(event(new Request('https://nuxt.com/')), 'a')).toBeUndefined()
  })

  it('sets several cookies on one response', () => {
    const e = event(new Request('https://nuxt.com/'))
    setCookie(e, 'a', '1')
    setCookie(e, 'b', '2', { httpOnly: true })
    expect(response(e).headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/; HttpOnly'])
  })

  it('expires a cookie for the path and domain it was set with', () => {
    const e = event(new Request('https://nuxt.com/'))
    deleteCookie(e, 'a', { path: '/admin' })
    expect(response(e).headers.getSetCookie()).toEqual(['a=; Max-Age=0; Path=/admin'])
  })
})

describe('`sendRedirect`', () => {
  it('sets the status and location, and returns a body that follows it', () => {
    const e = event(new Request('https://nuxt.com/'))
    expect(sendRedirect(e, '/login')).toContain('url=/login')
    expect(response(e).status).toBe(302)
    expect(response(e).headers.get('location')).toBe('/login')

    sendRedirect(e, '/login', 301)
    expect(response(e).status).toBe(301)
  })

  it('encodes a location that would otherwise break out of the meta tag', () => {
    const e = event(new Request('https://nuxt.com/'))
    const body = sendRedirect(e, '/login?next="><script>alert(1)</script>')
    expect(body).not.toContain('<script>')
    expect(response(e).headers.get('location')).toBe('/login?next="><script>alert(1)</script>')
  })
})

describe('errors', () => {
  it('constructs an error the server runtime recognises as its own', () => {
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const error = createError({ status: 404, statusMessage: 'Not Found' })
    expect((error.constructor as { __h3_error__?: boolean }).__h3_error__).toBe(true)
    expect(error).toMatchObject({ status: 404, statusText: 'Not Found' })
  })

  it('recognises its own error', () => {
    expect(isNuxtError(createError('oops'))).toBe(true)
  })

  it('recognises an error thrown by the server runtime, which carries no Nuxt signature', () => {
    class HTTPError extends Error {
      override get name () { return 'HTTPError' }
      status = 418
    }
    expect(isNuxtError(new HTTPError('teapot'))).toBe(true)

    // h3 v1 marks its errors on the constructor and leaves `name` alone
    class H3Error extends Error {
      static __h3_error__ = true
      status = 418
    }
    expect(isNuxtError(new H3Error('teapot'))).toBe(true)
  })

  it('rejects anything that does not carry the shape it narrows to', () => {
    expect(isNuxtError(new Error('oops'))).toBe(false)
    expect(isNuxtError(undefined)).toBe(false)
    expect(isNuxtError('oops')).toBe(false)
    // marked, but not an `Error`, so `message` and `stack` are not there to read
    expect(isNuxtError({ __nuxt_error: true, status: 404 })).toBe(false)
    expect(isNuxtError({ status: 404 })).toBe(false)
    // marked, but with no status to branch on
    expect(isNuxtError(Object.assign(new Error('oops'), { __nuxt_error: true }))).toBe(false)
    expect(isNuxtError(Object.assign(new Error('oops'), { __nuxt_error: true, status: '404' }))).toBe(false)
    // the marker is only a marker when it is set
    expect(isNuxtError(Object.assign(new Error('oops'), { __nuxt_error: false, status: 404 }))).toBe(false)
  })

  it('narrows to the shape both its own and the runtime\'s errors have', () => {
    const error: unknown = createError('oops')
    if (isNuxtError<{ id: string }>(error)) {
      expectTypeOf(error).toExtend<NuxtErrorLike<{ id: string }>>()
      expectTypeOf(error.status).toEqualTypeOf<number>()
      expectTypeOf(error.data).toEqualTypeOf<{ id: string } | undefined>()
    }
  })
})

describe('the event the surface is typed against', () => {
  it('is the web-standard event, never a runtime\'s own, and only the part each helper reads', () => {
    expectTypeOf<Parameters<typeof getRequestURL>[0]>().toEqualTypeOf<Pick<RequestEvent, 'req'> & { url?: URL }>()
    expectTypeOf<Parameters<typeof getCookie>[0]>().toEqualTypeOf<Pick<RequestEvent, 'req'>>()
    expectTypeOf<Parameters<typeof readBody>[0]>().toEqualTypeOf<Pick<RequestEvent, 'req'>>()
    expectTypeOf<Parameters<typeof setResponseStatus>[0]>().toEqualTypeOf<Pick<RequestEvent, 'res'>>()
  })

  it('describes the request, its URL and the response, and nothing a runtime adds', () => {
    expectTypeOf<RequestEvent['req']>().toEqualTypeOf<Request>()
    expectTypeOf<RequestEvent['url']>().toEqualTypeOf<URL>()
    expectTypeOf<RequestEvent['res']['headers']>().toEqualTypeOf<Headers>()
    expectTypeOf<RequestEvent['context']>().toExtend<Record<string, unknown>>()
    expectTypeOf<RequestEvent>().not.toHaveProperty('node')
    expectTypeOf<RequestEvent>().not.toHaveProperty('waitUntil')
  })
})
