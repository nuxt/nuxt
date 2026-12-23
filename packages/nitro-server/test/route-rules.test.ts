import { describe, expect, it, vi } from 'vitest'
import { createMatcherFromFind } from 'h3/rules'
import { compileRouteRules } from 'h3/rules/compiler'
import type { Nitro, NitroConfig } from 'nitro/types'
import { keepCachedIslandQuery, normalizeLegacyRouteRules, routeRulesRoutingPlugin } from '../src/route-rules.ts'
import type { RouteRulesRoutingOptions } from '../src/route-rules.ts'
import { captureConsole, withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { loadRouting } from './routing-module.ts'

vi.mock('@nuxt/kit/internal', async importOriginal => ({
  ...await importOriginal<typeof import('@nuxt/kit/internal')>(),
  bundlerDiagnostics: { NUXT_B7026: vi.fn() },
}))

const { bundlerDiagnostics } = await import('@nuxt/kit/internal')

function normalize (routeRules: NitroConfig['routeRules'], options?: Parameters<typeof normalizeLegacyRouteRules>[1]) {
  vi.mocked(bundlerDiagnostics.NUXT_B7026).mockClear()
  normalizeLegacyRouteRules(routeRules, options)
  return { routeRules, warnings: vi.mocked(bundlerDiagnostics.NUXT_B7026).mock.calls.map(c => c[0]) }
}

describe('normalizeLegacyRouteRules', () => {
  it('rewrites `statusCode` to `status` and warns', () => {
    const { routeRules, warnings } = normalize({ '/old': { redirect: { to: '/new', statusCode: 302 } as any } })

    expect(routeRules!['/old']!.redirect).toEqual({ to: '/new', status: 302 })
    expect(warnings).toEqual([{ count: 1, routes: '`/old`', nitro2: false }])
  })

  it('leaves a rule that already uses `status` alone', () => {
    const { routeRules, warnings } = normalize({ '/keep': { redirect: { to: '/other', status: 301 } } })

    expect(routeRules!['/keep']!.redirect).toEqual({ to: '/other', status: 301 })
    expect(warnings).toEqual([])
  })

  it('leaves a shorthand redirect alone', () => {
    const { routeRules, warnings } = normalize({ '/plain': { redirect: '/somewhere' } })

    expect(routeRules!['/plain']!.redirect).toBe('/somewhere')
    expect(warnings).toEqual([])
  })

  it('prefers `status` when a rule sets both', () => {
    const { routeRules } = normalize({ '/both': { redirect: { to: '/x', status: 307, statusCode: 302 } as any } })

    expect(routeRules!['/both']!.redirect).toEqual({ to: '/x', status: 307 })
  })

  it('warns once, listing every affected route', () => {
    const { warnings } = normalize({
      '/a': { redirect: { to: '/1', statusCode: 302 } as any },
      '/b': { redirect: { to: '/2', statusCode: 301 } as any },
      '/c': { redirect: { to: '/3', status: 302 } },
    })

    expect(warnings).toEqual([{ count: 2, routes: '`/a`\n  - `/b`', nitro2: false }])
  })

  it('rewrites without a warning on a Nuxt 4 host while `nitroLegacy.config` is on', () => {
    const { routeRules, warnings } = normalize({ '/old': { redirect: { to: '/new', statusCode: 302 } as any } }, { nuxt4Host: true, legacyConfig: true })

    expect(routeRules!['/old']!.redirect).toEqual({ to: '/new', status: 302 })
    expect(warnings).toEqual([])
  })

  it('warns that Nitro v2 ignores `status` on a Nuxt 4 host with `nitroLegacy.config` off', async () => {
    const { routeRules, warnings } = normalize({ '/old': { redirect: { to: '/new', statusCode: 302 } as any } }, { nuxt4Host: true, legacyConfig: false })

    expect(routeRules!['/old']!.redirect).toEqual({ to: '/new', status: 302 })
    expect(warnings).toEqual([{ count: 1, routes: '`/old`', nitro2: true }])

    const actual = await vi.importActual<typeof import('@nuxt/kit/internal')>('@nuxt/kit/internal')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(actual.bundlerDiagnostics.NUXT_B7026(warnings[0]!).fix).toContain('Nitro v2 ignores `redirect.status`')
    expect(actual.bundlerDiagnostics.NUXT_B7026({ ...warnings[0]!, nitro2: false }).fix).toMatch(/^Rename /)
  })

  it('tolerates absent or empty route rules', () => {
    expect(() => normalizeLegacyRouteRules(undefined)).not.toThrow()
    expect(() => normalizeLegacyRouteRules({})).not.toThrow()
    expect(() => normalizeLegacyRouteRules({ '/x': {} })).not.toThrow()
  })
})

describe('keepCachedIslandQuery', () => {
  function islandRule (routeRules: NitroConfig['routeRules']) {
    const config = { routeRules }
    keepCachedIslandQuery(config, true)
    return config.routeRules?.['/__nuxt_island/**']
  }

  it.each([
    [{ '/**': { swr: true } }],
    [{ '/**': { cache: { maxAge: 60 } } }],
    [{ 'GET /**': { swr: 60 } }],
    [{ '/__NUXT_ISLAND/**': { swr: true } }],
  ])('keys cached island responses on their query (%j)', (routeRules) => {
    expect(islandRule(routeRules)).toMatchObject({ cache: { allowQuery: true } })
  })

  it.each<[NitroConfig['routeRules']]>([
    [undefined],
    [{ '/api/**': { swr: true } }],
    [{ '/**': { swr: true }, '/__nuxt_island/**': { cache: false } }],
  ])('leaves islands uncached (%j)', (routeRules) => {
    expect(islandRule(routeRules)?.cache).toBeFalsy()
  })

  it('keeps an explicit `allowQuery`', () => {
    expect(islandRule({ '/**': { cache: { allowQuery: ['props'] } } })).toBeUndefined()
  })
})

describe('routeRulesRoutingPlugin', () => {
  async function loadMatcher (routeRules: NonNullable<NitroConfig['routeRules']>, baseURL = '/', middleware = false) {
    const { findRouteRules } = await loadRouting(routeRules, baseURL)
    const match = createMatcherFromFind(findRouteRules)
    return (path: string, method = 'GET') => {
      const matched = match(method, path)
      return (middleware ? matched : matched.routeRules) as Record<string, any>
    }
  }

  it('matches rules regardless of the casing of the path or the pattern', async () => {
    const match = await loadMatcher({
      '/admin/**': { headers: { 'x-admin': '1' } },
      '/Docs': { headers: { 'x-docs': '1' } },
      '/école': { headers: { 'x-ecole': '1' } },
      '/σίγμα/**': { headers: { 'x-sigma': '1' } },
      '/контакты': { headers: { 'x-contacts': '1' } },
      '/n/:id(\\D+)': { headers: { 'x-n': '1' } },
      'POST /Form': { headers: { 'x-form': '1' } },
    })

    for (const path of ['/admin/a', '/Admin/a', '/ADMIN/a', '/%41dmin/a', '/%61dmin/a']) {
      expect(match(path).headers, path).toEqual({ 'x-admin': '1' })
    }
    for (const path of ['/Docs', '/docs', '/DOCS', '/%64ocs']) {
      expect(match(path).headers, path).toEqual({ 'x-docs': '1' })
    }
    for (const path of ['/%C3%A9cole', '/%C3%89cole', '/%c3%89COLE']) {
      expect(match(path).headers, path).toEqual({ 'x-ecole': '1' })
    }
    for (const path of ['/ςίγμα/a', encodeURI('/ΣΊΓΜΑ/a'), encodeURI('/ςίγμα/a')]) {
      expect(match(path).headers, path).toEqual({ 'x-sigma': '1' })
    }
    for (const path of [encodeURI('/кᲂнтакты'), encodeURI('/КОНТАКТЫ')]) {
      expect(match(path).headers, path).toEqual({ 'x-contacts': '1' })
    }
    expect(match('/N/abc').headers).toEqual({ 'x-n': '1' })
    expect(match('/N/123').headers).toBeUndefined()
    expect(match('/form', 'POST').headers).toEqual({ 'x-form': '1' })
    expect(match('/form').headers).toBeUndefined()
  })

  it('keeps the base of a rule matched in its own casing', async () => {
    const routeRules = { '/Old/**': { redirect: '/new/**' }, '/**': { headers: { 'x-all': '1' } } }
    const match = await loadMatcher(routeRules)

    expect(match('/Old/page')).toEqual({ headers: { 'x-all': '1' }, redirect: { to: '/new/**', status: 307, base: '/Old' } })
    expect(match('/old/page').redirect).toMatchObject({ to: '/new/**' })
  })

  it('preserves wildcard redirect tails and query strings regardless of base casing', async () => {
    for (const baseURL of ['/', '/App/']) {
      const match = await loadMatcher({ '/Old/**': { redirect: '/new/**' } }, baseURL, true)
      for (const base of [baseURL.slice(0, -1), baseURL.slice(0, -1).toUpperCase()]) {
        for (const path of ['/Old/A/b', '/old/A/b', '/OLD/A/b', '/%4Fld/A/b']) {
          const { routeRuleMiddleware } = match(base + path)
          const response = await routeRuleMiddleware[0]({ url: new URL(`http://localhost${base}${path}?q=Value`) })
          expect(response.headers.get('location'), base + path).toBe('/new/A/b?q=Value')
        }
      }
    }
  })

  it('uses the request casing for wildcard redirect and proxy bases without mutating other matches', async () => {
    for (const name of ['redirect', 'proxy']) {
      const match = await loadMatcher({ '/old/**': { [name]: '/new/**' } })
      const first = match('/OLD/A/b')[name]
      expect(first.base).toBe('/OLD')
      expect(match('/old/A/b')[name].base).toBe('/old')
      expect(match('/Old/x')[name].base).toBe('/Old')
      expect(first.base).toBe('/OLD')
    }
  })

  it('preserves wildcard tails under encoded and dynamic bases', async () => {
    for (const [pattern, path] of [
      ['/cafÉ/**', '/caf%C3%89/A/b'],
      ['/cafÉ/**', '/CAF%C3%A9/A/b'],
      ['/old/:id/**', '/OLD/Some-ID/A/b'],
    ] as const) {
      const match = await loadMatcher({ [pattern]: { redirect: '/new/**' } }, '/', true)
      const { routeRuleMiddleware } = match(path)
      const response = await routeRuleMiddleware[0]({ url: new URL(`http://localhost${path}`) })
      expect(response.headers.get('location'), path).toBe('/new/A/b')
    }
  })

  it('merges the options of rules whose keys fold together', async () => {
    const match = await loadMatcher({
      '/Admin': { headers: { 'x-a': '1', 'x-c': '1' } },
      '/admin': { headers: { 'x-b': '1', 'x-c': '2' } },
    })

    for (const path of ['/ADMIN', '/admin', '/Admin']) {
      expect(match(path).headers, path).toEqual({ 'x-a': '1', 'x-b': '1', 'x-c': '2' })
    }
  })

  it('matches constraints regardless of casing', async () => {
    const match = await loadMatcher({
      '/x/:id((?:foo|bar))': { headers: { 'x-id': '1' } },
      '/Y/:id([A-z]+)': { headers: { 'x-id': '2' } },
      '/n/:id(\\D+)': { headers: { 'x-id': '3' } },
    })

    for (const path of ['/x/FOO', '/x/foo', '/X/Bar']) {
      expect(match(path).headers, path).toEqual({ 'x-id': '1' })
    }
    for (const path of ['/y/AAA', '/y/a_A', '/Y/_']) {
      expect(match(path).headers, path).toEqual({ 'x-id': '2' })
    }
    expect(match('/y/123').headers).toBeUndefined()
    expect(match('/N/ABC').headers).toEqual({ 'x-id': '3' })
    expect(match('/N/123').headers).toBeUndefined()
  })

  it('rejects constraints that depend on letter case', async () => {
    await withDiagnosticsAsync(async () => {
      await expect(loadMatcher({ '/x/:id((?:FOO|bar))': { headers: { 'x-id': '1' } } })).rejects.toThrow('The route rule `/x/:id((?:FOO|bar))` has a regex constraint that depends on letter case (`F`)')
      await expect(loadMatcher({ '/x/:id([a-zς]+)': { headers: { 'x-id': '1' } } })).rejects.toThrow('The route rule `/x/:id([a-zς]+)` has a regex constraint that depends on letter case (`[a-zς]`)')
    }, ['NUXT_B4022', 'NUXT_B4022'])
  })

  it('matches rules under a base URL regardless of casing', async () => {
    const match = await loadMatcher({ '/admin': { headers: { 'x-admin': '1' } } }, '/App/')

    expect(match('/App/admin').headers).toEqual({ 'x-admin': '1' })
    expect(match('/app/Admin').headers).toEqual({ 'x-admin': '1' })
  })

  it('resolves the rules a path matches as written, without the rules of its other readings', async () => {
    const routeRules = {
      '/h/**': { headers: { 'x-rule': 'h' } },
      '/h/:section/:id': { headers: { 'x-rule': 'h-detail' }, swr: 60 },
    }
    const { findRouteRules, getServedRouteRules } = await loadRouting(routeRules)

    expect(createMatcherFromFind(findRouteRules)('GET', '/h/a%2Fb').routeRules).toMatchObject({ headers: { 'x-rule': 'h-detail' }, cache: { swr: true, maxAge: 60 } })
    expect(getServedRouteRules('GET', '/h/a%2Fb')).toEqual({ headers: { 'x-rule': 'h' } })
    expect(getServedRouteRules('GET', '/h/a/b')).toMatchObject({ headers: { 'x-rule': 'h-detail' }, cache: { swr: true, maxAge: 60 } })
    expect(getServedRouteRules('GET', '/other')).toEqual({})
  })

  it('returns an empty sourcemap for the module it rewrites', async () => {
    const routeRules: NonNullable<NitroConfig['routeRules']> = { '/admin': { headers: { 'x-a': 'admin' } } }
    const options = { runtimeRules: { cache: '#nitro/runtime/route-rule-handlers' }, baseURL: '/', preMerge: true }
    const plugin = routeRulesRoutingPlugin(() => ({ options: { routeRules, baseURL: '/' } }) as Nitro, { fold: true, generatedPayloadKeys: () => [] })
    const result = await plugin.transform.handler(compileRouteRules(routeRules, options).toString(), '#nitro/virtual/routing')
    expect(result?.map).toEqual({ mappings: '' })
  })

  it('leaves other modules alone', async () => {
    const plugin = routeRulesRoutingPlugin(() => { throw new Error('unreachable') }, { fold: true, generatedPayloadKeys: () => [] })
    expect(await plugin.transform.handler('export const findRouteRules = 1', '#nitro/virtual/app')).toBeUndefined()
  })

  it('fails the build when the lookup cannot be found', async () => {
    const plugin = routeRulesRoutingPlugin(() => ({ options: { routeRules: {} } }) as unknown as Nitro, { fold: true, generatedPayloadKeys: () => [] })
    await expect(plugin.transform.handler('export function findRouteRules () {}', '#nitro/virtual/routing')).rejects.toThrow('findRouteRules')
  })
})

describe('payload route rules routing', () => {
  async function loadPayloadMatcher (routeRules: NonNullable<NitroConfig['routeRules']>, options: Partial<RouteRulesRoutingOptions> & { baseURL?: string, payloadPages?: string[] } = {}) {
    const logs = captureConsole()
    try {
      const { findRouteRules, setPayloadPageResolver } = await loadRouting(routeRules, options.baseURL, options)
      const payloadPages = new Set(options.payloadPages)
      const suffix = `/${options.payloadFilename ?? '_payload.json'}`
      setPayloadPageResolver((_method, path) => {
        const page = path.slice(0, -suffix.length) || '/'
        return path.endsWith(suffix) && payloadPages.has(page) ? page : undefined
      })
      const match = createMatcherFromFind(findRouteRules)
      logs.expectOnly([/^\[h3\] rules:/m])
      return (path: string) => match('GET', path).routeRules as Record<string, any>
    } finally {
      logs.restore()
    }
  }

  const routeRules = {
    '/p/**': { headers: { 'cache-control': 'private, no-store' } },
    '/p/:section': { isr: 60, headers: { 'x-rule': 'page' } },
    '/p/:section/:id': { swr: 600, headers: { 'x-rule': 'detail' } },
  }

  it('matches the payload of a page against the rules of the page', async () => {
    for (const fold of [true, false]) {
      const match = await loadPayloadMatcher(routeRules, { fold, payloadPages: ['/p/me'] })
      expect(match('/p/me/_payload.json')).toEqual(match('/p/me'))
      expect(match('/p/other/_payload.json').cache).toMatchObject({ swr: true, maxAge: 600 })
      expect(match('/p/me/x').cache).toMatchObject({ swr: true, maxAge: 600 })
    }
  })

  it('matches the payloads of a trailing optional param against the rules of its pages', async () => {
    const match = await loadPayloadMatcher({
      '/blog/:slug?': { isr: 60, headers: { 'x-winner': 'optional', 'x-optional': '1' } },
      '/blog': { headers: { 'x-winner': 'index', 'x-index': '1' } },
      '/blog/:slug': { headers: { 'x-winner': 'slug', 'x-slug': '1' } },
    }, { payloadPages: ['/blog', '/blog/hello'] })
    expect(match('/blog/_payload.json')).toEqual(match('/blog'))
    expect(match('/blog/hello/_payload.json')).toEqual(match('/blog/hello'))
    expect(match('/blog/_payload.json').headers).toEqual({ 'x-winner': 'index', 'x-index': '1', 'x-optional': '1' })
  })

  it('matches the payload of a page under the base URL', async () => {
    const match = await loadPayloadMatcher(routeRules, { baseURL: '/base/', payloadPages: ['/base/p/me'] })
    expect(match('/base/p/me/_payload.json')).toEqual(match('/base/p/me'))
    expect(match('/base/p/me/_payload.json').cache).toBeUndefined()
  })

  it('matches the payload of a page with the rules authored for its payload URL', async () => {
    const match = await loadPayloadMatcher({
      ...routeRules,
      '/p/:section/_payload.json': { headers: { 'x-rule': 'payload', 'x-payload': '1' } },
    }, { payloadPages: ['/p/me'] })
    expect(match('/p/me/_payload.json')).toEqual({ ...match('/p/me'), headers: { 'cache-control': 'private, no-store', 'x-rule': 'payload', 'x-payload': '1' } })
  })

  it('matches the payload of a page with the rules authored for its payload URL over page keys that differ only in case', async () => {
    const match = await loadPayloadMatcher({
      '/a': { headers: { 'x-rule': 'lower' } },
      '/A': { headers: { 'x-rule': 'upper' } },
      '/a/_payload.json': { headers: { 'x-rule': 'payload' } },
    }, { payloadPages: ['/a'] })
    expect(match('/a/_payload.json').headers).toEqual({ 'x-rule': 'payload' })
  })

  it('matches the payload of a trailing optional param in the order of its page keys', async () => {
    const match = await loadPayloadMatcher({
      '/:o?': { isr: 60, headers: { 'x-winner': 'optional' } },
      '/a/**': { headers: { 'x-winner': 'a' } },
      '/:p/:q/**': { headers: { 'x-extra': '1' } },
    }, { payloadPages: ['/a'] })
    expect(match('/a').headers).toEqual({ 'x-winner': 'a' })
    expect(match('/a/_payload.json')).toEqual(match('/a'))
  })

  it('matches the payload of a page against the catch-alls that match at least one segment below it', async () => {
    const match = await loadPayloadMatcher({
      '/s': { headers: { 'x-page': '1' } },
      '/s/:path+': { headers: { 'x-path': '1' } },
      '/s/**:rest': { headers: { 'x-rest': '1' } },
    }, { payloadPages: ['/s', '/s/a'] })
    expect(match('/s/_payload.json')).toEqual(match('/s'))
    expect(match('/s/a/_payload.json')).toEqual(match('/s/a'))
  })

  it('matches the payload of a page against page keys that differ only in case in their authored order', async () => {
    for (const [first, second] of [['/account/:id', '/Account/:id'], ['/Account/:id', '/account/:id']]) {
      const match = await loadPayloadMatcher({
        [first!]: { headers: { 'cache-control': 'public, max-age=3600' } },
        [second!]: { headers: { 'cache-control': 'private, no-store' } },
      }, { fold: true, payloadPages: ['/account/123'] })
      expect(match('/account/123').headers).toEqual({ 'cache-control': 'private, no-store' })
      expect(match('/account/123/_payload.json')).toEqual(match('/account/123'))
    }
  })

  it('merges the rules authored for a payload URL over page keys that differ only in case in their authored order', async () => {
    const match = await loadPayloadMatcher({
      '/a': { headers: { 'cache-control': 'public, max-age=3600', 'x-rule': 'lower' } },
      '/A': { headers: { 'cache-control': 'private, no-store', 'x-rule': 'upper' } },
      '/a/_payload.json': { headers: { 'x-rule': 'payload' } },
    }, { fold: true, payloadPages: ['/a'] })
    expect(match('/a').headers).toEqual({ 'cache-control': 'private, no-store', 'x-rule': 'upper' })
    expect(match('/a/_payload.json').headers).toEqual({ 'cache-control': 'private, no-store', 'x-rule': 'payload' })
  })

  it('matches the payload of a page as its page regardless of rules authored for other payload URLs', async () => {
    for (const authored of [{}, { '/z/_payload.json': { headers: { 'x-z': '1' } } }] as Array<Record<string, { headers: Record<string, string> }>>) {
      const match = await loadPayloadMatcher({
        '/x': { headers: { 'x-parent': '1' } },
        '/x/_payload.json': { headers: { 'x-parent': '1' } },
        ...authored,
      }, { fold: true, generatedPayloadKeys: () => ['/x/_payload.json'], payloadPages: ['/x/_PAYLOAD.json'] })
      expect(match('/x/_PAYLOAD.json').headers).toEqual({ 'x-parent': '1' })
      expect(match('/x/_PAYLOAD.json/_payload.json')).toEqual(match('/x/_PAYLOAD.json'))
    }
  })

  it('merges the rules authored for the payload URLs of page keys that differ only in case over the rules of those keys', async () => {
    const match = await loadPayloadMatcher({
      '/a': { headers: { 'x-one': 'page' } },
      '/A': { headers: { 'x-page': '1' } },
      '/a/_payload.json': { headers: { 'x-one': 'payload' } },
      '/A/_payload.json': { headers: { 'x-two': 'payload' } },
    }, { fold: true, payloadPages: ['/a', '/A'] })
    for (const path of ['/a/_payload.json', '/A/_payload.json']) {
      expect(match(path).headers, path).toEqual({ 'x-one': 'payload', 'x-page': '1', 'x-two': 'payload' })
    }
  })

  it('leaves out the payload rules derived from a trailing optional param for a request an ordinary handler serves', async () => {
    const generated = ['/blog/:slug/_payload.json', '/blog/_payload.json']
    const { findRouteRules } = await loadRouting({
      '/blog/:slug?': { headers: { 'cache-control': 'public, max-age=3600' } },
      '/blog/:slug/_payload.json': { headers: { 'cache-control': 'public, max-age=3600' } },
      '/blog/_payload.json': { headers: { 'cache-control': 'public, max-age=3600' } },
      '/blog/:id': { headers: { 'cache-control': 'private, no-store' } },
    }, '/', { generatedPayloadKeys: () => generated, dynamicPayloadKeys: () => generated, handlers: [{ route: '/blog/:id' }] })
    expect(createMatcherFromFind(findRouteRules)('GET', '/blog/_payload.json').routeRules).toEqual({ headers: { 'cache-control': 'private, no-store' } })
  })

  it('leaves out the payload rules derived from page rules', async () => {
    const match = await loadPayloadMatcher({
      '/s/:id': { isr: 60, headers: { 'cache-control': 'public, max-age=3600' } },
      '/s/:id/_payload.json': { isr: 60, headers: { 'cache-control': 'public, max-age=3600' } },
      '/s/me/**': { headers: { 'cache-control': 'private, no-store' } },
    }, { generatedPayloadKeys: () => ['/s/:id/_payload.json'], dynamicPayloadKeys: () => ['/s/:id/_payload.json'], payloadPages: ['/s/me'] })
    expect(match('/s/me').headers).toEqual({ 'cache-control': 'private, no-store' })
    expect(match('/s/me/_payload.json')).toEqual(match('/s/me'))
    expect(match('/s/other/_payload.json')).toEqual({})
  })

  it('matches the `_payload.js` url of a page against the rules of the page without JSON payloads', async () => {
    const match = await loadPayloadMatcher(routeRules, { payloadFilename: '_payload.js', payloadPages: ['/p/me'] })
    expect(match('/p/me/_payload.js')).toEqual(match('/p/me'))
    expect(match('/p/me/_payload.json').cache).toMatchObject({ swr: true, maxAge: 600 })
  })

  it('matches the payload url of a page as a page of its own when no request can be a payload request', async () => {
    for (const fold of [true, false]) {
      const match = await loadPayloadMatcher(routeRules, { fold, payloadRequests: () => 'never', payloadPages: ['/p/me'] })
      expect(match('/p/me/_payload.json').cache).toMatchObject({ swr: true, maxAge: 600 })
    }
  })

  it('matches the payload of a page against the rules of the page only when prerendering', async () => {
    for (const fold of [true, false]) {
      const serve = await loadPayloadMatcher(routeRules, { fold, payloadRequests: () => 'prerender', payloadPages: ['/p/me'] })
      expect(serve('/p/me/_payload.json').cache).toMatchObject({ swr: true, maxAge: 600 })
      vi.stubGlobal('__TEST_PRERENDER__', true)
      try {
        const prerender = await loadPayloadMatcher(routeRules, { fold, payloadRequests: () => 'prerender', payloadPages: ['/p/me'] })
        expect(prerender('/p/me/_payload.json')).toEqual(prerender('/p/me'))
      } finally {
        vi.unstubAllGlobals()
      }
    }
  })
})
