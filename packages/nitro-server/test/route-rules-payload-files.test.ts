import { describe, expect, it, vi } from 'vitest'
import { createHooks } from 'hookable'
import { createMatcherFromFind } from 'h3/rules'
import { mockEvent } from 'nitro/h3'

import { loadRouting } from './routing-module.ts'
import type { HandlerRoute, RoutingModule } from './routing-module.ts'

const state = vi.hoisted(() => ({ routing: undefined as RoutingModule | undefined }))

vi.mock('nitro', () => ({ definePlugin: (plugin: unknown) => plugin }))
vi.mock('nitro/app', async () => {
  const { createMatcherFromFind } = await import('h3/rules')
  const { setServedRouteRules } = await import('../src/runtime/utils/route-rule-readings.ts')
  const nitroApp = {}
  setServedRouteRules(nitroApp, (method, path) => state.routing!.getServedRouteRules(method, path))
  return { getRouteRules: (method: string, path: string) => createMatcherFromFind(state.routing!.findRouteRules)(method, path), useNitroApp: () => nitroApp }
})
vi.mock('#nitro/virtual/routing', () => ({
  setPayloadPathResolver: (resolver: (method: string, path: string) => string | undefined) => state.routing!.setPayloadPathResolver(resolver),
  getServedRouteRules: (method: string, path: string) => state.routing!.getServedRouteRules(method, path),
  getServedReadingRouteRules: (...args: Parameters<RoutingModule['getServedReadingRouteRules']>) => state.routing!.getServedReadingRouteRules(...args),
}))
vi.mock('#internal/nuxt/host', async () => {
  const { readFileSync } = await import('node:fs')
  const { version } = JSON.parse(readFileSync(new URL('../../nuxt/package.json', import.meta.url), 'utf8')) as { version: string }
  return import(`../src/runtime/host/nuxt${version.split('.')[0]}.ts`)
})
vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_RUNTIME_PAYLOAD_EXTRACTION: true,
}))

/** The rules nitro applies to a request, with the payload rules the build derived from page rules left to the app. */
async function loadRequest (routeRules: Record<string, Record<string, any>>, generatedPayloadKeys: string[] = [], handlers: HandlerRoute[] = []) {
  state.routing = await loadRouting(routeRules, '/', { generatedPayloadKeys: () => generatedPayloadKeys, handlers })
  const { default: payloadRouteRulesPlugin } = await import('../src/runtime/plugins/payload-route-rules.ts')
  ;(payloadRouteRulesPlugin as unknown as () => void)()
  const nitro = createMatcherFromFind(state.routing.findRouteRules)
  return (path: string, method = 'GET') => (nitro(method, path).routeRules ?? {}) as Record<string, any>
}

