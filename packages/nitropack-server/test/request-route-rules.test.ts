import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { H3Event } from 'h3'
import fc from 'fast-check'
import { dynamicGeneratedPayloadKeys } from '@nuxt/kit/internal'

import { unifyDynamicRouteRuleSegments } from '../src/route-rules.ts'
import { createNormalizedRouteRulesRouter, normalizeRouteRulePath } from '../src/route-rules-utils.ts'

const state = vi.hoisted(() => ({
  fold: true,
  baseURL: '/',
  buildTimeValues: {} as Record<string, string>,
  routeRules: {} as Record<string, Record<string, any>>,
  runtimeRouteRules: {} as Record<string, Record<string, any>>,
  generatedPayloadKeys: [] as string[],
  dynamicPayloadKeys: [] as string[],
  serverHandlerRoutes: [] as Array<[string, string, boolean]>,
}))

vi.mock('nitropack/runtime', () => ({
  useRuntimeConfig: () => ({ app: { baseURL: state.baseURL }, nitro: { routeRules: state.runtimeRouteRules } }),
}))
vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_RUNTIME_PAYLOAD_EXTRACTION: true,
}))
vi.mock('#internal/nuxt/runtime-config-schema', () => ({
  get buildTimeValues () { return state.buildTimeValues },
}))
vi.mock('#internal/nuxt/route-rules.mjs', async () => {
  const { genServerRouteRulesCode } = await import('../src/route-rules-matching.ts')
  const compiled = new Map<unknown, any>()
  const runtime = () => {
    const key = JSON.stringify([state.routeRules, state.fold, state.generatedPayloadKeys, state.dynamicPayloadKeys])
    if (!compiled.has(key)) {
      const code = genServerRouteRulesCode(state.routeRules, state.fold, state.generatedPayloadKeys, state.dynamicPayloadKeys)
      compiled.set(key, new Function(`${code}\nreturn { normalizePath, normalizeHandlerPath, routePathReadings, matchRouteRuleKeys, matchPayloadRouteRuleKeys }`)())
    }
    return compiled.get(key)
  }
  return {
    normalizeRouteRulePath: (path: string) => runtime().normalizePath(path),
    normalizeRouteRuleHandlerPath: (path: string) => runtime().normalizeHandlerPath(path),
    routePathReadings: (path: string) => runtime().routePathReadings(path),
    matchRouteRuleKeys: (path: string) => runtime().matchRouteRuleKeys(path),
    matchPayloadRouteRuleKeys: (path: string) => runtime().matchPayloadRouteRuleKeys(path),
    get serverHandlerRoutes () { return state.serverHandlerRoutes },
  }
})

function load (options: Partial<Omit<typeof state, 'runtimeRouteRules'>>) {
  Object.assign(state, { fold: true, baseURL: '/', buildTimeValues: {}, routeRules: {}, generatedPayloadKeys: [], dynamicPayloadKeys: [], serverHandlerRoutes: [['/**', 'all', true]] }, options)
  state.runtimeRouteRules = { ...state.routeRules }
  unifyDynamicRouteRuleSegments(state.runtimeRouteRules, state.fold, dynamicGeneratedPayloadKeys(state.generatedPayloadKeys, state.dynamicPayloadKeys))
  return import('../src/runtime/utils/route-rules.ts')
}

function event (path: string, context: Record<string, any> = {}, method = 'GET') {
  return { path, context, method } as unknown as H3Event
}

