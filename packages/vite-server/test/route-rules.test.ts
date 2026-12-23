import { describe, expect, it, vi } from 'vitest'
import { logger } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'

import { addRouteRulesTemplate, createRouteRulesMatcher, needsRouteRuleReadings } from '../src/route-rules'
import { createFetchHandler } from '../src/runtime/renderer.ts'
import { evaluateRouteRulesMatcher } from './route-rules-matcher.ts'

const { templates } = vi.hoisted(() => ({ templates: [] as Array<{ getContents: (ctx: { nuxt: Nuxt }) => string }> }))

vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<typeof import('nuxt/internal/renderer-config')>(),
  NUXT_CSP: true,
}))

vi.mock('@nuxt/kit', async importOriginal => ({
  ...await importOriginal<typeof import('@nuxt/kit')>(),
  tryUseNitro: () => undefined,
  addTemplate: (template: { getContents: (ctx: { nuxt: Nuxt }) => string }) => {
    templates.push(template)
    return { dst: 'route-rules.mjs' }
  },
}))

function compileMatcher (routeRules: Record<string, Record<string, unknown>>, { baseURL = '/', sensitive = true } = {}) {
  templates.length = 0
  addRouteRulesTemplate()
  const nuxt = { options: { routeRules, app: { baseURL }, router: { options: { sensitive } } } } as unknown as Nuxt
  return evaluateRouteRulesMatcher(templates[0]!.getContents({ nuxt }))
}

