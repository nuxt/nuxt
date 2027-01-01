import { describe, expect, it, vi } from 'vitest'
import { clearSession, createError, getSession, updateSession } from 'nuxt/server'
import { rethrowWithResponseHeaders } from 'nuxt/internal/renderer/app'
import { SSR_ERROR_PARAM, decodeSSRError } from 'nuxt/internal/renderer/error'

import { createFetchHandler } from '../src/runtime/renderer.ts'
import type { NuxtRenderer } from '../src/runtime/renderer.ts'

function rendererFailingWith (error: unknown, cookies: string[], pageCookies: string[] = []): NuxtRenderer {
  return {
    fetch: (event) => {
      if (event.url.pathname === '/__nuxt_error') {
        const headers = new Headers({ 'content-type': 'text/html' })
        for (const cookie of pageCookies) {
          headers.append('set-cookie', cookie)
        }
        return Promise.resolve(new Response('<div id="__nuxt">error</div>', { headers }))
      }
      for (const cookie of cookies) {
        event.res.headers.append('set-cookie', cookie)
      }
      return Promise.reject(error).catch(error => rethrowWithResponseHeaders(event, error))
    },
  }
}

async function render (renderer: NuxtRenderer, init?: RequestInit) {
  const response = await createFetchHandler(renderer, () => ({}))(new Request('http://localhost/account', init))
  return { status: response.status, cookies: response.headers.getSetCookie(), contentType: response.headers.get('content-type'), body: await response.text() }
}

const cleared = ['session=; Max-Age=0; Path=/', 'csrf=; Max-Age=0; Path=/']

describe('error response headers', () => {
  it('keeps every cookie the failed render set', async () => {
    expect(await render(rendererFailingWith(createError({ status: 401 }), cleared))).toMatchObject({
      status: 401,
      cookies: cleared,
      contentType: 'text/html;charset=utf-8',
    })
  })

  it('keeps the cookies of an error the app did not raise', async () => {
    const error = Object.assign(new Error('[GET] "/api/me": 401 Unauthorized'), { name: 'FetchError', status: 401 })

    expect(await render(rendererFailingWith(error, cleared))).toMatchObject({ status: 401, cookies: cleared })
    expect(await render(rendererFailingWith(new Error('boom'), cleared))).toMatchObject({ status: 500, cookies: cleared })
  })

  it('adds the cookies of the error and its page', async () => {
    const error = createError({ status: 403, headers: [['set-cookie', 'a=1'], ['set-cookie', 'b=2']] })

    expect((await render(rendererFailingWith(error, cleared, ['page=1']))).cookies).toEqual([...cleared, 'page=1', 'a=1', 'b=2'])
  })

  it('sends only the cookies of the current request for a reused error', async () => {
    const error = createError({ status: 401 })

    expect((await render(rendererFailingWith(error, ['who=alice']))).cookies).toEqual(['who=alice'])
    expect((await render(rendererFailingWith(error, ['who=bob']))).cookies).toEqual(['who=bob'])
  })

  it('keeps the cookies when the error page cannot render', async () => {
    const renderer: NuxtRenderer = {
      fetch: (event) => {
        event.res.headers.append('set-cookie', cleared[0]!)
        return Promise.reject(new Error('boom')).catch(error => rethrowWithResponseHeaders(event, error))
      },
    }

    expect(await render(renderer)).toMatchObject({ status: 500, cookies: [cleared[0]], contentType: 'text/plain;charset=utf-8' })
  })
})

describe('error page CSP', () => {
  it('sends the CSP of the rendered page, which allows its scripts, and keeps `frame-ancestors`', async () => {
    const res = await createFetchHandler({
      fetch: (event) => {
        if (event.url.pathname === '/__nuxt_error') {
          return Promise.resolve(new Response('error', { headers: { 'content-security-policy': 'script-src \'nonce-PAGE\'' } }))
        }
        event.res.headers.set('content-security-policy', 'script-src \'nonce-FAILED\'; frame-ancestors https://app.example')
        return Promise.reject(new Error('boom')).catch(error => rethrowWithResponseHeaders(event, error))
      },
    }, () => ({}))(new Request('http://localhost/account'))

    expect(res.headers.get('content-security-policy')).toBe('script-src \'nonce-PAGE\', frame-ancestors https://app.example')
  })
})

