import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'

import { getRouteRulesMatching } from '../../nuxt/src/core/utils/route-rules.ts'
import { getRouteRulesModule, resolveServerHandlerRoutes, unifyDynamicRouteRuleSegments } from '../src/route-rules.ts'

function unify (routeRules: Record<string, Record<string, any>>) {
  unifyDynamicRouteRuleSegments(routeRules)
  return routeRules
}

describe('unifyDynamicRouteRuleSegments', () => {
  it('gives sibling dynamic segments a single name', () => {
    expect(unify({
      '/:slug/about': { swr: 60 },
      '/:locale/:slug/about': { swr: 60 },
    })).toStrictEqual({
      '/:slug/about': { swr: 60 },
      '/:slug/:slug_/about': { swr: 60 },
    })
  })

  it('leaves keys untouched when no siblings clash', () => {
    const routeRules = {
      '/:slug/about': { swr: 60 },
      '/docs/:slug': { swr: 60 },
      '/docs/:slug/edit': { swr: 60 },
      '/**': { ssr: false },
    }
    expect(unify({ ...routeRules })).toStrictEqual(routeRules)
  })

  it('unifies unnamed segments and nested siblings', () => {
    expect(unify({
      '/*/about': { swr: 60 },
      '/:locale/about': { swr: 60 },
      '/team/:id/edit': { swr: 60 },
      '/team/:slug/view': { swr: 60 },
    })).toStrictEqual({
      '/:_1/about': { swr: 60 },
      '/team/:id/edit': { swr: 60 },
      '/team/:id/view': { swr: 60 },
    })
  })

  it('leaves segments with a pattern or modifier alone', () => {
    const routeRules = {
      '/:id(\\d+)/about': { swr: 60 },
      '/:slug?/about': { swr: 60 },
      '/:locale/about': { isr: true },
    }
    expect(unify({ ...routeRules })).toStrictEqual(routeRules)
  })

  it('skips a rename that would duplicate a constrained or optional placeholder name', () => {
    const routeRules = {
      '/:a/x': { swr: 60 },
      '/:b/:a(\\d+)/y': { swr: 60 },
      '/:c/:a?/z': { swr: 60 },
    }
    expect(unify({ ...routeRules })).toStrictEqual(routeRules)
  })

  it('follows renames into redirect and proxy targets', () => {
    expect(unify({
      '/:slug/about': { swr: 60 },
      '/:locale/moved': { redirect: { to: '/new/:locale', statusCode: 301 } },
      '/:tenant/api': { proxy: { to: 'https://example.com/:tenant' } },
    })).toStrictEqual({
      '/:slug/about': { swr: 60 },
      '/:slug/moved': { redirect: { to: '/new/:slug', statusCode: 301 } },
      '/:slug/api': { proxy: { to: 'https://example.com/:slug' } },
    })
  })
})

