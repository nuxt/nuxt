import { beforeAll, describe, expect, it, vi } from 'vitest'
import { createHooks } from 'hookable'
import { createMatcherFromFind } from 'h3/rules'
import { mockEvent } from 'nitro/h3'
import type { NitroApp } from 'nitro/types'

import { getReadingRouteRules, getServedRouteRules } from '../src/runtime/utils/route-rule-readings.ts'
import { getRouteRules } from '../src/runtime/utils/route-rules.ts'
import { loadRouting } from './routing-module.ts'
import type { RoutingModule } from './routing-module.ts'

const state = vi.hoisted(() => ({ routing: undefined as RoutingModule | undefined }))

vi.mock('nitro', () => ({ definePlugin: (plugin: unknown) => plugin }))
vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<typeof import('nuxt/internal/renderer-config')>(),
  NUXT_CSP: true,
}))
vi.mock('nitro/app', async () => {
  const { createMatcherFromFind } = await import('h3/rules')
  return { getRouteRules: (method: string, path: string) => createMatcherFromFind(state.routing!.findRouteRules)(method, path) }
})
vi.mock('#nitro/virtual/routing', () => ({
  getServedRouteRules: (method: string, path: string) => state.routing!.getServedRouteRules(method, path),
  getServedReadingRouteRules: (...args: Parameters<RoutingModule['getServedReadingRouteRules']>) => state.routing!.getServedReadingRouteRules(...args),
}))

const { default: plugin } = await import('../src/runtime/plugins/route-rule-readings.ts')
const { default: middleware } = await import('../src/runtime/middleware/route-rule-readings.ts')

const hooks = createHooks<Record<string, (...args: any[]) => void>>()
const nitroApp = { hooks } as unknown as NitroApp
;(plugin as (app: NitroApp) => void)(nitroApp)

const routeRules: Record<string, Record<string, any>> = {
  '/h/**': { headers: { 'cache-control': 'private, no-store', 'x-rule': 'h' } },
  '/h/:section/:id': { headers: { 'cache-control': 'public, max-age=600', 'x-rule': 'h-detail' } },
  '/s/**': { headers: { 'Cache-Control': 'public, max-age=60', 'x-rule': 's' } },
  '/s/:section/:id': { swr: 600 },
  '/api/**': { headers: { 'access-control-allow-origin': 'https://a.example', 'x-rule': 'api' } },
  '/api/:id': { headers: { 'access-control-allow-origin': 'https://b.example', 'x-rule': 'api-detail' } },
  '/c/**': { headers: { 'cache-control': 'private, no-store', 'access-control-allow-origin': 'https://a.example' } },
  '/c/:id': { swr: 600, headers: { 'cache-control': 'public, max-age=600', 'access-control-allow-origin': '*' } },
  '/same/**': { headers: { 'cache-control': 'public, max-age=60', 'x-rule': 'same' } },
  '/same/:section/:id': { headers: { 'cache-control': 'public, max-age=60', 'x-rule': 'same-detail' } },
  '/m/**': { swr: 600 },
  '/m/:id': { appMiddleware: { auth: true } },
  '/e/**': { headers: { 'cache-control': 'private, no-store', 'x-rule': 'e' } },
  '/e/é': { swr: 600, headers: { 'cache-control': 'public, max-age=600', 'x-rule': 'e-accent' } },
  '/e/a b': { swr: 600, headers: { 'cache-control': 'public, max-age=600', 'x-rule': 'e-space' } },
  '/p/**': { 'csp': true, '~cspRules': { 0: 1 } },
  '/p/:section/:id': { 'csp': false, '~cspRules': { 1: 5 } },
}

async function runMiddleware (path: string, cacheControl = 'public, max-age=600') {
  const event = mockEvent(`http://nuxt${path}`)
  event.context.routeRules = createMatcherFromFind(state.routing!.findRouteRules)('GET', path).routeRules
  await hooks.callHook('request', event)
  event.res.headers.set('cache-control', cacheControl)
  await middleware(event)
  return event.res.headers.get('cache-control')
}

async function respond (path: string, headers?: Record<string, string>) {
  const event = mockEvent(`http://nuxt${path}`)
  await hooks.callHook('request', event)
  event.context.routeRules = createMatcherFromFind(state.routing!.findRouteRules)('GET', path).routeRules
  const response = new Response('ok', { headers: headers ?? event.context.routeRules.headers as Record<string, string> })
  await hooks.callHook('response', response, event)
  return { response, context: event.context }
}