describe('error page', () => {
  function errorPageInput (error: unknown) {
    let encoded: string | undefined
    const renderer: NuxtRenderer = {
      fetch: (event) => {
        if (event.url.pathname === '/__nuxt_error') {
          encoded = event.url.searchParams.get(SSR_ERROR_PARAM) ?? undefined
          return Promise.resolve(new Response('<div id="__nuxt">error</div>', { headers: { 'content-type': 'text/html' } }))
        }
        return Promise.reject(error)
      },
    }
    return render(renderer).then(() => decodeSSRError(encoded))
  }

  it('passes the data of an error the app raised', async () => {
    expect((await errorPageInput(createError({ status: 401, data: { reason: 'expired' } })))?.data).toEqual({ reason: 'expired' })
  })

  it('keeps the dev css getter the request was seeded with', async () => {
    const getDevClientCss = () => ['/assets/page.css']
    let seeded: unknown
    const renderer: NuxtRenderer = {
      fetch: (event) => {
        if (event.url.pathname === '/__nuxt_error') {
          seeded = (event.context as { nuxt?: Record<string, unknown> }).nuxt?.['~getDevClientCss']
          return Promise.resolve(new Response('<div id="__nuxt">error</div>', { headers: { 'content-type': 'text/html' } }))
        }
        return Promise.reject(new Error('boom'))
      },
    }

    await createFetchHandler(renderer, () => ({}))(new Request('http://localhost/account'), { nuxt: { '~getDevClientCss': getDevClientCss } })
    expect(seeded).toBe(getDevClientCss)
  })

  it('does not pass the data of an error the app did not raise', async () => {
    const error = Object.assign(new Error('[GET] "/api/me": 401 Unauthorized'), { name: 'FetchError', status: 401, data: { token: 'secret' } })

    expect((await errorPageInput(error))?.data).toBeUndefined()
  })

  it('does not render an error page when already rendering one', async () => {
    let errorPageCalls = 0
    const renderer: NuxtRenderer = {
      fetch: (event) => {
        if (event.url.pathname === '/__nuxt_error') {
          errorPageCalls++
          return Promise.resolve(new Response('<div id="__nuxt">error</div>', { headers: { 'content-type': 'text/html' } }))
        }
        return Promise.reject(createError({ status: 404, statusText: 'Not Found' }))
      },
    }

    const response = await createFetchHandler(renderer, () => ({}))(
      new Request('http://localhost/missing'),
      { nuxt: { '~rendering-error': true } },
    )

    expect(response.status).toBe(404)
    expect(errorPageCalls).toBe(0)
  })

  it('sets `noSSR` on the internal error request when the failed route opted out of SSR', async () => {
    let noSSR: unknown
    const renderer: NuxtRenderer = {
      fetch: (event) => {
        if (event.url.pathname === '/__nuxt_error') {
          noSSR = (event.context as { nuxt?: Record<string, unknown> }).nuxt?.noSSR
          return Promise.resolve(new Response('<div id="__nuxt"></div>', { headers: { 'content-type': 'text/html' } }))
        }
        return Promise.reject(createError({ status: 410, statusText: 'Gone' }))
      },
    }

    const response = await createFetchHandler(renderer, path => path === '/csr-only' ? { ssr: false } : {})(new Request('http://localhost/csr-only'))

    expect(response.status).toBe(410)
    expect(noSSR).toBe(true)
  })
})