describe('getRouteRulesModule', () => {
  it('matches the server runtime against the keys of the runtime config', () => {
    const nuxt = { options: { experimental: { renderJsonPayloads: true }, router: { options: { sensitive: false } }, _payloadRouteRuleKeys: ['/t/_payload.json', '/u/:id/_payload.json'], _dynamicPayloadRouteRuleKeys: ['/u/:id/_payload.json'] } } as unknown as Nuxt
    const nitro = { options: { routeRules: {
      '/s/:a/x': { ssr: false },
      '/s/:b': { ssr: false },
      '/s/:b/_payload.json': { headers: { 'x-payload': '1' } },
      '/t/*': { ssr: false },
      '/t/_payload.json': { isr: 60 },
      '/u/:id/_payload.json': { isr: 60 },
    }, handlers: [] }, scannedHandlers: [] } as unknown as Nitro
    const code = getRouteRulesModule(nuxt, nitro).replace(/^export .*$/gm, '')
    const runtime = new Function(`${code}\nreturn { matchRouteRuleKeys, matchPayloadRouteRuleKeys }`)()
    const keysOf = (match: (path: string) => Array<{ data: string }>) => (path: string) => match(path).map(r => r.data)
    const [matchRouteRuleKeys, matchPayloadRouteRuleKeys] = [keysOf(runtime.matchRouteRuleKeys), keysOf(runtime.matchPayloadRouteRuleKeys)]
    expect(matchRouteRuleKeys('/s/me/x')).toEqual(['/s/:a/x'])
    expect(matchRouteRuleKeys('/s/me')).toEqual(['/s/:a'])
    expect(matchRouteRuleKeys('/t/me')).toEqual(['/t/:_2'])
    expect(matchRouteRuleKeys('/t')).toEqual([])
    expect(matchRouteRuleKeys('/t/_payload.json')).toEqual(['/t/:_2', '/t/_payload.json'])
    expect(matchRouteRuleKeys('/u/me/_payload.json')).toEqual([])
    expect(matchPayloadRouteRuleKeys('/s/me')).toEqual(['/s/:a', '/s/:a/_payload.json'])
    expect(matchPayloadRouteRuleKeys('/s/me/x')).toEqual(['/s/:a/x'])
    expect(matchPayloadRouteRuleKeys('/t')).toEqual([])
    expect(matchPayloadRouteRuleKeys('/t/me')).toEqual(['/t/:_2'])
  })

  it('matches the rules authored for the `_payload.js` URL of a page without JSON payloads', () => {
    const nuxt = { options: { experimental: { renderJsonPayloads: false }, router: { options: { sensitive: false } }, _payloadRouteRuleKeys: ['/s/:b/_payload.js'], _dynamicPayloadRouteRuleKeys: ['/s/:b/_payload.js'] } } as unknown as Nuxt
    const nitro = { options: { routeRules: {
      '/s/:b': { isr: 60 },
      '/s/:b/_payload.js': { isr: 60 },
      '/s/me/_payload.js': { headers: { 'x-payload': '1' } },
      '/s/you/_payload.json': { headers: { 'x-payload': '1' } },
    }, handlers: [] }, scannedHandlers: [] } as unknown as Nitro
    const code = getRouteRulesModule(nuxt, nitro).replace(/^export .*$/gm, '')
    const { matchPayloadRouteRuleKeys } = new Function(`${code}\nreturn { matchPayloadRouteRuleKeys }`)()
    const keys = (path: string) => matchPayloadRouteRuleKeys(path).map((r: { data: string }) => r.data)
    expect(keys('/s/me')).toEqual(['/s/:b', '/s/me/_payload.js'])
    expect(keys('/s/you')).toEqual(['/s/:b'])
  })

  it('lists the handlers h3 dispatches requests to, marking the app renderer', () => {
    const nitro = {
      options: {
        dev: false,
        preset: 'node-server',
        renderer: '/nuxt/dist/runtime/handlers/renderer',
        handlers: [
          { route: '/__nuxt_error', handler: '/nuxt/dist/runtime/handlers/renderer' },
          { route: '/dev-only', handler: '/server/dev.ts', env: 'dev' },
          { middleware: true, handler: '/server/middleware.ts' },
        ],
      },
      scannedHandlers: [
        { route: '/api/:id', method: 'POST', handler: '/server/api/[id].post.ts' },
        { route: '/api/me', handler: '/server/api/me.ts', env: ['prod', 'dev'] },
      ],
    } as unknown as Nitro
    expect(resolveServerHandlerRoutes(nitro)).toEqual([
      ['/api/:id', 'post', false],
      ['/api/me', 'all', false],
      ['/__nuxt_error', 'all', true],
      ['/**', 'all', true],
    ])
  })
})

describe('nitropack route rule matching', () => {
  it('keeps `appMiddleware` that any reading of a path enables at build time', () => {
    const matching = getRouteRulesMatching({ options: {} as Nuxt['options'] })
    const routes = Object.entries({
      '/en/:page': { appMiddleware: { auth: false } },
      '/:locale/admin/**': { appMiddleware: { auth: true } },
      '/admin/**': { appMiddleware: { auth: true } },
      '/admin/login': { appMiddleware: { auth: false } },
    }).map(([route, data]) => ({ route, method: '', data }))
    const router = matching.createRouter(routes, true)
    const build = (path: string) => matching.resolveRouteRules<Record<string, any>>(router, path, true)
    for (const path of ['/en/admin%2Fusers', '/en/admin/users', '/admin/users']) {
      expect(build(path).appMiddleware, path).toEqual({ auth: true })
    }
    for (const path of ['/en/admin', '/admin/login', '/admin%2Flogin']) {
      expect(build(path).appMiddleware, path).toEqual({ auth: false })
    }
  })
})