describe('route rule readings plugin', () => {
  beforeAll(async () => {
    state.routing = await loadRouting(routeRules)
  })

  it('records on the Nitro app the rules for a path as written', () => {
    expect(getServedRouteRules(nitroApp, 'GET', '/h/a%2Fb')).toEqual({ headers: { 'cache-control': 'private, no-store', 'x-rule': 'h' } })
    expect(getServedRouteRules(nitroApp, 'GET', '/h/a/b')).toEqual({ headers: { 'cache-control': 'public, max-age=600', 'x-rule': 'h-detail' } })
  })

  it('sends private, no-store for a path whose readings match different cache-control headers', async () => {
    expect((await respond('/h/a/b')).response.headers.get('cache-control')).toBe('public, max-age=600')
    for (const path of ['/h/a%2Fb', '/h/a//b', '/h//a/b', '/h/a/x/..%2Fb']) {
      const { response } = await respond(path)
      expect(response.headers.get('cache-control'), path).toBe('private, no-store')
      expect(response.headers.get('x-rule'), path).toBe('h-detail')
    }
  })

  it('leaves out an access-control header the readings of a path disagree on', async () => {
    expect((await respond('/api/a')).response.headers.get('access-control-allow-origin')).toBe('https://b.example')
    const { response } = await respond('/api//a')
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    expect(response.headers.get('x-rule')).toBe('api-detail')
  })

  it('sends private, no-store and leaves out access-control headers when a wider rule matches another reading of the path', async () => {
    expect((await respond('/c/a')).response.headers.get('cache-control')).toBe('public, max-age=600')
    const { response, context } = await respond('/c/a%2Fb')
    expect(getReadingRouteRules(context)).toEqual({ headers: { 'cache-control': 'private, no-store' } })
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('keeps an access-control header a handler sets on a response the rule did not apply to', async () => {
    const { response } = await respond('/api//a', { 'access-control-allow-origin': 'https://handler.example' })
    expect(response.headers.get('access-control-allow-origin')).toBe('https://handler.example')
  })

  it('keeps a cache-control every reading agrees on', async () => {
    expect((await respond('/same/a%2Fb')).response.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('records private, no-store for a request a cache rule from another reading applies to', async () => {
    expect(getReadingRouteRules((await respond('/s/a/b')).context)).toBeUndefined()
    const { response, context } = await respond('/s/a%2Fb')
    expect(getReadingRouteRules(context)).toEqual({ headers: { 'x-rule': 's', 'cache-control': 'private, no-store' } })
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('sets the recorded cache-control on the response of a request before its handler runs', async () => {
    expect(await runMiddleware('/c/a%2Fb')).toBe('private, no-store')
    expect(await runMiddleware('/s/a%2Fb')).toBe('private, no-store')
  })

  it('keeps the cache-control a middleware sets on a request whose readings agree on the cache-control rule', async () => {
    expect(getReadingRouteRules((await respond('/same/a%2Fb')).context)).toBeDefined()
    expect(await runMiddleware('/same/a%2Fb', 'private, no-store')).toBe('private, no-store')
  })

  it('leaves the cache-control of a request whose readings match the same rules', async () => {
    for (const path of ['/c/a', '/s/a/b', '/h/a']) {
      expect(await runMiddleware(path), path).toBe('public, max-age=600')
    }
  })

  it('records private, no-store when the path with its slashes collapsed and encoded slashes kept matches other rules', async () => {
    expect(getReadingRouteRules((await respond('/m//a/b')).context)).toBeUndefined()
    const { response, context } = await respond('/m//a%2Fb')
    expect(context.routeRules).toMatchObject({ cache: { swr: true, maxAge: 600 } })
    expect(context.routeRules).not.toHaveProperty('appMiddleware')
    expect(getReadingRouteRules(context)).toEqual({ headers: { 'cache-control': 'private, no-store' } })
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  })

  it('records nothing for a path whose readings match the same rules', async () => {
    for (const path of ['/h/a/b', '/h/a', '/h/a%2F', '/api/a', '/other//a', '/e/%C3%A9', '/e/a%20b']) {
      expect(getReadingRouteRules((await respond(path)).context), path).toBeUndefined()
    }
  })

  it('records the CSP rules of each reading of a path whose readings match different CSP rules', async () => {
    expect(getReadingRouteRules((await respond('/p/a/b')).context)).toBeUndefined()
    for (const path of ['/p/a%2Fb', '/p/a//b', '/p/a/x/..%2Fb']) {
      const { context } = await respond(path)
      const readings = getReadingRouteRules(context)?.['~cspReadings']
      expect(readings, path).toContainEqual({ 0: 1 })
      expect(readings, path).toContainEqual({ 0: 1, 1: 5 })
      expect(getRouteRules({ context, req: { method: 'GET' }, url: new URL(`http://nuxt${path}`) } as any)['~cspReadings' as never], path).toEqual(readings)
    }
  })
})