describe('error response for a JSON client', () => {
  it('answers with the error as JSON, keeping the cookies the failed render set', async () => {
    const error = createError({ status: 401, statusText: 'Unauthorized', data: { reason: 'expired' } })
    const response = await render(rendererFailingWith(error, cleared), { headers: { accept: 'application/json' } })

    expect(response).toMatchObject({ status: 401, cookies: cleared, contentType: 'application/json;charset=utf-8' })
    expect(JSON.parse(response.body)).toEqual({ error: true, status: 401, statusText: 'Unauthorized', message: 'Unauthorized', data: { reason: 'expired' } })
  })

  it('does not expose an error the app did not raise', async () => {
    const response = await render(rendererFailingWith(new Error('secret'), cleared), { headers: { accept: 'application/json' } })

    expect(response).toMatchObject({ status: 500, cookies: cleared })
    expect(JSON.parse(response.body)).toEqual({ error: true, status: 500, statusText: 'Internal Server Error', message: 'Internal Server Error' })
  })

  it.each([
    ['no-store', 'no-store'],
    ['public, max-age=60', 'private'],
  ])('sends a failed response with `cache-control: %s` as `%s` when the error page reads a session', async (own, sent) => {
    const renderer: NuxtRenderer = {
      fetch: (event) => {
        if (event.url.pathname === '/__nuxt_error') {
          return Promise.resolve(new Response('error', { headers: { 'content-type': 'text/html', 'cache-control': 'private' } }))
        }
        event.res.headers.set('cache-control', own)
        return Promise.reject(new Error('boom')).catch(error => rethrowWithResponseHeaders(event, error))
      },
    }
    const response = await createFetchHandler(renderer, () => ({}))(new Request('http://localhost/account'))
    expect(response.headers.get('cache-control')).toBe(sent)
  })

  it('adds the `cache-control` of an error to the `private` of a session', async () => {
    const error = createError({ status: 404, headers: { 'cache-control': 'public, max-age=60' } })
    const fail = (cacheControl?: string) => createFetchHandler({
      fetch: (event) => {
        if (cacheControl) { event.res.headers.set('cache-control', cacheControl) }
        return Promise.reject(error).catch(error => rethrowWithResponseHeaders(event, error))
      },
    }, () => ({}))(new Request('http://localhost/account', { headers: { accept: 'application/json' } }))
    expect((await fail('private')).headers.get('cache-control')).toBe('private, max-age=60')
    expect((await fail()).headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('gives the error page the session as the failed request left it', async () => {
    const config = { password: 'x'.repeat(32) }
    const signedIn = { req: new Request('http://localhost/'), res: { headers: new Headers() } }
    await updateSession(signedIn, config, { user: 'daniel' })
    const cookie = signedIn.res.headers.getSetCookie()[0]!.split(';')[0]!

    const seen: unknown[] = []
    await createFetchHandler({
      async fetch (event) {
        if (event.url.pathname === '/__nuxt_error') {
          seen.push((await getSession(event, config)).data)
          return new Response('error')
        }
        seen.push((await getSession(event, config)).data)
        await clearSession(event, config)
        throw new Error('boom')
      },
    }, () => ({}))(new Request('http://localhost/account', { headers: { cookie } }))
    expect(seen).toEqual([{ user: 'daniel' }, {}])
  })

  it('logs unhandled errors in production, but not the ones the app raises', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      for (const unhandled of [createError({ status: 500, unhandled: true, message: 'appSecret is not set' }), new Error('boom'), null]) {
        consoleError.mockClear()
        const response = await render(rendererFailingWith(unhandled, []), { headers: { accept: 'application/json' } })
        expect(response.status).toBe(500)
        expect(consoleError).toHaveBeenCalledTimes(1)
      }

      consoleError.mockClear()
      await render(rendererFailingWith(createError({ status: 401, statusText: 'Unauthorized' }), []), { headers: { accept: 'application/json' } })
      await render(rendererFailingWith(createError({ status: 503, message: 'down for maintenance' }), []), { headers: { accept: 'application/json' } })
      expect(consoleError).not.toHaveBeenCalled()
    } finally {
      consoleError.mockRestore()
    }
  })
})
