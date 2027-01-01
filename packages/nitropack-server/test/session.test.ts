import { describe, expect, it, vi } from 'vitest'
import { createApp, createEvent, eventHandler, getQuery, setResponseHeader, toWebHandler } from 'h3'
import { createHooks } from 'hookable'
import type { NitroApp, NitroRuntimeHooks } from 'nitropack/types'
import type { RequestEvent } from 'nuxt/server'

vi.mock('#internal/nuxt/runtime-config-schema', () => ({ buildTimeValues: {} }))
vi.mock('nitropack/runtime', () => ({
  useRuntimeConfig: () => ({}),
}))
vi.mock('#internal/nuxt/route-rules.mjs', () => ({
  normalizeRouteRulePath: (path: string) => path,
}))
vi.mock('#internal/nuxt/nitro-config.mjs', () => ({ NUXT_LEGACY_H3: false }))

vi.mock('nuxt/internal/server-runtime-config', () => ({
  useRuntimeConfig: () => ({ appSecret: 's'.repeat(32) }),
}))

const { defineEventHandler, getSession, updateSession, useSession } = await import('../src/runtime/server.ts')
const { default: responseCacheControl } = await import('../src/runtime/plugins/response-cache-control.ts')

const config = { password: 'a'.repeat(32), name: 'session', cookie: { secure: false } }

/**
 * The session helpers as a nitropack v2 build resolves them, over the event a handler
 * registered through the delegate is given, with the response built from the headers
 * written to the node response behind it.
 */
function serve (handler: (event: RequestEvent) => Promise<unknown>, { headersSent = false } = {}) {
  const wrapped = defineEventHandler(handler)
  return async function fetch (request: Request): Promise<Response> {
    const url = new URL(request.url)
    const written: Record<string, string | string[] | undefined> = {}
    const req = {
      method: request.method,
      url: url.pathname + url.search,
      headers: Object.fromEntries(request.headers),
    }
    const res = {
      statusCode: 200,
      statusMessage: undefined as string | undefined,
      headersSent,
      setHeader: (name: string, value: string | string[]) => {
        if (headersSent) { throw new Error('ERR_HTTP_HEADERS_SENT') }
        written[name.toLowerCase()] = value
      },
      getHeader: (name: string) => written[name.toLowerCase()],
      getHeaders: () => written,
      hasHeader: (name: string) => name.toLowerCase() in written,
      removeHeader: (name: string) => { delete written[name.toLowerCase()] },
    }

    const body = await wrapped(createEvent(req as never, res as never))

    const headers = new Headers()
    for (const [name, value] of Object.entries(written)) {
      for (const entry of Array.isArray(value) ? value : [value]) {
        if (entry !== undefined) {
          headers.append(name, String(entry))
        }
      }
    }
    return new Response(JSON.stringify(body ?? null), { status: res.statusCode, headers })
  }
}

function cookieFrom (response: Response, name = 'session'): string {
  const header = response.headers.getSetCookie().find(cookie => cookie.startsWith(`${name}=`))
  expect(header, `no \`${name}\` cookie was set`).toBeTruthy()
  return header!.split(';')[0]!
}

