import { describe, expect, it } from 'vitest'

import { withDiagnostics } from '../../../test/capture-console.ts'
import { defu } from 'defu'
import { getRouteRulesMatching } from '@nuxt/kit/internal'
import type { RouteRulesMatching } from '@nuxt/kit/internal'
import type { NitroInstance, Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'

import '../../nuxt/src/core/app.ts'
import { routeRulesTemplate } from '../../nuxt/src/core/templates.ts'
import { markPagesCoveredByRouteRule, markPagesForRouteRules } from '../../nuxt/src/pages/route-coverage.ts'
import { getRouteRulesModule, resolveServerHandlerRoutes, routeRulesMatching } from '../src/route-rules-matching.ts'

const nitroV3Matching = getRouteRulesMatching(undefined)

const changedKeys = [
  '/foo/*',
  '/*',
  'foo/*',
  '/foo/file.*',
  '/foo/a*',
  '/foo/*/end',
  '/foo/:id(.*)',
  '/foo/:user-id',
  '/foo/:a-:b',
]

const unchangedKeys = [
  '/foo',
  '/foo/',
  '/foo/**',
  '/foo/**/',
  '/foo/**:name',
  '/foo/:id',
  '/foo/:id?',
  '/foo/:id+',
  '/foo/:id*',
  '/foo/:id(\\d+)',
  '/foo/:id(\\d+)?',
  '/foo/:id([a-z*]+)',
  '/foo/:id/end',
  '/foo/file.:ext',
  '/foo/\\*',
]

const probePaths = ['/', '/foo', '/foo/', '/foo/a', '/foo/a/', '/foo/a/b', '/foo/a/b/c', '/foo/end', '/foo/a/end', '/foo/a/b/end', '/foo/a-id', '/foo/a-b', '/foo/abc', '/foo/12', '/foo/file.txt', '/foo/file.txt/a', '/foo/*', '/a', '/a/b']

function matchedPaths (matching: RouteRulesMatching, key: string) {
  const router = matching.createRouter([{ route: key, data: { matched: true } }], true)
  return probePaths.filter(path => matching.resolveRouteRules<{ matched?: boolean }>(router, path, true).matched)
}

describe('nitropack route rule matching', () => {
  it.each(changedKeys)('matches `%s` in the nitropack pattern syntax', (key) => {
    expect(matchedPaths(routeRulesMatching, key)).not.toEqual(matchedPaths(nitroV3Matching, key))
  })

  it.each(unchangedKeys)('matches `%s` as Nitro v3 does', (key) => {
    expect(matchedPaths(routeRulesMatching, key)).toEqual(matchedPaths(nitroV3Matching, key))
  })

  it('matches link targets in the nitropack pattern syntax', () => {
    const matcher = routeRulesMatching.createPatternMatcher(['/pages/:slug', '/old/*'], true)
    expect(['/pages/a', '/Old/a', '/old/a/b', '/pages/a/b'].map(matcher)).toEqual([true, true, false, false])
  })

  it('reads keys without a method prefix', () => {
    expect(routeRulesMatching.parseRoute({ route: 'GET /foo', data: {} })).toEqual({ method: '', path: 'GET /foo' })
    expect(routeRulesMatching.parseRoute({ route: '/foo/**', data: {} })).toEqual({ method: '', path: '/foo/**' })
  })

  it('does not reject keys whose constraints depend on percent-encoding', () => {
    expect(() => routeRulesMatching.assertEncodingIndependentRouteRuleKey('/foo/:id([%a-z]+)')).not.toThrow()
  })

  it('rejects keys whose constraints depend on letter case', () => {
    withDiagnostics(() => {
      expect(() => routeRulesMatching.assertCaseIndependentRouteRuleKey('/foo/:id([A-Z]+)')).toThrow(/letter case/)
      expect(() => routeRulesMatching.assertCaseIndependentRouteRuleKey('/foo/:id([a-z]+)')).not.toThrow()
    }, 'NUXT_B4022')
  })

  it('reads the rules nitropack resolved, with the base of a wildcard redirect', () => {
    const nitro = { options: { routeRules: {
      '/old/**': { redirect: { to: '/new/**', statusCode: 307, _redirectStripBase: '/old' } },
      '/cached': { cache: { swr: true } },
    } } } as unknown as NitroInstance
    expect(routeRulesMatching.resolveServerRoutes(nitro)).toEqual([
      { route: '/old/**', method: '', data: { redirect: { to: '/new/**', statusCode: 307, _redirectStripBase: '/old', base: '/old' } } },
      { route: '/cached', method: '', data: { cache: { swr: true } } },
    ])
  })

  it('looks up the decoded path, with dot segments resolved', () => {
    const code = routeRulesMatching.genNormalizePathCode(true)

    const normalizePath = new Function(`${code}\nreturn normalizePath`)() as (path: string) => string
    expect(normalizePath('/Foo/%62ar/../Baz')).toBe('/foo/baz')
    expect(routeRulesMatching.normalizeRouteRulePath('/Foo/%62ar', false)).toBe('/Foo/bar')
  })

  it('matches the server runtime against the keys of the runtime config', () => {
    const nuxt = { options: { router: { options: { sensitive: false } }, _payloadRouteRuleKeys: ['/t/_payload.json', '/u/:id/_payload.json'], _dynamicPayloadRouteRuleKeys: ['/u/:id/_payload.json'] } } as unknown as Nuxt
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

  it('keeps `appMiddleware` that any reading of a path enables, at build time and in the app matcher', async () => {
    const routeRules = {
      '/en/:page': { appMiddleware: { auth: false } },
      '/:locale/admin/**': { appMiddleware: 'auth' },
      '/admin/**': { appMiddleware: ['auth'] },
      '/admin/login': { appMiddleware: { auth: false } },
    }
    const nuxt = {
      options: { app: { baseURL: '/' }, router: { options: { sensitive: false } }, routeRules, _payloadRouteRuleKeys: [] },
      _serverBuilder: { routeRulesMatching },
    } as unknown as Nuxt
    const contents = await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
    const client = new Function('defu', contents.replace(/^import \{ defu \} from .*$/m, '').replace(/^export const hasRedirects = .*$/m, '').replace('export default', 'return'))(defu) as (path: string) => Record<string, any>
    const router = routeRulesMatching.createRouter(routeRulesMatching.resolveRoutes(nuxt), true)
    const build = (path: string) => routeRulesMatching.resolveRouteRules(router, path, true)
    for (const path of ['/en/admin%2Fusers', '/en/admin/users', '/admin/users']) {
      expect(client(path).appMiddleware, `client ${path}`).toEqual({ auth: true })
      expect(build(path).appMiddleware, `build ${path}`).toEqual({ auth: true })
    }
    for (const path of ['/en/admin', '/admin/login', '/admin%2Flogin']) {
      expect(client(path).appMiddleware, `client ${path}`).toEqual({ auth: false })
      expect(build(path).appMiddleware, `build ${path}`).toEqual({ auth: false })
    }
  })

  it('matches an encoded `+` after a brace group literally, at build time and in the app matcher', async () => {
    const routeRules = {
      '/reports/**': { appMiddleware: 'auth' },
      '/reports/{.public}%2B': { appMiddleware: { auth: false } },
    }
    const nuxt = {
      options: { app: { baseURL: '/' }, router: { options: { sensitive: false } }, routeRules, _payloadRouteRuleKeys: [] },
      _serverBuilder: { routeRulesMatching },
    } as unknown as Nuxt
    const contents = await routeRulesTemplate.getContents!({ nuxt, app: undefined!, options: routeRulesTemplate.options! })
    const client = new Function('defu', contents.replace(/^import \{ defu \} from .*$/m, '').replace(/^export const hasRedirects = .*$/m, '').replace('export default', 'return'))(defu) as (path: string) => Record<string, any>
    const router = routeRulesMatching.createRouter(routeRulesMatching.resolveRoutes(nuxt), true)
    const build = (path: string) => routeRulesMatching.resolveRouteRules(router, path, true)
    for (const path of ['/reports/.public', '/reports/xpublic', '/reports/.public.public']) {
      expect(client(path).appMiddleware, `client ${path}`).toEqual({ auth: true })
      expect(build(path).appMiddleware, `build ${path}`).toEqual({ auth: true })
    }
    for (const path of ['/reports/.public+', '/reports/.public%2B']) {
      expect(client(path).appMiddleware, `client ${path}`).toEqual({ auth: false })
      expect(build(path).appMiddleware, `build ${path}`).toEqual({ auth: false })
    }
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

describe('page coverage', () => {
  const isCovered = (path: string, routeRules: Record<string, { ssr: boolean }>) =>
    markPagesCoveredByRouteRule([{ path, file: 'page.vue' }], { options: { routeRules } } as unknown as NitroInstance, {
      matching: routeRulesMatching,
      rule: 'ssr',
      isCovered: rules => rules.ssr === false,
      mark: () => {},
    })

  it.each(['/shop', '/shop/:slug?', '/shop/:slug(.*)*', '/shop/:category()/:slug()'])('should not cover %s with a `*` that matches exactly one segment', (path) => {
    expect(isCovered(path, { '/shop/*': { ssr: false } })).toBe(false)
  })

  it.each([
    ['/shop/:slug()', '/shop/_:x'],
    ['/shop/:category()/:slug()', '/shop/_:x/:y'],
  ])('should not cover %s with the partly literal rule %s', (path, route) => {
    expect(isCovered(path, { [route]: { ssr: false } })).toBe(false)
  })

  it.each([
    ['/blog/:category()/café', '/blog/:a/:b', '/blog/:a/café'],
    ['/blog/:category()/caf%c3%a9', '/blog/:a/:b', '/blog/:a/café'],
    ['/blog/a/café', '/blog/:a/:b', '/blog/:a/:slug(caf[é])'],
    ['/caf%C3%A9/:category()/:slug()', '/caf%C3%A9/:a/:b', '/café/:a/preview'],
    ['/blog/:category()/:slug()', '/blog/:a/:b', '/%62log/:a/preview'],
  ])('keeps the page at %s when %s has an exception at %s', (path, rule, exception) => {
    expect(isCovered(path, { [rule]: { ssr: false }, [exception]: { ssr: true } })).toBe(false)
  })

  it('keeps client scripts for a mixed-case, percent-encoded exception', () => {
    const nuxt = {
      options: { srcDir: '/', router: { options: { sensitive: false } } },
      _serverBuilder: { routeRulesMatching },
    } as unknown as Nuxt
    const routeRules = {
      '/docs/:a/:b': { noScripts: true },
      '/Docs/:a/café': { noScripts: false },
    }
    const page = { path: '/docs/:category()/caf%C3%A9', file: 'docs.vue' }
    const nitro = { options: { routeRules } } as unknown as NitroInstance
    expect(markPagesForRouteRules(nuxt, [page], nitro).has(page)).toBe(false)
  })

  it.each([
    ['/docs/tech/preview', '/docs/tech%2Fpreview'],
    ['/docs', '/docs/%2F'],
  ])('keeps scripts when %s overrides noScripts on another reading of %s', (exception, url) => {
    const nuxt = {
      options: { srcDir: '/', router: { options: { sensitive: true } } },
      _serverBuilder: { routeRulesMatching },
    } as unknown as Nuxt
    const routeRules = {
      '/docs/:id': { noScripts: true },
      '/other/**': { noScripts: false },
      '/other/:id': { noScripts: true },
      [exception]: { noScripts: false },
    }
    const nitro = { options: { routeRules } } as unknown as NitroInstance
    const router = routeRulesMatching.createRouter(routeRulesMatching.resolveServerRoutes(nitro)!, false)
    expect(routeRulesMatching.resolveRouteRules(router, url, false).noScripts).toBe(false)

    const docs = { path: '/docs/:id()', file: 'docs.vue' }
    const other = { path: '/other/:id()', file: 'other.vue' }
    const restricted = markPagesForRouteRules(nuxt, [docs, other], nitro)
    expect(restricted.has(docs)).toBe(false)
    expect(restricted.get(other)).toBe('noScripts')
  })

  it('should cover a single-segment page with a `*`', () => {
    expect(isCovered('/shop/:slug()', { '/shop/*': { ssr: false } })).toBe(true)
  })
})