describe('vite server route rules matcher', () => {
  it('resolves method-scoped rules for the request method', () => {
    const match = compileMatcher({
      '/api/**': { headers: { 'x-all': '1', 'x-scope': 'all' } },
      'GET /api/**': { headers: { 'x-scope': 'get' } },
      'POST /api/**': { headers: { 'x-scope': 'post' } },
      'HEAD /api/head': { headers: { 'x-head': '1' } },
      'GET /old': { redirect: '/new' },
    })

    expect(match('/api/users').headers).toEqual({ 'x-all': '1', 'x-scope': 'get' })
    expect(match('/api/users', 'GET').headers).toEqual({ 'x-all': '1', 'x-scope': 'get' })
    expect(match('/api/users', 'post').headers).toEqual({ 'x-all': '1', 'x-scope': 'post' })
    expect(match('/api/users', 'PUT').headers).toEqual({ 'x-all': '1', 'x-scope': 'all' })
    expect(match('/api/users', 'HEAD').headers).toEqual({ 'x-all': '1', 'x-scope': 'get' })
    expect(match('/api/head', 'HEAD').headers).toEqual({ 'x-all': '1', 'x-scope': 'get', 'x-head': '1' })
    expect(match('/api/head', 'GET').headers).toEqual({ 'x-all': '1', 'x-scope': 'get' })

    expect(match('/old', 'GET').redirect).toMatchObject({ to: '/new' })
    expect(match('/old', 'HEAD').redirect).toMatchObject({ to: '/new' })
    expect(match('/old', 'POST')).not.toHaveProperty('redirect')
  })

  it('matches the route rules a module declares a key for', () => {
    const match = compileMatcher({
      '/**': { fonts: { families: ['Inter'] } },
      '/blog/**': { fonts: { default: 'Inter' } },
    })

    expect(match('/blog/post')).toEqual({ fonts: { families: ['Inter'], default: 'Inter' } })
    expect(match('/about')).toEqual({ fonts: { families: ['Inter'] } })
  })

  it('matches a rule key that is not an identifier', () => {
    const match = compileMatcher({ '/**': { 'my-module': { enabled: true } } })

    expect(match('/')).toEqual({ 'my-module': { enabled: true } })
  })

  it('matches the decodable segments of a path containing an escape that cannot be decoded', () => {
    for (const sensitive of [true, false]) {
      const match = compileMatcher({
        '/école/**': { headers: { 'x-ecole': '1' } },
        '/admin/**': { headers: { 'x-admin': '1' } },
      }, { sensitive })

      for (const path of ['/%C3%A9cole/x/%', '/%c3%a9cole/x/%', '/%C3%A9cole/x/%FF']) {
        expect(match(path).headers, `${path} (sensitive: ${sensitive})`).toEqual({ 'x-ecole': '1' })
      }
      for (const path of ['/%61dmin/x/%', '/%61dmin/%C3']) {
        expect(match(path).headers, `${path} (sensitive: ${sensitive})`).toEqual({ 'x-admin': '1' })
      }
    }
  })

  it('matches reserved characters in a key however the request spells them', () => {
    for (const sensitive of [true, false]) {
      const match = compileMatcher({
        '/user/@alice/**': { headers: { 'x-alice': '1' } },
        '/docs/c++/**': { redirect: '/login' },
        '/compare/cpu,mem': { ssr: false },
      }, { sensitive })

      for (const path of ['/user/@alice', '/user/%40alice', '/user/%40alice/x/%']) {
        expect(match(path).headers, `${path} (sensitive: ${sensitive})`).toEqual({ 'x-alice': '1' })
      }
      for (const path of ['/docs/c++/x', '/docs/c%2B%2B/x', '/docs/c%2b%2b/x']) {
        expect(match(path).redirect, `${path} (sensitive: ${sensitive})`).toMatchObject({ to: '/login' })
      }
      for (const path of ['/compare/cpu,mem', '/compare/cpu%2Cmem']) {
        expect(match(path).ssr, `${path} (sensitive: ${sensitive})`).toBe(false)
      }
      expect(match('/user/%2540alice'), `sensitive: ${sensitive}`).not.toHaveProperty('headers')
    }
  })

  it('matches pattern characters decoded from a key literally', () => {
    for (const sensitive of [true, false]) {
      const match = compileMatcher({
        '/a%3Ab': { headers: { 'x-colon': '1' } },
        '/s%2A/**': { headers: { 'x-star': '1' } },
        '/n/:id(\\d+)%3Az': { headers: { 'x-constraint': '1' } },
      }, { sensitive })

      expect(match('/a:b').headers, `sensitive: ${sensitive}`).toEqual({ 'x-colon': '1' })
      expect(match('/a%3Ab').headers, `sensitive: ${sensitive}`).toEqual({ 'x-colon': '1' })
      expect(match('/afoo'), `sensitive: ${sensitive}`).not.toHaveProperty('headers')
      expect(match('/s%2A/x').headers, `sensitive: ${sensitive}`).toEqual({ 'x-star': '1' })
      expect(match('/sx/y'), `sensitive: ${sensitive}`).not.toHaveProperty('headers')
      expect(match('/n/12%3Az').headers, `sensitive: ${sensitive}`).toEqual({ 'x-constraint': '1' })
      expect(match('/n/ab:z'), `sensitive: ${sensitive}`).not.toHaveProperty('headers')
    }
  })

  it('leaves out the rule keys an HTTP layer handles', () => {
    const match = compileMatcher({
      '/**': { cache: { maxAge: 60 }, cors: true, headers: { 'x-all': '1' } },
      '/blog/**': { swr: 10, proxy: '/elsewhere' },
    })

    expect(match('/blog/post')).toEqual({ headers: { 'x-all': '1' } })
  })

  it('keeps caching headers where every reading agrees and turns ssr off where any reading does, for a path whose readings match different rules', () => {
    const match = compileMatcher({
      '/h/**': { headers: { 'cache-control': 'private, no-store', 'x-rule': 'h' } },
      '/h/:section/:id': { headers: { 'cache-control': 'public, max-age=600', 'x-rule': 'h-detail' } },
      '/api/**': { headers: { 'access-control-allow-origin': 'https://a.example', 'x-rule': 'api' } },
      '/api/:id': { headers: { 'access-control-allow-origin': 'https://b.example', 'x-rule': 'api-detail' } },
      '/t/**': { ssr: false },
      '/t/:id/:tab': { ssr: true },
      '/same/**': { headers: { 'cache-control': 'public, max-age=60' } },
      '/same/:id/:tab': { headers: { 'Cache-Control': 'public, max-age=60', 'x-rule': 'same-detail' } },
    })

    expect(match('/h/a/b').headers).toEqual({ 'cache-control': 'public, max-age=600', 'x-rule': 'h-detail' })
    for (const path of ['/h/a%2Fb', '/h/a//b', '/h//a/b']) {
      expect(match(path).headers, path).toEqual({ 'x-rule': 'h-detail', 'cache-control': 'private, no-store' })
    }
    expect(match('/api/a').headers).toEqual({ 'access-control-allow-origin': 'https://b.example', 'x-rule': 'api-detail' })
    expect(match('/api//a').headers).toEqual({ 'x-rule': 'api-detail' })
    expect(match('/t/a/b').ssr).toBe(true)
    expect(match('/t/a%2Fb').ssr).toBe(false)
    expect(match('/same/a%2Fb').headers).toEqual({ 'cache-control': 'public, max-age=60', 'Cache-Control': 'public, max-age=60', 'x-rule': 'same-detail' })
  })

  it('keeps the CSP rules of each reading of a path whose readings match different CSP rules', () => {
    const match = compileMatcher({
      '/a/**': { 'csp': true, '~cspRules': { 0: 1 } },
      '/a/b/**': { 'csp': false, '~cspRules': { 1: 5 } },
    })

    expect(match('/a/b/c')['~cspReadings']).toBeUndefined()
    expect(match('/a/b%2Fc')['~cspReadings']).toEqual([{ 0: 1 }, { 0: 1, 1: 5 }])
  })

  it('keeps `appMiddleware` that any reading of a path enables', () => {
    const match = compileMatcher({
      '/en/:page': { appMiddleware: { auth: false } },
      '/:locale/admin/**': { appMiddleware: 'auth' },
      '/admin/**': { appMiddleware: ['auth'] },
      '/admin/login': { appMiddleware: { auth: false } },
    }, { sensitive: false })
    for (const path of ['/en/admin%2Fusers', '/en/admin/users', '/admin/users']) {
      expect(match(path).appMiddleware, path).toEqual({ auth: true })
    }
    for (const path of ['/en/admin', '/admin/login', '/admin%2Flogin']) {
      expect(match(path).appMiddleware, path).toEqual({ auth: false })
    }
  })

  it('leaves out a rule value it cannot write into the matcher, and reports each key once', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    const match = compileMatcher({
      '/**': { fonts: { loader: () => 'Inter' } },
      '/blog/**': { fonts: { loader: () => 'Mono' }, images: { sizes: [Number.POSITIVE_INFINITY] } },
    })

    expect(match('/blog/post')).toEqual({})
    const warnings = warn.mock.calls.map(([message]) => String(message))
    expect(warnings).toHaveLength(2)
    expect(warnings.join('\n')).toContain('`fonts`')
    expect(warnings.join('\n')).toContain('`images`')
    warn.mockRestore()
  })

  it('keeps a rule whose optional fields are unset', () => {
    const match = compileMatcher({ '/**': { fonts: { families: ['Inter'], default: undefined } } })

    expect(match('/')).toEqual({ fonts: { families: ['Inter'] } })
  })

  it('leaves out a rule value whose property throws when read', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const fonts: Record<string, unknown> = { families: ['Inter'] }
    Object.defineProperty(fonts, 'fallback', { enumerable: true, get () { throw new Error('unreadable') } })

    const match = compileMatcher({ '/**': { fonts } })

    expect(match('/')).toEqual({})
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([expect.stringContaining('`fonts`')])
    warn.mockRestore()
  })

  it('leaves out a rule value that holds itself, and keeps one referenced twice', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})
    const shared = { families: ['Inter'] }
    const circular: Record<string, unknown> = { families: ['Inter'] }
    circular.fallback = circular

    const match = compileMatcher({
      '/shared': { fonts: { primary: shared, fallback: shared } },
      '/loop': { fonts: circular },
    })

    expect(match('/shared')).toEqual({ fonts: { primary: { families: ['Inter'] }, fallback: { families: ['Inter'] } } })
    expect(match('/loop')).toEqual({})
    expect(warn.mock.calls.map(([message]) => String(message))).toEqual([expect.stringContaining('`fonts`')])
    warn.mockRestore()
  })
})

