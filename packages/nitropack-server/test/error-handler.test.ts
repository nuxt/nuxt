import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { createError, createEvent } from 'h3'

const localFetch = vi.hoisted(() => vi.fn())
const observeDevError = vi.hoisted(() => vi.fn())
const serializeErrorCause = vi.hoisted(() => vi.fn())
const flags = vi.hoisted(() => ({ inlineErrors: false }))
const config = vi.hoisted(() => ({ app: { baseURL: '/' } }))
const rule = vi.hoisted(() => ({ headers: undefined as Record<string, string> | undefined }))

vi.mock('#internal/nuxt/runtime-config-schema', () => ({ buildTimeValues: {} }))
vi.mock('nitropack/runtime', () => ({
  useNitroApp: () => ({ localFetch }),
  useRuntimeConfig: () => config,
}))
vi.mock('#internal/nuxt/error-channel', () => ({
  observeDevError,
  serializeErrorCause,
}))
vi.mock('nuxt/internal/renderer-config', () => ({
  get NUXT_INLINE_ERROR_RENDERING () {
    return flags.inlineErrors
  },
}))
vi.mock('../src/runtime/utils/route-rules', () => ({
  getRouteRules: () => ({ headers: rule.headers }),
}))
vi.mock('h3', async importOriginal => ({
  ...await importOriginal<typeof import('h3')>(),
  send: (_event: unknown, body: string) => body,
}))

const { default: errorHandler } = await import('../src/runtime/handlers/error.ts')
const { SSR_ERROR_PARAM, decodeSSRError } = await import('nuxt/internal/renderer/error')
const { SESSIONS } = await import('nuxt/internal/renderer/headers')

function handle (error: Error, accept: string, defaults: { status?: number, statusText?: string, body?: unknown, headers?: Record<string, string> } = {}, path = '/unknown', session = false) {
  const req = new IncomingMessage(new Socket())
  req.method = 'GET'
  req.url = path
  req.headers = { host: 'localhost', accept }
  const res = new ServerResponse(req)
  const event = createEvent(req, res)
  if (session) {
    Object.assign(event, { [SESSIONS]: {} })
  }
  const body = errorHandler(error as any, event, {
    defaultHandler: () => Promise.resolve({
      status: defaults.status ?? 404,
      statusText: defaults.statusText ?? 'Not Found',
      body: defaults.body ?? {},
      headers: defaults.headers ?? {},
    }),
  } as any) as Promise<unknown>
  return { res, body }
}

beforeEach(() => {
  flags.inlineErrors = false
  config.app.baseURL = '/'
  rule.headers = undefined
  localFetch.mockReset()
  localFetch.mockResolvedValue(new Response('<html></html>'))
  observeDevError.mockReset()
  observeDevError.mockResolvedValue(undefined)
  serializeErrorCause.mockReset()
})