describe('route rules of a payload file served without the renderer', () => {
  it('applies the headers of a prerendered page to its payload file', async () => {
    const request = await loadRequest({
      '/**': { ssr: true },
      '/pre': { prerender: true, headers: { 'x-rule': 'pre', 'cache-control': 'public, max-age=600' } },
      '/pre/_payload.json': { headers: { 'x-rule': 'pre', 'cache-control': 'public, max-age=600' } },
    }, ['/pre/_payload.json'])
    expect(request('/pre')).toMatchObject({ headers: { 'x-rule': 'pre' } })
    expect(request('/pre/_payload.json')).toMatchObject({ headers: { 'x-rule': 'pre', 'cache-control': 'public, max-age=600' } })
  })

  it('applies the headers of a prerendered page with an escaped `*` to its payload file', async () => {
    const request = await loadRequest({
      '/**': { ssr: true },
      '/s/\\*': { prerender: true, headers: { 'x-rule': 'star' } },
      '/s/\\*/_payload.json': { headers: { 'x-rule': 'star' } },
    }, ['/s/\\*/_payload.json'])
    expect(request('/s/*')).toMatchObject({ headers: { 'x-rule': 'star' } })
    expect(request('/s/*/_payload.json')).toMatchObject({ headers: { 'x-rule': 'star' } })
    expect(request('/s/x/_payload.json')).not.toHaveProperty('headers')
  })

  it('leaves out the payload rules generated from a key with a group', async () => {
    const request = await loadRequest({
      '/**': { ssr: true, isr: true },
      '/s/(a|b)': { isr: 60, headers: { 'x-rule': 'group' } },
      '/s/(a|b)/_payload.json': { isr: 60, headers: { 'x-rule': 'group' } },
      '/s/\\(c\\)': { prerender: true, headers: { 'x-rule': 'escaped' } },
      '/s/\\(c\\)/_payload.json': { headers: { 'x-rule': 'escaped' } },
      '/s/a': { ssr: false },
    }, ['/s/(a|b)/_payload.json', '/s/\\(c\\)/_payload.json'])
    expect(request('/s/a/_payload.json')).toEqual({ ssr: true, isr: true })
    expect(request('/s/(c)/_payload.json')).toMatchObject({ headers: { 'x-rule': 'escaped' } })
  })

  it('applies the rules of a payload url key with an escaped character to the payload url', async () => {
    const request = await loadRequest({
      '/s': { ssr: true, isr: 60 },
      '/s/_payload\\.json': { headers: { 'x-rule': 'payload' } },
    })
    expect(request('/s/_payload.json')).toEqual({ ssr: true, isr: 60, headers: { 'x-rule': 'payload' } })
  })

  it('applies the rules of a page to its `_payload.js` url', async () => {
    const request = await loadRequest({
      '/**': { ssr: true },
      '/admin/cached': { cache: { maxAge: 60 }, headers: { 'x-cached': '1' } },
      '/admin/cached/_payload.json': { cache: { maxAge: 60 }, headers: { 'x-cached': '1' } },
      '/admin/cached/_payload.js': { cache: { maxAge: 60 }, headers: { 'x-cached': '1' } },
    }, ['/admin/cached/_payload.json', '/admin/cached/_payload.js'])
    expect(request('/admin/cached/_payload.json')).toMatchObject({ headers: { 'x-cached': '1' } })
    expect(request('/admin/cached/_payload.js')).toMatchObject({ headers: { 'x-cached': '1' } })
  })

  it('applies the rules of the server route a payload url is dispatched to', async () => {
    const routeRules = {
      '/**': { ssr: true },
      '/api/**': { isr: 60, headers: { 'x-rule': 'parent' } },
      '/api/:id': { headers: { 'x-rule': 'child' } },
    }
    const served = await loadRequest(routeRules, [], [{ route: '/api/:id' }])
    expect(served('/api/_payload.json')).toMatchObject({ headers: { 'x-rule': 'child' } })

    const rendered = await loadRequest(routeRules, [], [{ route: '/api/:id', method: 'POST' }])
    expect(rendered('/api/_payload.json')).toMatchObject({ headers: { 'x-rule': 'parent' } })
  })

  it('applies the rules of a server route that shares the renderer route for one method', async () => {
    const routeRules = {
      '/**': { ssr: true, isr: 60 },
      '/api/:id': { headers: { 'x-rule': 'child' } },
    }
    const served = await loadRequest(routeRules, [], [{ route: '/**', method: 'GET' }])
    expect(served('/api/_payload.json')).toMatchObject({ headers: { 'x-rule': 'child' } })

    const rendered = await loadRequest(routeRules, [], [{ route: '/**', method: 'POST' }])
    expect(rendered('/api/_payload.json')).not.toHaveProperty('headers')
  })

  it('applies the rules of the route nitro dispatches a HEAD request for a payload url to', async () => {
    const routeRules = {
      '/**': { ssr: true, isr: 60 },
      '/api/:id': { headers: { 'x-rule': 'child' } },
    }
    const served = await loadRequest(routeRules, [], [{ route: '/api/**', method: 'GET' }])
    expect(served('/api/_payload.json', 'HEAD')).toMatchObject({ headers: { 'x-rule': 'child' } })

    const rendered = await loadRequest(routeRules, [], [{ route: '/api/**', method: 'GET', head: false }])
    expect(rendered('/api/_payload.json', 'GET')).toMatchObject({ headers: { 'x-rule': 'child' } })
    expect(rendered('/api/_payload.json', 'HEAD')).not.toHaveProperty('headers')
  })

  it('does not store the response to a payload url of a catch-all route the renderer shares with a server handler', async () => {
    const routeRules = {
      '/**': { ssr: true, swr: 60 },
      '/api/users/:id': { cache: false },
      '/s/:section/:id': { swr: 600 },
    }
    await loadRequest(routeRules)
    expect(await isStored('/api/users/_payload.json')).toBe(true)
    expect(await isStored('/s/me/_payload.json')).toBe(true)

    for (const route of ['/**', '/**:slug']) {
      await loadRequest(routeRules, [], [{ route }])
      expect(await isStored('/api/users/_payload.json'), route).toBe(false)
      expect(await isStored('/s/me/_payload.json'), route).toBe(false)
      expect(await isStored('/s/me/x'), route).toBe(true)
    }
  })
})

/** Whether h3's `cache` rule stores a response with `cache-control: public, max-age=600` to a request for `path`. */
async function isStored (path: string) {
  const { default: readingsPlugin } = await import('../src/runtime/plugins/route-rule-readings.ts')
  const { default: readingsMiddleware } = await import('../src/runtime/middleware/route-rule-readings.ts')
  const hooks = createHooks<Record<string, (...args: any[]) => void>>()
  ;(readingsPlugin as unknown as (app: object) => void)({ hooks })
  const event = mockEvent(`http://nuxt${path}`)
  event.context.routeRules = createMatcherFromFind(state.routing!.findRouteRules)('GET', path).routeRules
  await hooks.callHook('request', event)
  event.res.headers.set('cache-control', 'public, max-age=600')
  await readingsMiddleware(event)
  return !!event.context.routeRules.cache && !/private|no-store/.test(event.res.headers.get('cache-control')!)
}
