import { describe, expect, it, vi } from 'vitest'
import { createHooks } from 'hookable'
import { H3 } from 'nitro/h3'
import { routeRules } from 'h3/rules'
import { createOcacheRuleHandler } from 'h3/rules/cache'
import type { NitroApp } from 'nitro/types'

const { flags } = vi.hoisted(() => ({ flags: { legacyResponseHeaders: false } }))

vi.mock('nitro', () => ({ definePlugin: (plugin: unknown) => plugin }))
vi.mock('#nuxt-compat/flags', () => ({
  get legacyResponseHeaders () { return flags.legacyResponseHeaders },
}))

const { default: plugin } = await import('../src/runtime/plugins/document-cache-control.ts')

const hooks = createHooks<Record<string, (...args: any[]) => void>>()
;(plugin as (app: NitroApp) => void)({ hooks } as unknown as NitroApp)

const HTML = 'text/html; charset=utf-8'

/** An app that serves a route rule the way nitro does, with the plugin hooked up as nitro does. */
function serve (rules: Record<string, any>, contentType = HTML) {
  const cache = createOcacheRuleHandler()
  const app = new H3({
    onRequest: event => hooks.callHook('request', event),
    onResponse: (response, event) => hooks.callHook('response', response, event),
  })
  app.use(routeRules(rules, { handlers: { cache } }))
  app.get('/**', () => new Response('body', { headers: { 'content-type': contentType } }))

  const send = async (headers: Record<string, string>) => {
    const response = await app.fetch(new Request('http://localhost/page', { headers }))
    return { status: response.status, cacheControl: response.headers.get('cache-control'), etag: response.headers.get('etag') }
  }

  return {
    get: (headers: Record<string, string> = { accept: 'text/html' }) => send(headers),
    revalidate: async (headers: Record<string, string> = { accept: 'text/html' }) => {
      const { etag } = await send(headers)
      return send({ ...headers, 'if-none-match': etag! })
    },
  }
}

describe('document cache-control plugin', () => {
  it.each<[string, Record<string, any>, string]>([
    ['`swr: 60`', { swr: 60 }, 'public, max-age=0, must-revalidate, s-maxage=60, stale-while-revalidate=60'],
    ['`swr: true`', { swr: true }, 'public, max-age=0, must-revalidate, s-maxage=1, stale-while-revalidate=1'],
    ['`swr: 0`', { swr: 0 }, 'public, max-age=0, must-revalidate, s-maxage=0'],
    ['`cache: { maxAge: 60 }`', { cache: { maxAge: 60 } }, 'public, max-age=0, must-revalidate, s-maxage=60'],
    ['`cache: { maxAge: 60, swr: true }`', { cache: { maxAge: 60, swr: true } }, 'public, max-age=0, must-revalidate, s-maxage=60, stale-while-revalidate=60'],
    ['`cache: { maxAge: 60, swr: true, staleMaxAge: 600 }`', { cache: { maxAge: 60, swr: true, staleMaxAge: 600 } }, 'public, max-age=0, must-revalidate, s-maxage=60, stale-while-revalidate=600'],
    ['`cache: { maxAge: 60, swr: true, staleMaxAge: 0 }`', { cache: { maxAge: 60, swr: true, staleMaxAge: 0 } }, 'public, max-age=0, must-revalidate, s-maxage=60'],
  ])('has a browser revalidate a document served under %s', async (_rule, rule, expected) => {
    const { get, revalidate } = serve({ '/**': rule })

    const served = await get()
    const revalidated = await revalidate()

    expect([served.status, served.cacheControl]).toEqual([200, expected])
    expect([revalidated.status, revalidated.cacheControl]).toEqual([304, expected])
  })

  it('keeps the lifetime for shared caches of a response that is not a document', async () => {
    const { get, revalidate } = serve({ '/**': { swr: 60 } }, 'application/json')
    const accept = { accept: '*/*' }

    expect((await get(accept)).cacheControl).toBe('public, max-age=60, s-maxage=60')
    expect((await revalidate(accept)).cacheControl).toBe('public, max-age=60, s-maxage=60')
  })

  it.each(['cache-control', 'Cache-Control'])('keeps the `%s` of the rule itself', async (name) => {
    const { get, revalidate } = serve({ '/**': { swr: 60, headers: { [name]: 'public, max-age=300' } } })

    expect((await get()).cacheControl).toBe('public, max-age=300')
    expect((await revalidate()).cacheControl).toBe('public, max-age=300')
  })

  it('keeps a `cache-control` that `sendCacheControl` decides', async () => {
    const none = serve({ '/**': { cache: { maxAge: 60, sendCacheControl: false } } })
    const own = serve({ '/**': { cache: { maxAge: 60, sendCacheControl: true } } })

    expect((await none.get()).cacheControl).toBe(null)
    expect((await own.get()).cacheControl).toBe('public, max-age=60, s-maxage=60')
  })

  it('leaves a response with no cache rule alone', async () => {
    const { get } = serve({ '/**': { headers: { 'x-other': '1' } } })

    expect((await get()).cacheControl).toBe(null)
  })

  it('leaves the value of h3 on a legacy host', async () => {
    flags.legacyResponseHeaders = true
    try {
      const { get } = serve({ '/**': { swr: 60 } })

      expect((await get()).cacheControl).toBe('public, max-age=60, s-maxage=60')
    } finally {
      flags.legacyResponseHeaders = false
    }
  })
})