describe('error handler rendering the error page', () => {
  function renderedRequest () {
    const [url, init] = localFetch.mock.lastCall!
    return { payload: decodeSSRError(new URL(url, 'http://localhost').searchParams.get(SSR_ERROR_PARAM) ?? undefined), context: init.context }
  }

  it('passes the error to `/__nuxt_error` in the query', async () => {
    const error = Object.assign(createError({ statusCode: 500, statusMessage: 'Server Error', message: 'boom' }), { fatal: true })
    await handle(error, 'text/html', { status: 500, statusText: 'Server Error', body: { url: 'http://localhost/boom?x=1', statusCode: 500 } }, '/boom').body

    expect(renderedRequest()).toMatchObject({
      payload: { url: 'http://localhost/boom?x=1', status: 500, message: 'boom', fatal: true },
      context: { nuxt: { '~rendering-error': true } },
    })
    expect(renderedRequest().context.nuxt).not.toHaveProperty('~error-cause')
  })

  it('passes the status of the response and the URL without the base URL', async () => {
    config.app.baseURL = '/base/'
    await handle(createError({ statusCode: 404 }), 'text/html', { status: 404, body: { url: 'http://localhost/base/missing?x=1#top', statusCode: 404 } }, '/base/missing').body

    expect(renderedRequest().payload).toMatchObject({ url: 'http://localhost/missing?x=1#top', status: 404 })
  })

  it('passes the serialised cause along in development', async () => {
    vi.stubGlobal('__TEST_DEV__', true)
    const cause = { message: 'root cause' }
    serializeErrorCause.mockReturnValue(cause)
    await handle(new Error('boom', { cause: new Error('root cause') }), 'text/html', { status: 500, statusText: 'Server Error', body: { url: 'http://localhost/boom' } }, '/boom').body

    expect(renderedRequest().context).toEqual({ nuxt: { '~rendering-error': true, '~error-cause': cause } })
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('error handler with inline error rendering', () => {
  it('returns JSON, even for a page request', async () => {
    flags.inlineErrors = true
    const { res, body } = handle(createError({ statusCode: 401 }), 'text/html', { status: 401, statusText: 'Unauthorized', body: { statusCode: 401 }, headers: { 'content-type': 'application/json' } }, '/admin')

    expect(JSON.parse(await body as string)).toEqual({ statusCode: 401, status: 401, statusText: 'Unauthorized', message: '' })
    expect(res.getHeader('vary')).toBeUndefined()
    expect(localFetch).not.toHaveBeenCalled()
  })
})

describe('error handler JSON body', () => {
  it('keeps the message and data of a fatal error the app raised, with its status under both names', async () => {
    flags.inlineErrors = true
    const error = Object.assign(createError({ statusCode: 422, statusMessage: 'Invalid', message: 'Invalid input', data: { field: 'name' } }), { fatal: true })
    const { body } = handle(error, 'application/json', { status: 422, statusText: 'Invalid', body: { error: true, statusCode: 422, statusMessage: 'Invalid', message: 'Server Error' } }, '/api/form')

    expect(JSON.parse(await body as string)).toEqual({ error: true, statusCode: 422, statusMessage: 'Invalid', status: 422, statusText: 'Invalid', message: 'Invalid input', data: { field: 'name' } })
  })

  it('keeps the masked message of an unhandled error', async () => {
    flags.inlineErrors = true
    const error = Object.assign(createError({ statusCode: 500, message: 'secret' }), { unhandled: true })
    const { body } = handle(error, 'application/json', { status: 500, statusText: 'Server Error', body: { error: true, statusCode: 500, message: 'Server Error' } }, '/api/form')

    expect(JSON.parse(await body as string)).toEqual({ error: true, statusCode: 500, status: 500, statusText: 'Server Error', message: 'Server Error' })
  })
})

describe('error handler headers', () => {
  it.each([[true, 'application/json'], [false, 'text/html']])('sends the headers of an error the app raised (inline error rendering: %s, accept: %s)', async (inline, accept) => {
    flags.inlineErrors = inline
    const headers = new Headers({ 'retry-after': '60' })
    headers.append('set-cookie', 'a=1')
    headers.append('set-cookie', 'b=2')
    const { res, body } = handle(Object.assign(createError({ statusCode: 429 }), { headers }), accept, { status: 429, body: { url: 'http://localhost/page' } }, '/page')
    await body

    expect(res.getHeader('retry-after')).toBe('60')
    expect(res.getHeader('set-cookie')).toEqual(['a=1', 'b=2'])
  })

  it('does not send the headers of an unhandled error', async () => {
    flags.inlineErrors = true
    const error = Object.assign(createError({ statusCode: 500 }), { unhandled: true, headers: { 'retry-after': '60' } })
    const { res, body } = handle(error, 'application/json', { status: 500, body: { url: 'http://localhost/page' } }, '/page')
    await body

    expect(res.getHeader('retry-after')).toBeUndefined()
  })
})

describe('error handler cache-control', () => {
  function respond (error: Error, accept: string, sent?: string, session = false) {
    localFetch.mockResolvedValue(new Response('<html></html>', { headers: { 'cache-control': 'no-cache' } }))
    const { res, body } = handle(error, accept, { status: 500, body: { url: 'http://localhost/page' }, headers: { 'cache-control': 'no-cache' } }, '/page', session)
    if (sent) {
      res.setHeader('cache-control', sent)
    }
    return body.then(() => res.getHeader('cache-control'))
  }

  it.each([true, false])('keeps a `no-store` route rule on an error (inline error rendering: %s)', async (inline) => {
    flags.inlineErrors = inline
    rule.headers = { 'cache-control': 'no-store' }

    expect(await respond(new Error('boom'), 'application/json', 'no-store')).toBe('no-store')
    expect(await respond(new Error('boom'), 'text/html', 'no-store')).toBe('no-store')
  })

  it('replaces a cacheable route rule, or none, with `no-cache`', async () => {
    flags.inlineErrors = true
    expect(await respond(new Error('boom'), 'application/json')).toBe('no-cache')
    rule.headers = { 'cache-control': 'public, max-age=60' }
    expect(await respond(new Error('boom'), 'application/json', 'public, max-age=60')).toBe('no-cache')
  })

  it('sends the `cache-control` of the error, or one a handler set that a shared cache cannot reuse', async () => {
    flags.inlineErrors = true
    rule.headers = { 'cache-control': 'public, max-age=60' }
    const error = Object.assign(createError({ statusCode: 404 }), { headers: { 'cache-control': 'public, max-age=30' } })

    expect(await respond(error, 'application/json', 'public, max-age=60')).toBe('public, max-age=30')
    expect(await respond(error, 'application/json', 'private')).toBe('public, max-age=30')
    expect(await respond(error, 'application/json', 'private', true)).toBe('private, max-age=30')
    expect(await respond(error, 'text/html', 'private', true)).toBe('private, max-age=30')
    expect(await respond(error, 'application/json', 'no-store', true)).toBe('no-store')
    expect(await respond(new Error('boom'), 'application/json', 'private, max-age=5')).toBe('private, max-age=5')
    expect(await respond(new Error('boom'), 'application/json', 'public, max-age=5')).toBe('no-cache')
  })

  it('sends the `cache-control` of the error page when neither the response nor its route rule has one', async () => {
    const page = async (pageCacheControl: string) => {
      localFetch.mockResolvedValue(new Response('<html></html>', { headers: { 'cache-control': pageCacheControl } }))
      const { res, body } = handle(new Error('boom'), 'text/html', { status: 500, body: { url: 'http://localhost/page' } }, '/page')
      await body
      return res.getHeader('cache-control')
    }

    expect(await page('private, no-store')).toBe('private, no-store')
    expect(await page('public, max-age=60')).toBe('no-cache')

    rule.headers = { 'cache-control': 'no-store' }
    expect(await page('no-cache')).toBe('no-store')
  })

  it('sends the CSP of the rendered page, which allows its scripts, and keeps `frame-ancestors`', async () => {
    localFetch.mockResolvedValue(new Response('<html></html>', { headers: { 'content-security-policy': 'script-src \'nonce-PAGE\'' } }))
    const req = new IncomingMessage(new Socket())
    Object.assign(req, { method: 'GET', url: '/page', headers: { host: 'localhost', accept: 'text/html' } })
    const res = new ServerResponse(req)
    res.setHeader('content-security-policy', 'script-src \'nonce-FAILED\'; frame-ancestors https://app.example')
    await errorHandler(new Error('boom') as any, createEvent(req, res), {
      defaultHandler: () => Promise.resolve({ status: 500, statusText: 'Server Error', body: { url: 'http://localhost/page' }, headers: {} }),
    } as any)
    expect(res.getHeader('content-security-policy')).toBe('script-src \'nonce-PAGE\', frame-ancestors https://app.example')
  })

  it('replaces a cacheable route rule sent with surrounding whitespace', async () => {
    flags.inlineErrors = true
    rule.headers = { 'cache-control': ' public, max-age=3600 ' }
    expect(await respond(new Error('boom'), 'application/json', ' public, max-age=3600 ')).toBe('no-cache')
  })
})

describe('dev error handler', () => {
  class ForeignH3Error extends Error {
    static __h3_error__ = true
    statusCode: number
    constructor (statusCode: number) {
      super('foreign')
      this.statusCode = statusCode
    }
  }

  async function observedAs (error: Error) {
    await handle(error, 'application/json').body
    return observeDevError.mock.lastCall?.[2]
  }

  const overlay = vi.fn()

  async function renderHtmlError () {
    localFetch.mockResolvedValue(new Response('<html>page</html>'))
    overlay.mockReset()
    overlay.mockResolvedValue('<html>overlay</html>')
    observeDevError.mockResolvedValue({ overlay, page: () => Promise.resolve('<html>report</html>') })
    const html = await handle(new Error('boom'), 'text/html', { status: 500, statusText: 'Server Error', body: { url: 'http://localhost/boom' } }, '/boom').body
    return { html, publish: observeDevError.mock.lastCall?.[2]?.publish }
  }

  beforeEach(() => {
    vi.stubGlobal('__TEST_DEV__', true)
  })

  it('treats a client error from another copy of h3 as expected', async () => {
    expect(await observedAs(new ForeignH3Error(404))).toMatchObject({ expected: true, print: false })
  })

  it('does not treat a server error from another copy of h3 as expected', async () => {
    expect(await observedAs(new ForeignH3Error(500))).toMatchObject({ expected: false })
  })

  it('publishes the report and overlays the page outside of tests', async () => {
    vi.stubGlobal('__TEST_TEST__', false)
    expect(await renderHtmlError()).toEqual({ html: '<html>overlay</html>', publish: true })
  })

  it('neither publishes the report nor overlays the page when `import.meta.test` is set', async () => {
    vi.stubGlobal('__TEST_TEST__', true)
    expect(await renderHtmlError()).toEqual({ html: '<html>page</html>', publish: false })
    expect(overlay).not.toHaveBeenCalled()
  })
})