describe('needsRouteRuleReadings', () => {
  it.each([
    ['cache', { cache: { maxAge: 60 } }],
    ['swr', { swr: 60 }],
    ['isr', { isr: true }],
    ['cors', { cors: true }],
    ['ssr: false', { ssr: false }],
    ['a cache-control header', { headers: { 'Cache-Control': 'public, max-age=60' } }],
    ['an access-control-* header', { headers: { 'access-control-allow-origin': '*' } }],
    ['csp', { csp: false }],
  ])('holds for %s', (_, rule) => {
    expect(needsRouteRuleReadings([{ redirect: '/elsewhere' }, rule])).toBe(true)
  })

  it('does not hold for rules the readings of a path leave as they are', () => {
    expect(needsRouteRuleReadings([
      { redirect: '/elsewhere' },
      { proxy: '/elsewhere' },
      { appLayout: 'themed' },
      { appMiddleware: { auth: true } },
      { noScripts: true },
      { prerender: true },
      { ssr: true, cache: false, swr: false, isr: false, cors: false },
      { headers: { 'x-rule': 'a', 'x-cache-control': 'b' } },
      undefined,
    ])).toBe(false)
  })

  it.each([
    [false, { '/h/**': { headers: { 'x-rule': 'h' } } }, false],
    [false, { '/h/**': { ssr: false } }, true],
    [true, { '/h/**': { headers: { 'x-rule': 'h' } } }, true],
  ])('emits the readings adjustment in a matcher (dev: %s, rules: %o)', (dev, routeRules, emitted) => {
    templates.length = 0
    addRouteRulesTemplate()
    const nuxt = { options: { dev, routeRules, app: { baseURL: '/' }, router: { options: { sensitive: true } } } } as unknown as Nuxt

    expect(templates[0]!.getContents({ nuxt }).includes('withoutSharedCaching')).toBe(emitted)
  })
})