describe('sessions through the h3 request event', () => {
  it('seals a session into a cookie and reads it back on the next request', async () => {
    const fetch = serve(async (event) => {
      const session = await useSession<{ visits: number }>(event, config)
      await session.update(data => ({ visits: (data.visits ?? 0) + 1 }))
      return { id: session.id, visits: session.data.visits }
    })

    const first = await fetch(new Request('https://nuxt.com/api/visits'))
    const firstBody = await first.json()
    expect(firstBody.visits).toBe(1)

    const cookie = cookieFrom(first)
    expect(first.headers.getSetCookie()).toHaveLength(1)
    expect(first.headers.getSetCookie()[0]).toContain('HttpOnly')
    expect(first.headers.getSetCookie()[0]).toContain('SameSite=Lax')
    expect(first.headers.getSetCookie()[0]).toContain('Path=/')

    const second = await fetch(new Request('https://nuxt.com/api/visits', { headers: { cookie } }))
    const secondBody = await second.json()
    expect(secondBody.visits).toBe(2)
    expect(secondBody.id).toBe(firstBody.id)
  })

  it('reads a session once the response has started', async () => {
    const signIn = serve(event => updateSession(event, config, { user: 'daniel' }))
    const cookie = cookieFrom(await signIn(new Request('https://nuxt.com/')))

    const late = serve(async event => (await getSession(event, config)).data, { headersSent: true })
    const response = await late(new Request('https://nuxt.com/', { headers: { cookie } }))
    await expect(response.json()).resolves.toEqual({ user: 'daniel' })
  })

  it('round-trips without a `password`', async () => {
    const fetch = serve(async (event) => {
      const session = await useSession<{ visits: number }>(event, { cookie: { secure: false } })
      await session.update(data => ({ visits: (data.visits ?? 0) + 1 }))
      return { visits: session.data.visits }
    })

    const first = await fetch(new Request('https://nuxt.com/'))
    await expect(first.json()).resolves.toEqual({ visits: 1 })

    const second = await fetch(new Request('https://nuxt.com/', { headers: { cookie: cookieFrom(first, 'nuxt-session') } }))
    await expect(second.json()).resolves.toEqual({ visits: 2 })
  })

  it('adds the `cache-control` of a `Response` to the `private` of a session', async () => {
    const hooks = createHooks<NitroRuntimeHooks>()
    responseCacheControl({ hooks } as unknown as NitroApp)
    const app = createApp({ onBeforeResponse: (event, response) => hooks.callHook('beforeResponse', event, response as { body?: unknown }) })
    app.use('/session', defineEventHandler(async (event) => { await getSession(event, config) }))
    app.use('/private', eventHandler((event) => { setResponseHeader(event, 'cache-control', 'private') }))
    const respond = (cacheControl: string, vary?: string) => new Response('ok', {
      status: 201,
      headers: { 'cache-control': cacheControl, ...(vary ? { vary } : {}) },
    })
    app.use('/no-store', defineEventHandler(async (event) => {
      event.res.headers.set('cache-control', 'no-store')
      await getSession(event, config)
    }))
    app.use(eventHandler(event => respond(String(getQuery(event).cache), getQuery(event).vary as string | undefined)))
    const fetch = toWebHandler(app)
    const request = async (path: string) => {
      const response = await fetch(new Request(`http://localhost${path}`))
      expect(response.status).toBe(201)
      expect(await response.text()).toBe('ok')
      return response
    }
    const cacheControl = async (path: string) => (await request(path)).headers.get('cache-control')

    expect(await cacheControl('/session?cache=public,max-age=60')).toBe('private, max-age=60')
    expect(await cacheControl('/session?cache=no-store')).toBe('private, no-store')
    expect(await cacheControl('/no-store?cache=public,max-age=60')).toBe('no-store')
    expect((await request('/session?cache=public,max-age=60&vary=origin')).headers.get('vary')).toBe('origin, cookie')
    expect(await cacheControl('/?cache=public,max-age=60')).toBe('public,max-age=60')
    // set by something other than a session, such as a route rule
    expect(await cacheControl('/private?cache=public,max-age=60')).toBe('public,max-age=60')
  })

  it('shares a session with a handler that a handler calls', async () => {
    const inner = defineEventHandler(event => updateSession(event, config, { inner: true }))
    const fetch = serve(async (event) => {
      await updateSession(event, config, { outer: true })
      await inner(event as never)
      return (await getSession(event, config)).data
    })
    const response = await fetch(new Request('https://nuxt.com/'))
    expect(await response.json()).toEqual({ outer: true, inner: true })
    expect(response.headers.getSetCookie()).toHaveLength(1)
  })
})