describe('request route rules', () => {
  beforeEach(() => {
    vi.resetModules()
  })

  it('matches rule keys and paths case-insensitively unless routing is sensitive', async () => {
    const routeRules = {
      '/admin/**': { redirect: { to: '/login', statusCode: 307 } },
      '/Docs': { headers: { 'x-docs': '1' } },
    }

    const folded = await load({ routeRules })
    expect(folded.matchRouteRules('/ADMIN/secret')).toEqual({ redirect: { to: '/login', statusCode: 307 } })
    expect(folded.matchRouteRules('/docs')).toEqual({ headers: { 'x-docs': '1' } })
    expect(folded.matchRouteRules('/%44ocs')).toEqual({ headers: { 'x-docs': '1' } })

    vi.resetModules()
    const sensitive = await load({ fold: false, routeRules })
    expect(sensitive.matchRouteRules('/ADMIN/secret')).toEqual({})
    expect(sensitive.matchRouteRules('/admin/secret')).toEqual({ redirect: { to: '/login', statusCode: 307 } })
    expect(sensitive.matchRouteRules('/Docs')).toEqual({ headers: { 'x-docs': '1' } })
  })

  it('matches reserved characters in a key however the request spells them', async () => {
    const routeRules = {
      '/user/@alice/**': { headers: { 'x-alice': '1' } },
      '/user/%40bob/**': { headers: { 'x-bob': '1' } },
      '/docs/c%2B%2B/**': { redirect: { to: '/login', statusCode: 307 } },
    }

    for (const fold of [true, false]) {
      vi.resetModules()
      const { matchRouteRules } = await load({ fold, routeRules })
      for (const path of ['/user/@alice/x', '/user/%40alice/x']) {
        expect(matchRouteRules(path), `${path} (fold: ${fold})`).toEqual({ headers: { 'x-alice': '1' } })
      }
      for (const path of ['/user/@bob/x', '/user/%40bob/x']) {
        expect(matchRouteRules(path), `${path} (fold: ${fold})`).toEqual({ headers: { 'x-bob': '1' } })
      }
      for (const path of ['/docs/c++/x', '/docs/c%2B%2B/x']) {
        expect(matchRouteRules(path), `${path} (fold: ${fold})`).toEqual({ redirect: { to: '/login', statusCode: 307 } })
      }
    }
  })

  it('matches pattern characters decoded from a key literally', async () => {
    const cases: Record<string, { matches: string[], misses: string[] }> = {
      '/%3Afoo/**': { matches: ['/:foo/x', '/%3Afoo/x'], misses: ['/other/x'] },
      '/a%3Ab': { matches: ['/a:b', '/a%3Ab'], misses: ['/afoo'] },
      '/g%28x%29': { matches: ['/g(x)', '/g%28x%29'], misses: ['/gx'] },
      '/b%7Bx%7D': { matches: ['/b{x}', '/b%7Bx%7D'], misses: ['/bx'] },
      '/v/%2A': { matches: ['/v/*', '/v/%2A'], misses: ['/v/x'] },
      '/w/%2A%2A': { matches: ['/w/**', '/w/%2A%2A'], misses: ['/w/x/y'] },
      '/p/:id%2B': { matches: ['/p/x+', '/p/x%2B'], misses: ['/p/x', '/p/x/y'] },
      '/q/:id(\\d+)%2B': { matches: ['/q/1+', '/q/1%2B'], misses: ['/q/1', '/q/1/2'] },
      '/m/%3Afoo%2B': { matches: ['/m/:foo+', '/m/%3Afoo%2B'], misses: ['/m/x', '/m/x/y', '/m/:foo'] },
      '/n/:id(\\d+)%3Az': { matches: ['/n/12:z', '/n/12%3Az'], misses: ['/n/ab:z', '/n/12z', '/n/12/z'] },
      '/k/a%3A:id': { matches: ['/k/a:1', '/k/a%3A1'], misses: ['/k/ax1', '/k/a:1/2'] },
      '/h/:id-c%2B%2Bx': { matches: ['/h/1-c++x', '/h/1-c%2B%2Bx'], misses: ['/h/1-cx', '/h/1-ccx'] },
      '/c/:id%2A': { matches: ['/c/1*', '/c/1%2A'], misses: ['/c/1', '/c/1x'] },
      '/s/a%2Ab': { matches: ['/s/a*b', '/s/a%2Ab'], misses: ['/s/axb', '/s/ab'] },
      '/t/%2A%2B': { matches: ['/t/*+', '/t/%2A%2B'], misses: ['/t/x', '/t/x+'] },
      '/u/%2A%2B%2B': { matches: ['/u/*++'], misses: ['/u/x', '/u/*+'] },
      '/l/:id%61': { matches: ['/l/xa', '/l/x%E2%80%A8a', '/l/x%0Aa'], misses: ['/l/a', '/l/x/a'] },
      '/z/%00%32%38': { matches: ['/z/%00%32%38', '/z/%0028'], misses: ['/z/(', '/z/28'] },
      '/y/:id%00g': { matches: ['/y/1%00g'], misses: ['/y/1g', '/y/1'] },
      '/rep/{%2B}+': { matches: ['/rep/+', '/rep/++', '/rep/%2B%2B'], misses: ['/rep/x', '/rep/'] },
      '/rep2/{!%2B}+': { matches: ['/rep2/!+', '/rep2/!+!+', '/rep2/!%2B'], misses: ['/rep2/!', '/rep2/!!', '/rep2/+'] },
      '/once/{%2B}': { matches: ['/once/+', '/once/%2B'], misses: ['/once/++', '/once/x'] },
      '/opt/{!%2B}?x': { matches: ['/opt/!+x', '/opt/x'], misses: ['/opt/!x', '/opt/!+!+x'] },
      '/lit/{.x}%2B': { matches: ['/lit/.x+', '/lit/.x%2B'], misses: ['/lit/.x', '/lit/.x.x', '/lit/ax', '/lit/.x++'] },
      '/lit2/{x}%2B': { matches: ['/lit2/x+', '/lit2/x%2B'], misses: ['/lit2/x', '/lit2/xx'] },
      '/lit3/{!x}%2B%2B': { matches: ['/lit3/!x++', '/lit3/!x%2B%2B'], misses: ['/lit3/!x', '/lit3/!x+', '/lit3/!x!x'] },
      '/i/:id%28x%29/a%40b': { matches: ['/i/1(x)/a@b', '/i/1%28x%29/a%40b'], misses: ['/i/1(x)/ab', '/i/1/a@b'] },
      '/f/:id(\\d+)%28x%29': { matches: ['/f/1(x)', '/f/1%28x%29'], misses: ['/f/a(x)', '/f/1x', '/f/1'] },
      '/g/%28x%29:id': { matches: ['/g/(x)1', '/g/%28x%291'], misses: ['/g/x1', '/g/(x)'] },
    }
    const routeRules = Object.fromEntries(Object.keys(cases).map(key => [key, { headers: { 'x-key': key } }]))

    for (const fold of [true, false]) {
      vi.resetModules()
      const { matchRouteRules } = await load({ fold, routeRules })
      for (const [key, { matches, misses }] of Object.entries(cases)) {
        for (const path of matches) {
          expect(matchRouteRules(path), `${key} at ${path} (fold: ${fold})`).toEqual({ headers: { 'x-key': key } })
        }
        for (const path of misses) {
          expect(matchRouteRules(path), `${key} at ${path} (fold: ${fold})`).toEqual({})
        }
      }
    }
  })

  it('matches encoded parentheses and braces in a param segment literally', async () => {
    const routeRules = {
      '/reports/**': { appMiddleware: { auth: true } },
      '/reports/:id%28draft%29': { appMiddleware: { auth: false } },
      '/reports/:id%7Bx%7D': { appMiddleware: { auth: false } },
    }

    for (const fold of [true, false]) {
      vi.resetModules()
      const { matchRouteRules } = await load({ fold, routeRules })
      for (const path of ['/reports/draft', '/reports/x', '/reports/1', '/reports/1/x', '/reports/(draft)', '/reports/1draft']) {
        expect(matchRouteRules(path), `${path} (fold: ${fold})`).toEqual({ appMiddleware: { auth: true } })
      }
      for (const path of ['/reports/1(draft)', '/reports/1%28draft%29', '/reports/1{x}', '/reports/1%7Bx%7D']) {
        expect(matchRouteRules(path), `${path} (fold: ${fold})`).toEqual({ appMiddleware: { auth: false } })
      }
    }
  })

  it('matches an encoded `+` after a brace group literally', async () => {
    const routeRules = {
      '/reports/**': { appMiddleware: { auth: true } },
      '/reports/{.public}%2B': { appMiddleware: { auth: false } },
    }

    for (const fold of [true, false]) {
      vi.resetModules()
      const { matchRouteRules } = await load({ fold, routeRules })
      for (const path of ['/reports/.public', '/reports/xpublic', '/reports/.public.public', '/reports/1']) {
        expect(matchRouteRules(path), `${path} (fold: ${fold})`).toEqual({ appMiddleware: { auth: true } })
      }
      for (const path of ['/reports/.public+', '/reports/.public%2B']) {
        expect(matchRouteRules(path), `${path} (fold: ${fold})`).toEqual({ appMiddleware: { auth: false } })
      }
    }
  })

  it('merges matching rules with the most specific taking precedence', async () => {
    const { matchRouteRules } = await load({
      routeRules: {
        '/**': { headers: { 'x-a': 'all' } },
        '/blog/**': { headers: { 'x-a': 'blog', 'x-b': 'blog' } },
        '/blog/post': { ssr: false },
      },
    })
    expect(matchRouteRules('/Blog/Post')).toEqual({ ssr: false, headers: { 'x-a': 'blog', 'x-b': 'blog' } })
  })

  it('resolves rules for a payload request from its page route and the payload rules', async () => {
    const { matchRouteRules, resolveRequestRouteRules } = await load({
      baseURL: '/base/',
      routeRules: {
        '/**': { ssr: true },
        '/s/**': { headers: { 'cache-control': 'private, no-store' } },
        '/s/:section/:id': { headers: { 'cache-control': 'public, max-age=600' } },
        '/s/me': { isr: 60, headers: { 'x-page': '1' } },
        '/s/me/_payload.json': { headers: { 'x-payload': '1' } },
        '/spa/**': { ssr: false, isr: 60 },
        '/trailing/': { isr: 60 },
      },
    })
    const pageRules = { ssr: true, isr: 60, headers: { 'cache-control': 'private, no-store', 'x-page': '1', 'x-payload': '1' } }
    expect(resolveRequestRouteRules(event('/base/s/me/_payload.json?_b=1'))).toEqual(pageRules)
    expect(resolveRequestRouteRules(event('/base/S/Me/_payload.json'))).toEqual(pageRules)
    expect(resolveRequestRouteRules(event('/base/trailing/_payload.json'))).toEqual({ ssr: true, isr: 60 })

    for (const path of ['/s/other/_payload.json', '/spa/page/_payload.json', '/s/me/_payload.json/x']) {
      expect(resolveRequestRouteRules(event(`/base${path}`))).toEqual(matchRouteRules(path))
    }
  })

  it('resolves rules for a payload url that h3 dispatches to a server handler as a page', async () => {
    const routeRules = {
      '/**': { ssr: true },
      '/api/**': { isr: 60, headers: { 'x-rule': 'parent' } },
      '/api/:id': { headers: { 'x-rule': 'child' } },
    }
    const served = await load({ routeRules, serverHandlerRoutes: [['/api/:id', 'all', false], ['/**', 'all', true]] })
    expect(served.resolveRequestRouteRules(event('/api/_payload.json'))).toEqual({ ssr: true, isr: 60, headers: { 'x-rule': 'child' } })
    expect(served.resolveRequestRouteRules(event('/api/_payload.json?x=1'))).toEqual({ ssr: true, isr: 60, headers: { 'x-rule': 'child' } })

    vi.resetModules()
    const rendered = await load({ routeRules, serverHandlerRoutes: [['/api/:id', 'post', false], ['/**', 'all', true]] })
    expect(rendered.resolveRequestRouteRules(event('/api/_payload.json'))).toEqual({ ssr: true, isr: 60, headers: { 'x-rule': 'parent' } })
    expect(rendered.resolveRequestRouteRules(event('/api/_payload.json', {}, 'POST'))).toEqual({ ssr: true, isr: 60, headers: { 'x-rule': 'child' } })
  })

  it('resolves rules for a payload url as a page when no handler matches it and there is no renderer', async () => {
    const routeRules = {
      '/**': { ssr: true },
      '/api/**': { isr: 60, headers: { 'x-rule': 'parent' } },
      '/api/:id': { headers: { 'x-rule': 'child' } },
    }
    const { resolveRequestRouteRules } = await load({ routeRules, serverHandlerRoutes: [['/api/:id/x', 'all', false]] })
    expect(resolveRequestRouteRules(event('/api/_payload.json'))).toEqual({ ssr: true, isr: 60, headers: { 'x-rule': 'child' } })
  })

  it('resolves rules for a payload url that h3 may dispatch to a server handler or the renderer without caching', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/api': { headers: { 'x-page': 'api' } },
        '/api/**': { isr: 60 },
        '/api/:id': { headers: { 'x-rule': 'child' } },
      },
      serverHandlerRoutes: [['/api/:id', 'post', false], ['/api/**', 'get', false], ['/**', 'all', true]],
    })
    expect(resolveRequestRouteRules(event('/api/_payload.json'))).toEqual({ ssr: true, headers: { 'x-page': 'api', 'x-rule': 'child', 'cache-control': 'private, no-store' } })
    expect(resolveRequestRouteRules(event('/api/_payload.json', {}, 'PUT'))).toEqual({ ssr: true, isr: 60, headers: { 'x-page': 'api' } })
  })

  it('resolves cors headers for a payload url that h3 may dispatch to a server handler or the renderer only when both agree', async () => {
    const partner = { 'access-control-allow-origin': 'https://partner.example', 'access-control-allow-credentials': 'true' }
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/api': { isr: 60, headers: { 'x-page': 'api' } },
        '/api/:id': { headers: { ...partner, 'x-rule': 'child' } },
        '/shared/**': { isr: 60, headers: partner },
      },
      serverHandlerRoutes: [['/api/:id', 'put', false], ['/api/**', 'get', false], ['/shared/:id', 'put', false], ['/shared/**', 'get', false], ['/**', 'all', true]],
    })
    expect(resolveRequestRouteRules(event('/api/_payload.json'))).toEqual({ ssr: true, headers: { 'x-page': 'api', 'x-rule': 'child', 'cache-control': 'private, no-store' } })
    expect(resolveRequestRouteRules(event('/shared/_payload.json'))).toEqual({ ssr: true, headers: { ...partner, 'cache-control': 'private, no-store' } })
  })

  it('resolves cors headers for a payload url only when they agree with its page while h3 may dispatch it to a fallback stored for another path', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/a/:id': { headers: { 'access-control-allow-origin': 'https://partner.example', 'access-control-allow-credentials': 'true' } },
        '/a': { isr: 60, headers: { 'x-page': 'a' } },
      },
      serverHandlerRoutes: [['/a/**', 'get', false], ['/:id/_payload.json', 'all', false], ['/**', 'all', true]],
    })
    expect(resolveRequestRouteRules(event('/a/_payload.json', {}, 'OPTIONS'))).toEqual({ ssr: true, headers: { 'x-page': 'a', 'cache-control': 'private, no-store' } })
  })

  it('resolves cors headers for a path whose readings match different rules only when every reading agrees', async () => {
    const { matchRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/a/**': { headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'x-rule': 'a' } },
        '/api/**': { headers: { 'access-control-allow-headers': '*' } },
      },
    })
    expect(matchRouteRules('/a/../api/x')).toEqual({ ssr: true, headers: { 'access-control-allow-headers': '*', 'x-rule': 'a' } })
  })

  it('resolves a cors header for a path whose readings match different rules only when every reading has the value of all of them', async () => {
    const { matchRouteRules } = await load({
      routeRules: {
        '/a/**': { headers: { 'access-control-allow-origin': 'https://a.example' } },
        '/:p/:q/a/**': { headers: { 'access-control-allow-origin': '*' } },
        '/b/**': { headers: { 'access-control-allow-origin': 'https://a.example' } },
        '/b/:q/b/**': { headers: { 'access-control-allow-origin': '*' } },
      },
    })
    expect(matchRouteRules('/a/c/b/a')).toEqual({ headers: { 'access-control-allow-origin': 'https://a.example' } })
    expect(matchRouteRules('/a/../a/c/b/a')).toEqual({ headers: { 'access-control-allow-origin': 'https://a.example' } })
    expect(matchRouteRules('/b/../b/c')).toEqual({})
  })

  it('compares the last spelling of a cors header across readings', async () => {
    const { matchRouteRules } = await load({
      routeRules: {
        '/**': { headers: { 'access-control-allow-origin': '*' } },
        '/a/**': { headers: { 'Access-Control-Allow-Origin': 'https://a.example' } },
        '/a/x': { headers: { 'Access-Control-Allow-Origin': 'https://b.example' } },
      },
    })
    expect(matchRouteRules('/a/x')).toEqual({ headers: { 'access-control-allow-origin': '*', 'Access-Control-Allow-Origin': 'https://b.example' } })
    expect(matchRouteRules('/a//x')).toEqual({})
  })

  it('resolves a private cache-control header for a path whose readings match different cache-control headers', async () => {
    const { matchRouteRules } = await load({
      routeRules: {
        '/:p/:q/:r/**': { headers: { 'cache-control': 'public, max-age=60' } },
        '/a/**': { headers: { 'cache-control': 'public, max-age=60', 'x-rule': 'a' } },
      },
    })
    expect(matchRouteRules('/b/b')).toEqual({})
    expect(matchRouteRules('/b/b/.')).toEqual({ headers: { 'cache-control': 'private, no-store' } })
    expect(matchRouteRules('/a/./b')).toEqual({ headers: { 'cache-control': 'public, max-age=60', 'x-rule': 'a' } })
  })

  it('resolves rules for a path without its query', async () => {
    const { matchRouteRules } = await load({ routeRules: { '/:p/:q': { headers: { 'x-frame-options': 'DENY' } } } })
    expect(matchRouteRules('/a/b?x=1')).toEqual({ headers: { 'x-frame-options': 'DENY' } })
    expect(matchRouteRules('/a/b/?x=1')).toEqual({ headers: { 'x-frame-options': 'DENY' } })
    expect(matchRouteRules('/_payload.json?x=1')).toEqual(matchRouteRules('/_payload.json'))
  })

  it('resolves rules for a payload request with dot segments or repeated slashes without caching or the rules of deeper keys', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/s/**': { headers: { 'cache-control': 'private, no-store' } },
        '/s/:section/:id': { swr: 600, headers: { 'cache-control': 'public, max-age=600' } },
        '/s/me': { isr: 60 },
      },
    })
    expect(resolveRequestRouteRules(event('/s/me/_payload.json'))).toEqual({ ssr: true, isr: 60, headers: { 'cache-control': 'private, no-store' } })
    for (const path of ['/s/me/%2e/_payload.json', '/s/me/./_payload.json', '/s/me//_payload.json', '/s/x/../me/_payload.json']) {
      expect(resolveRequestRouteRules(event(path)), path).toEqual({ ssr: true, headers: { 'cache-control': 'private, no-store' } })
    }
  })

  it('resolves rules for a payload request from a payload key with a trailing slash', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true, isr: 60 },
        '/s/_payload.json/': { headers: { 'x-payload': '1' } },
      },
    })
    expect(resolveRequestRouteRules(event('/s/_payload.json'))).toEqual({ ssr: true, isr: 60, headers: { 'x-payload': '1' } })
  })

  it('resolves rules for a request without the rules of deeper dynamic keys', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/s/**': { headers: { 'cache-control': 'private, no-store' } },
        '/s/:section/:id': { swr: 600 },
        '/s/:other/y': { headers: { 'x-y': '1' } },
      },
    })
    expect(resolveRequestRouteRules(event('/s/me'))).toEqual({ headers: { 'cache-control': 'private, no-store' } })
    expect(resolveRequestRouteRules(event('/s/me/x'))).toEqual({ swr: 600, headers: { 'cache-control': 'private, no-store' } })
    expect(resolveRequestRouteRules(event('/s/me/y'))).toEqual({ swr: 600, headers: { 'cache-control': 'private, no-store', 'x-y': '1' } })
  })

  it('resolves rules for a `_payload.json` path without the payload rules generated from other keys', async () => {
    const { matchRouteRules, resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/s/:id': { isr: 60, headers: { 'cache-control': 'public, max-age=3600' } },
        '/s/:id/_payload.json': { isr: 60, headers: { 'cache-control': 'public, max-age=3600' } },
        '/s/me/**': { headers: { 'cache-control': 'private, no-store' } },
        '/s/spa': { ssr: false },
      },
      generatedPayloadKeys: ['/s/:id/_payload.json'],
      dynamicPayloadKeys: ['/s/:id/_payload.json'],
    })
    expect(matchRouteRules('/s/me').headers).toEqual({ 'cache-control': 'private, no-store' })
    expect(resolveRequestRouteRules(event('/s/me/_payload.json'))).toEqual(matchRouteRules('/s/me'))
    expect(resolveRequestRouteRules(event('/s/other/_payload.json'))).toEqual(matchRouteRules('/s/other'))
    expect(resolveRequestRouteRules(event('/s/spa/_payload.json'))).toEqual({ ssr: true })
  })

  it('resolves rules for the payload requests of a trailing optional param as for its pages', async () => {
    const { matchRouteRules, resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/blog/:slug?': { isr: 60, headers: { 'x-winner': 'optional', 'x-optional': '1' } },
        '/blog': { headers: { 'x-winner': 'index', 'x-index': '1' } },
        '/blog/:slug': { headers: { 'x-winner': 'slug', 'x-slug': '1' } },
      },
    })
    expect(resolveRequestRouteRules(event('/blog/_payload.json'))).toEqual(matchRouteRules('/blog'))
    expect(resolveRequestRouteRules(event('/blog/hello/_payload.json'))).toEqual(matchRouteRules('/blog/hello'))
    expect(matchRouteRules('/blog').headers).toEqual({ 'x-winner': 'index', 'x-index': '1', 'x-optional': '1' })
  })

  it('resolves rules for the payload request of a trailing optional param in the order of its page keys', async () => {
    const { matchRouteRules, resolveRequestRouteRules } = await load({
      routeRules: {
        '/:o?': { ssr: true, isr: 60, headers: { 'x-winner': 'optional' } },
        '/a/**': { headers: { 'x-winner': 'a' } },
        '/:p/:q/**': { headers: { 'x-extra': '1' } },
      },
    })
    expect(matchRouteRules('/a').headers).toEqual({ 'x-winner': 'a' })
    expect(resolveRequestRouteRules(event('/a/_payload.json'))).toEqual(matchRouteRules('/a'))
  })

  it('resolves rules for a payload request against page keys that differ only in case in their authored order', async () => {
    for (const [first, second] of [['/account/:id', '/Account/:id'], ['/Account/:id', '/account/:id']]) {
      vi.resetModules()
      const { matchRouteRules, resolveRequestRouteRules } = await load({
        routeRules: {
          '/**': { ssr: true },
          [first!]: { isr: 60, headers: { 'x-rule': 'first' } },
          [second!]: { headers: { 'x-rule': 'second' } },
        },
      })
      expect(matchRouteRules('/account/123').headers).toEqual({ 'x-rule': 'second' })
      expect(resolveRequestRouteRules(event('/account/123/_payload.json'))).toEqual(matchRouteRules('/account/123'))
    }
  })

  it('resolves rules for a payload request with the rules authored for it over page keys that differ only in case', async () => {
    const { matchRouteRules, resolveRequestRouteRules } = await load({
      routeRules: {
        '/a': { ssr: true, isr: 60, headers: { 'cache-control': 'public, max-age=3600', 'x-rule': 'lower' } },
        '/A': { headers: { 'cache-control': 'private, no-store', 'x-rule': 'upper' } },
        '/a/_payload.json': { headers: { 'x-rule': 'payload' } },
      },
    })
    expect(matchRouteRules('/a').headers).toEqual({ 'cache-control': 'private, no-store', 'x-rule': 'upper' })
    expect(resolveRequestRouteRules(event('/a/_payload.json')).headers).toEqual({ 'cache-control': 'private, no-store', 'x-rule': 'payload' })
  })

  it('resolves rules for a payload request as for its page regardless of rules authored for other payload URLs', async () => {
    for (const authored of [{}, { '/z/_payload.json': { headers: { 'x-z': '1' } } }] as Array<Record<string, { headers: Record<string, string> }>>) {
      vi.resetModules()
      const { matchRouteRules, resolveRequestRouteRules } = await load({
        routeRules: {
          '/**': { ssr: true, isr: 60 },
          '/x': { headers: { 'x-parent': '1' } },
          '/x/_payload.json': { headers: { 'x-parent': '1' } },
          ...authored,
        },
        generatedPayloadKeys: ['/x/_payload.json'],
      })
      expect(matchRouteRules('/x/_PAYLOAD.json').headers).toEqual({ 'x-parent': '1' })
      expect(resolveRequestRouteRules(event('/x/_PAYLOAD.json/_payload.json'))).toEqual(matchRouteRules('/x/_PAYLOAD.json'))
    }
  })

  it('leaves out the payload rules derived from a trailing optional param for a request an ordinary handler serves', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/blog/:slug?': { headers: { 'cache-control': 'public, max-age=3600' } },
        '/blog/:slug/_payload.json': { headers: { 'cache-control': 'public, max-age=3600' } },
        '/blog/_payload.json': { headers: { 'cache-control': 'public, max-age=3600' } },
        '/blog/:id': { headers: { 'cache-control': 'private, no-store' } },
      },
      generatedPayloadKeys: ['/blog/:slug/_payload.json', '/blog/_payload.json'],
      dynamicPayloadKeys: ['/blog/:slug/_payload.json', '/blog/_payload.json'],
      serverHandlerRoutes: [['/blog/:id', 'all', false], ['/**', 'all', true]],
    })
    expect(resolveRequestRouteRules(event('/blog/_payload.json'))).toEqual({ headers: { 'cache-control': 'private, no-store' } })
  })

  it('resolves the generated payload rules of a page with an escaped `*` for its payload file', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/s/\\*': { prerender: true, headers: { 'x-rule': 'star' } },
        '/s/\\*/_payload.json': { headers: { 'x-rule': 'star' } },
      },
      generatedPayloadKeys: ['/s/\\*/_payload.json'],
    })
    expect(resolveRequestRouteRules(event('/s/*'))).toEqual({ ssr: true, prerender: true, headers: { 'x-rule': 'star' } })
    expect(resolveRequestRouteRules(event('/s/*/_payload.json'))).toEqual({ ssr: true, headers: { 'x-rule': 'star' } })
    expect(resolveRequestRouteRules(event('/s/x/_payload.json'))).toEqual({ ssr: true })
  })

  it('resolves rules for a payload request from payload keys that differ only in placeholder names', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/s/:a': { isr: 60 },
        '/s/:a/_payload.json': { headers: { 'x-payload': '1' } },
        '/s/:b/x/_payload.json': { headers: { 'x-deep': '1' } },
      },
    })
    expect(resolveRequestRouteRules(event('/s/me/_payload.json'))).toEqual({ ssr: true, isr: 60, headers: { 'x-payload': '1' } })
  })

  it('resolves rules for a request without the base URL or query', async () => {
    const { resolveRequestRouteRules } = await load({
      baseURL: '/base/',
      routeRules: { '/admin': { ssr: false } },
    })
    expect(resolveRequestRouteRules(event('/base/Admin?x=1'))).toEqual({ ssr: false })
  })

  it('resolves rules for a request without the built base URL when the runtime config has another', async () => {
    const { resolveRequestRouteRules } = await load({
      baseURL: '/other/',
      buildTimeValues: { 'app.baseURL': '/prefix/' },
      routeRules: { '/admin': { ssr: false } },
    })
    expect(resolveRequestRouteRules(event('/prefix/admin'))).toEqual({ ssr: false })
  })

  it('resolves rules for a request path with dot segments', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/dashboard': { headers: { 'x-frame-options': 'DENY' } },
        '/old': { redirect: { to: '/new', statusCode: 307 } },
      },
    })
    for (const path of ['/./dashboard', '/x/../dashboard', '/dashboard/.', '/%2e/dashboard', '/x/%2E%2e/dashboard']) {
      expect(resolveRequestRouteRules(event(path))).toEqual({ headers: { 'x-frame-options': 'DENY' } })
    }
    for (const path of ['/./old', '/old/.', '/%2e%2e/old', '/a/b/../../old?x=1']) {
      expect(resolveRequestRouteRules(event(path))).toEqual({ redirect: { to: '/new', statusCode: 307 } })
    }
  })

  it('resolves rules for a request path with dot segments as h3 routes it to a handler', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/api/admin/**': { headers: { 'x-admin': '1' } },
        '/api': { headers: { 'x-api': '1' } },
      },
    })
    for (const path of ['/api/admin/..', '/api/admin/%2e%2E', '/API/admin/x/../..', '/api/admin/..?x=1']) {
      expect(resolveRequestRouteRules(event(path)), path).toEqual({ headers: { 'x-admin': '1', 'x-api': '1' } })
    }
  })

  it('resolves rules for a request path with encoded slashes', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { headers: { 'x-a': 'all' } },
        '/admin/**': { redirect: { to: '/login', statusCode: 307 } },
        '/content/admin/secret': { headers: { 'x-a': 'secret' } },
        '/users/*': { headers: { 'x-a': 'user' } },
      },
    })
    for (const path of ['/admin%2Fx', '/admin%2fx', '/Admin%2Fx/y', '/x/..%2Fadmin%2Fy']) {
      expect(resolveRequestRouteRules(event(path)), path).toEqual({ headers: { 'x-a': 'all' }, redirect: { to: '/login', statusCode: 307 } })
    }
    expect(resolveRequestRouteRules(event('/content/admin%2Fsecret?x=%2F'))).toEqual({ headers: { 'x-a': 'secret' } })
    expect(resolveRequestRouteRules(event('/users/a%2Fb'))).toEqual({ headers: { 'x-a': 'user' } })
    expect(resolveRequestRouteRules(event('/admin%252Fx'))).toEqual({ headers: { 'x-a': 'all' } })
  })

  it('resolves the rules of a page for its payload when a param has reserved characters', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/docs/**': { ssr: true, isr: 60 },
        '/docs/:id': { headers: { 'x-docs': '1' } },
        '/docs/c#': { headers: { 'x-c': '1' } },
        '/docs/100%': { headers: { 'x-percent': '1' } },
      },
    })
    for (const path of ['/docs/a', '/docs/a#', '/docs/a#b', '/docs/a\\b', '/docs/a\\..', '/docs/\t', '/docs/\n', '/docs/a%25b', '/docs/é', '/docs/c#', '/docs/100%25']) {
      const rules = resolveRequestRouteRules(event(path))
      expect(rules, path).toMatchObject({ headers: { 'x-docs': '1' } })
      expect(resolveRequestRouteRules(event(`${path}/_payload.json`)), `${path}/_payload.json`).toEqual(rules)
    }
  })

  it('resolves rules for a request path with repeated slashes', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { headers: { 'x-a': 'all' } },
        '/admin/**': { redirect: { to: '/login', statusCode: 307 } },
        '/content/admin/secret': { headers: { 'x-a': 'secret' } },
      },
    })
    for (const path of ['//admin/x', '///admin/x', '/%2Fadmin/x', '//Admin%2Fx']) {
      expect(resolveRequestRouteRules(event(path)), path).toEqual({ headers: { 'x-a': 'all' }, redirect: { to: '/login', statusCode: 307 } })
    }
    expect(resolveRequestRouteRules(event('/content//admin/secret'))).toEqual({ headers: { 'x-a': 'secret' } })
  })

  it('takes the strip base of wildcard redirect and proxy rules from the request path', async () => {
    const routeRules = {
      '/old/**': { redirect: { to: '/new/**', statusCode: 307, _redirectStripBase: '/old' } },
      '/api/**': { proxy: { to: 'https://example.com/**', _proxyStripBase: '/api' } },
      '/**': { redirect: { to: '/fallback/**', statusCode: 307, _redirectStripBase: '' } },
    }
    const { resolveRequestRouteRules } = await load({ routeRules })
    expect(resolveRequestRouteRules(event('/OLD/A/b?x=1')).redirect).toEqual({ to: '/new/**', statusCode: 307, _redirectStripBase: '/OLD' })
    expect(resolveRequestRouteRules(event('/Api/Users')).proxy).toEqual({ to: 'https://example.com/**', _proxyStripBase: '/Api' })
    expect(resolveRequestRouteRules(event('/old/a')).redirect).toEqual({ to: '/new/**', statusCode: 307, _redirectStripBase: '/old' })
    expect(resolveRequestRouteRules(event('/x/../OLD/a')).redirect).toEqual({ to: '/new/**', statusCode: 307, _redirectStripBase: '/old' })
    expect(resolveRequestRouteRules(event('//old/a')).redirect).toEqual({ to: '/new/**', statusCode: 307, _redirectStripBase: '//old' })
    expect(resolveRequestRouteRules(event('/%2FOLD/a')).redirect).toEqual({ to: '/new/**', statusCode: 307, _redirectStripBase: '/%2FOLD' })
    expect(resolveRequestRouteRules(event('//Api/users')).proxy).toEqual({ to: 'https://example.com/**', _proxyStripBase: '//Api' })
    expect(resolveRequestRouteRules(event('/Other')).redirect).toEqual({ to: '/fallback/**', statusCode: 307, _redirectStripBase: '' })
    expect(routeRules['/old/**'].redirect._redirectStripBase).toBe('/old')

    vi.resetModules()
    const sensitive = await load({ fold: false, routeRules })
    expect(sensitive.resolveRequestRouteRules(event('/OLD/a')).redirect).toEqual({ to: '/fallback/**', statusCode: 307, _redirectStripBase: '' })
  })

  it('takes the strip base of wildcard rules under a base URL from the request path', async () => {
    const { resolveRequestRouteRules } = await load({
      baseURL: '/base/',
      routeRules: {
        '/old/**': { redirect: { to: '/new/**', statusCode: 307, _redirectStripBase: '/old' } },
        '/**': { proxy: { to: 'https://example.com/**', _proxyStripBase: '' } },
      },
    })
    expect(resolveRequestRouteRules(event('/base/OLD/a'))).toEqual({
      redirect: { to: '/new/**', statusCode: 307, _redirectStripBase: '/base/OLD' },
      proxy: { to: 'https://example.com/**', _proxyStripBase: '/base' },
    })
  })

  it('takes the strip base of a wildcard rule from a request path with an encoded slash inside it', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: { '/old/sub/**': { redirect: { to: '/new/**', statusCode: 307, _redirectStripBase: '/old/sub' } } },
    })
    expect(resolveRequestRouteRules(event('/OLD%2FSub/a')).redirect).toEqual({ to: '/new/**', statusCode: 307, _redirectStripBase: '/OLD%2FSub' })
  })

  it('takes the strip base of a wildcard proxy rule from the request path alongside a redirect rule without one', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/api/**': { proxy: { to: 'https://example.com/**', _proxyStripBase: '/api' } },
        '/api/old': { redirect: { to: '/new', statusCode: 307 } },
      },
    })
    expect(resolveRequestRouteRules(event('/Api/old'))).toEqual({
      redirect: { to: '/new', statusCode: 307 },
      proxy: { to: 'https://example.com/**', _proxyStripBase: '/Api' },
    })
  })

  it('reuses rules already resolved for a request', async () => {
    const { getRouteRules } = await load({ routeRules: { '/admin': { ssr: false } } })
    const resolved = { noScripts: true }
    expect(getRouteRules(event('/admin', { _nitro: { routeRules: resolved } }))).toBe(resolved)

    const fresh = event('/Admin')
    expect(getRouteRules(fresh)).toEqual({ ssr: false })
    expect(fresh.context._nitro.routeRules).toEqual({ ssr: false })
  })

  it('does not cache a path whose readings match different rules, and turns `ssr` off when any reading does', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/y/:section/:id': { ssr: false },
        '/y/:section/:id/:tab': { ssr: true, swr: 600 },
        '/w/**': { headers: { 'x-rule': 'catch-all' } },
        '/w/:section/:id': { headers: { 'cache-control': 'private, no-store', 'x-rule': 'detail' } },
        '/w/:section/:id/:tab': { swr: 600, headers: { 'cache-control': 'public, max-age=600', 'x-rule': 'tab' } },
        '/z/admin/**': { cache: { maxAge: 60 } },
      },
    })
    expect(resolveRequestRouteRules(event('/z/admin/..')), 'the page `/z`').not.toHaveProperty('cache')
    expect(resolveRequestRouteRules(event('/z/admin/x'))).toMatchObject({ cache: { maxAge: 60 } })
    expect(resolveRequestRouteRules(event('/y/me/x'))).toMatchObject({ ssr: false })
    expect(resolveRequestRouteRules(event('/y/me/x%2Fy')), 'the page `/y/:section/:id`').toMatchObject({ ssr: false })
    expect(resolveRequestRouteRules(event('/y/me/x%2Fy')), 'the page `/y/:section/:id`').not.toHaveProperty('swr')
    expect(resolveRequestRouteRules(event('/w/me/x%2Fy')), 'the page `/w/:section/:id`').not.toHaveProperty('swr')
    expect(resolveRequestRouteRules(event('/w/me/x%2Fy')).headers, 'the page `/w/:section/:id`').toMatchObject({ 'cache-control': 'private, no-store' })
    expect(resolveRequestRouteRules(event('/w/me/x/y'))).toMatchObject({ swr: 600, headers: { 'cache-control': 'public, max-age=600' } })
  })

  it('applies the headers of a prerendered page to its payload file', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/pre': { prerender: true, headers: { 'x-rule': 'pre', 'cache-control': 'public, max-age=600' } },
        '/pre/_payload.json': { headers: { 'x-rule': 'pre', 'cache-control': 'public, max-age=600' } },
      },
      generatedPayloadKeys: ['/pre/_payload.json'],
    })
    expect(resolveRequestRouteRules(event('/pre/_payload.json'))).toEqual({ headers: { 'x-rule': 'pre', 'cache-control': 'public, max-age=600' } })
  })

  it('applies the rules of a payload url as written, without caching and with a private cache-control header, when it is spelled with dot segments or repeated slashes', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/**': { ssr: true },
        '/admin/**': { redirect: { to: '/login', statusCode: 307 }, headers: { 'x-admin': '1' } },
        '/public': { isr: 60, headers: { 'cache-control': 'public, max-age=60' } },
      },
    })
    expect(resolveRequestRouteRules(event('/public/_payload.json'))).toEqual({ ssr: true, isr: 60, headers: { 'cache-control': 'public, max-age=60' } })
    for (const path of ['/admin/../public/_payload.json', '/admin/x/../../public/_payload.json']) {
      expect(resolveRequestRouteRules(event(path)), path).toEqual({ ssr: true, redirect: { to: '/login', statusCode: 307 }, headers: { 'x-admin': '1', 'cache-control': 'private, no-store' } })
    }
    expect(resolveRequestRouteRules(event('/public//_payload.json'))).toEqual({ ssr: true, headers: { 'cache-control': 'private, no-store' } })
  })

  it('does not cache a path with an encoded slash and dot segments under the rules of the path it resolves to', async () => {
    const { resolveRequestRouteRules } = await load({
      routeRules: {
        '/b/**': { headers: { 'x-rule': 'catch-all' } },
        '/b/:section': { swr: 60 },
      },
    })
    expect(resolveRequestRouteRules(event('/b/me'))).toEqual({ headers: { 'x-rule': 'catch-all' }, swr: 60 })
    expect(resolveRequestRouteRules(event('/b/x/..%2Fme')), 'the page `/b/:section/:id`').toEqual({ headers: { 'x-rule': 'catch-all' } })
  })
})

describe('route rule keys with percent-encoded text', () => {
  const encodeEvery = (text: string) => [...new TextEncoder().encode(text)].map(byte => '%' + byte.toString(16).padStart(2, '0')).join('')
  const text = fc.oneof(fc.string({ minLength: 1 }), fc.stringMatching(/^[!$&'()*+,:;=@{}[\]^|a-z0-9_.~-]+$/))
    .filter(text => !/[/?#\\%\t\n\r\uFFFD-\uFFFF]/.test(text) && text !== '.' && text !== '..')
  const matcher = (route: string, fold: boolean) => {
    const router = createNormalizedRouteRulesRouter([{ route, data: { key: true } }], '', fold)
    return (path: string) => router.matchAll('', normalizeRouteRulePath(path, fold))
  }

  it('matches a percent-encoded segment only at the path it encodes', () => {
    fc.assert(fc.property(text, fc.boolean(), (text, fold) => {
      const match = matcher(`/k/${encodeEvery(text)}/v`, fold)
      expect(match(`/k/${text}/v`)).toEqual([{ key: true }])
      expect(match(`/k/${encodeEvery(text)}/v`)).toEqual([{ key: true }])
      expect(match(`/k/${text}z/v`)).toEqual([])
      expect(match(`/k/z${text}/v`)).toEqual([])
    }), { numRuns: 1000 })
  })

  it('matches percent-encoded text after a param only as that text', () => {
    fc.assert(fc.property(text, fc.boolean(), (text, fold) => {
      const match = matcher(`/k/:id${encodeEvery(text)}/v`, fold)
      expect(match(`/k/x${text}/v`)).toEqual([{ key: true }])
      expect(match(`/k/x${encodeEvery(text)}/v`)).toEqual([{ key: true }])
      expect(match(`/k/${text}/v`)).toEqual([])
      expect(match('/k/x/v')).toEqual([])
    }), { numRuns: 1000 })
  })
})