describe('vite server build-time route rules matcher', () => {
  it('keeps `appMiddleware` that any reading of a path enables', () => {
    const nuxt = { options: { routeRules: {
      '/en/:page': { appMiddleware: { auth: false } },
      '/:locale/admin/**': { appMiddleware: 'auth' },
      '/admin/**': { appMiddleware: ['auth'] },
      '/admin/login': { appMiddleware: { auth: false } },
    }, app: { baseURL: '/' }, router: { options: { sensitive: false } } } } as unknown as Nuxt
    const match = createRouteRulesMatcher(nuxt)
    for (const path of ['/en/admin%2Fusers', '/en/admin/users', '/admin/users']) {
      expect(match(path).appMiddleware, path).toEqual({ auth: true })
    }
    for (const path of ['/en/admin', '/admin/login', '/admin%2Flogin']) {
      expect(match(path).appMiddleware, path).toEqual({ auth: false })
    }
  })
})

describe('vite server wildcard redirects', () => {
  const renderer = { fetch: () => Promise.resolve(new Response('rendered')) }

  async function redirectFor (path: string, routeRules: Record<string, Record<string, unknown>>, options?: { baseURL?: string, sensitive?: boolean }) {
    const response = await createFetchHandler(renderer, compileMatcher(routeRules, options))(new Request(`http://localhost${path}`))
    return response.headers.get('location')
  }

  it('moves the tail of the request onto the target', async () => {
    const rules = { '/old/**': { redirect: '/new/**' } }
    expect(await redirectFor('/old/A/b?q=Value', rules)).toBe('/new/A/b?q=Value')
    expect(await redirectFor('/old', rules)).toBe('/new')
    expect(await redirectFor('/%6Fld/A/b', rules)).toBe('/new/A/b')
    expect(await redirectFor('/caf%C3%A9/A/b', { '/café/**': { redirect: '/new/**' } })).toBe('/new/A/b')
    expect(await redirectFor('/old/Some-ID/A/b', { '/old/:id/**': { redirect: '/new/**' } })).toBe('/new/A/b')
    expect(await redirectFor('/old/A/b', { '/old/**': { redirect: '/new?path=**' } })).toBe('/new?path=A/b')
    for (const path of ['//old/A/b', '/old//A/b', '/%2Fold/A/b', '/old%2FA/b']) {
      expect(await redirectFor(path, rules), path).toBe('/new/A/b')
    }
  })

  it('moves the tail of the request onto the target under a base URL', async () => {
    const rules = { '/old/**': { redirect: '/new/**' } }
    expect(await redirectFor('/app/old/A/b?q=Value', rules, { baseURL: '/app/' })).toBe('/new/A/b?q=Value')
    expect(await redirectFor('/app/A/b', { '/**': { redirect: '/new/**' } }, { baseURL: '/app/' })).toBe('/new/A/b')
  })

  it('keeps the casing of the tail when the base matches in another casing', async () => {
    const rules = { '/Old/**': { redirect: '/new/**' } }
    for (const path of ['/old/A/b?q=Value', '/OLD/A/b?q=Value', '/Old/A/b?q=Value']) {
      expect(await redirectFor(path, rules, { sensitive: false }), path).toBe('/new/A/b?q=Value')
    }
    expect(await redirectFor('/APP/OLD/A/b', rules, { sensitive: false, baseURL: '/App/' })).toBe('/new/A/b')
  })

  it('keeps the target on its origin when the tail starts with separators', async () => {
    const rules = { '/old/**': { redirect: '/**' } }
    for (const tail of ['//evil.com', '///evil.com', '/%2F%2Fevil.com', '/%5C%5Cevil.com', '/%252F%252Fevil.com']) {
      expect(await redirectFor(`/old${tail}`, rules), tail).toBe('/evil.com')
    }
    expect(await redirectFor('/OLD//evil.com', rules, { sensitive: false })).toBe('/evil.com')
    expect(await redirectFor('/app/old//evil.com', rules, { baseURL: '/app/' })).toBe('/evil.com')
    expect(await redirectFor('/old//evil.com', { '/old/**': { redirect: '**' } })).toBe('evil.com')
  })

  it('encodes a tail in the query of the target', async () => {
    expect(await redirectFor('/old/a&admin=1', { '/old/**': { redirect: '/new?to=**' } })).toBe('/new?to=a%26admin%3D1')
    expect(await redirectFor('/old/a', { '/old/**': { redirect: '/new#**' } })).toBe('/new#a')
    expect(await redirectFor('/old/$&', { '/old/**': { redirect: '/new/**/x' } })).toBe('/new/$&/x')
  })

  it('does not redirect another casing with `sensitive` routing', async () => {
    expect(await redirectFor('/OLD/A/b', { '/old/**': { redirect: '/new/**' } })).toBeNull()
  })
})
