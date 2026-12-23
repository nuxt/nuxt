import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { CSPKeyword, CSPOptions, CompileCspContext, Nuxt, ResolvedCSPOptions } from '@nuxt/schema'
import { addCspSources } from '@nuxt/kit'
import { assignCspRouteRuleIds, buildDiagnostics, extractStaticHtmlHashes, resolveCspRendererConfig, writeRouteRules } from '@nuxt/kit/internal'
import { resolveCsp } from '../src/config/resolve/csp.ts'
import { compileCspPolicy, createCspPolicyResolver, renderHashTemplate } from '../src/runtime/server/renderer/csp-compiler.ts'

function mockNuxt (options: Record<string, any> = {}): Nuxt {
  return {
    options: {
      dev: false,
      app: { cdnURL: '' },
      devServer: { https: false },
      routeRules: {},
      nitro: { routeRules: {} },
      csp: false,
      ...options,
    },
  } as unknown as Nuxt
}

/** Resolve the policy the renderer compiles for a request that matched the CSP route rules of `patterns`. */
function compileForRoutes (nuxt: Nuxt, routeRules: Record<string, any> = nuxt.options.routeRules as Record<string, any>, extra?: { spaTemplate?: string }) {
  const cfg = resolveCspRendererConfig(nuxt, extra)
  const resolve = createCspPolicyResolver(cfg.input!)
  return {
    cfg,
    policy: resolve(),
    policyFor: (...patterns: string[]) => resolve(Object.assign({}, ...patterns.map(pattern => routeRules[pattern]['~cspRules']))),
  }
}

const headerOf = (policy: { staticHeader?: string, nonceParts?: readonly string[] } | undefined) => policy?.staticHeader ?? policy?.nonceParts?.join('N')

describe('compileCspPolicy', () => {
  it('compiles strict preset with default-src, no unsafe-inline script fallback, and O(1) nonceParts', () => {
    const resolved = resolveCsp(true)
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })

    expect(policy.headerName).toBe('content-security-policy')
    expect(policy.nonce).toBe(true)
    expect(policy.ssgMeta).toBe(true)
    expect(policy.nonceParts).toBeDefined()

    const header = policy.nonceParts!.join('NONCE123')
    expect(header).toContain('default-src \'self\'')
    expect(header).toContain('base-uri \'none\'')
    expect(header).toContain('object-src \'none\'')
    expect(header).toContain('frame-ancestors \'none\'')
    expect(header).toContain('script-src \'strict-dynamic\' \'nonce-NONCE123\'')
    expect(header).toContain('style-src \'self\' \'nonce-NONCE123\'')
    expect(header).toContain('style-src-attr \'unsafe-inline\'')
    expect(header).not.toContain('upgrade-insecure-requests')
    expect(header).not.toMatch(/script-src[^;]*'unsafe-inline'/)
    expect(header).not.toMatch(/script-src[^;]*https:/)
  })

  it('strips meta-forbidden directives at build time from metaTemplate', () => {
    const resolved = resolveCsp({
      directives: {
        'frame-ancestors': ['\'self\''],
        'report-uri': '/csp-report',
        'sandbox': ['allow-scripts'],
      },
    })
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })

    expect(policy.metaTemplate).toBeDefined()
    const meta = renderHashTemplate(policy.metaTemplate!, ['\'sha256-aaa\'', '\'sha384-bbb\''], ['\'sha256-ccc\''])
    expect(meta).not.toContain('frame-ancestors')
    expect(meta).not.toContain('report-uri')
    expect(meta).not.toContain('sandbox')
    expect(meta).not.toContain('nonce-')
    expect(meta).toContain('script-src \'self\' \'sha256-aaa\' \'sha384-bbb\'')
    expect(meta).toContain('style-src \'self\' \'sha256-ccc\'')
  })

  it('handles sandbox: true and sandbox: [] as bare sandbox directive in HTTP header', () => {
    for (const sandbox of [true, [] as string[]]) {
      const resolved = resolveCsp({ directives: { sandbox } })
      if (!resolved) { throw new Error('expected resolved CSP') }
      const policy = compileCspPolicy(resolved, { dev: false, https: false })
      const header = policy.nonceParts!.join('N')
      expect(header).toMatch(/(?:^|; )sandbox(?:$|; )/)
    }
  })

  it('emits a pure staticHeader constant when nonces and hashes are not injected', () => {
    const resolved = resolveCsp({
      preset: 'none',
      nonce: false,
      directives: {
        'default-src': ['\'self\''],
        'img-src': ['\'self\'', 'data:'],
      },
    })
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })

    expect(policy.nonce).toBe(false)
    expect(policy.nonceParts).toBeUndefined()
    expect(policy.hashHeaderTemplate).toBeUndefined()
    expect(policy.staticHeader).toBe('default-src \'self\'; img-src \'self\' data:')
  })

  it('omits metaTemplate and uses report-only header when reportOnly is true', () => {
    const resolved = resolveCsp({ reportOnly: true })
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })

    expect(policy.headerName).toBe('content-security-policy-report-only')
    expect(policy.reportOnly).toBe(true)
    expect(policy.ssgMeta).toBe(false)
    expect(policy.metaTemplate).toBeUndefined()
  })

  it('omits upgrade-insecure-requests on HTTP dev even when enabled and keeps Vite HMR WebSockets allowed', () => {
    const resolved = resolveCsp({ directives: { 'upgrade-insecure-requests': true } })
    if (!resolved) { throw new Error('expected resolved CSP') }

    const prod = compileCspPolicy(resolved, { dev: false, https: false })
    expect(prod.nonceParts!.join('N')).toContain('upgrade-insecure-requests')

    const httpDev = compileCspPolicy(resolved, { dev: true, https: false })
    const httpDevHeader = httpDev.nonceParts!.join('N')
    expect(httpDevHeader).not.toContain('upgrade-insecure-requests')
    expect(httpDevHeader).toContain('connect-src \'self\' ws: wss:')

    const httpsDev = compileCspPolicy(resolved, { dev: true, https: true })
    expect(httpsDev.nonceParts!.join('N')).toContain('upgrade-insecure-requests')
  })

  it('allows app.cdnURL origin in strict preset directives', () => {
    const resolved = resolveCsp(true)
    if (!resolved) { throw new Error('expected resolved CSP') }

    const policy = compileCspPolicy(resolved, { dev: false, https: false, cdnOrigin: 'https://cdn.example.com' })
    const header = policy.nonceParts!.join('N')
    expect(header).toContain('style-src \'self\' https://cdn.example.com \'nonce-N\'')
    expect(header).toContain('img-src \'self\' data: https://cdn.example.com')
    expect(header).toContain('font-src \'self\' data: https://cdn.example.com')
    expect(header).toContain('connect-src \'self\' https://cdn.example.com')
  })

  it('falls back from strict-dynamic to self in hash templates when sri is false', () => {
    const resolved = resolveCsp({ sri: false })
    if (!resolved) { throw new Error('expected resolved CSP') }

    const policy = compileCspPolicy(resolved, { dev: false, https: false })
    expect(policy.nonceParts!.join('N')).toContain('script-src \'strict-dynamic\' \'nonce-N\'')
    const meta = renderHashTemplate(policy.metaTemplate!, ['\'sha256-inline\''], [])
    expect(meta).toContain('script-src \'self\' \'sha256-inline\'')
    expect(meta).not.toContain('\'strict-dynamic\'')
  })

  it('does not inject nonce or hash into directives containing unsafe-inline or none', () => {
    const resolved = resolveCsp({
      directives: {
        'style-src': ['\'self\'', '\'unsafe-inline\''],
        'script-src': ['\'none\''],
      },
    })
    if (!resolved) { throw new Error('expected resolved CSP') }

    const policy = compileCspPolicy(resolved, { dev: false, https: false })
    expect(policy.nonce).toBe(false)
    expect(policy.nonceParts).toBeUndefined()
    expect(policy.staticHeader).toContain('style-src \'self\' \'unsafe-inline\'')
    expect(policy.staticHeader).toContain('script-src \'none\'')
  })

  it('matches keywords in any case', () => {
    const compile = (directives: Record<string, string[]>, moduleSources: CompileCspContext['moduleSources'] = {}) => {
      const policy = compileCspPolicy(resolveCsp({ preset: 'none', directives }) as ResolvedCSPOptions, { dev: false, https: false, moduleSources })
      return policy.nonceParts?.join('N') ?? policy.staticHeader
    }

    expect(compile({ 'script-src': ['\'None\''], 'img-src': ['\'NONE\''] }, { 'img-src': ['https://module.test'] })).toBe('script-src \'none\'; img-src \'none\'')
    expect(compile({ 'style-src': ['\'Self\'', '\'Unsafe-Inline\''] })).toBe('style-src \'self\' \'unsafe-inline\'')
    expect(compile({ 'style-src': ['\'self\''] }, { 'style-src': ['\'Unsafe-Inline\''] })).toBe('style-src \'self\' \'unsafe-inline\'')
    expect(compile({ 'img-src': ['\'Self\'', '\'self\''] })).toBe('img-src \'self\'')
    expect(compile({ 'img-src': ['\'nonce-AbC\'', '\'sha256-AbC\'', 'https://a.test/Path'] })).toBe('img-src \'nonce-AbC\' \'sha256-AbC\' https://a.test/Path')
  })

  it('only treats none as a restriction when it is the sole source', () => {
    const compile = (scriptSrc: string[], moduleSource: string) => {
      const policy = compileCspPolicy(resolveCsp({ preset: 'none', directives: { 'script-src': scriptSrc } }) as ResolvedCSPOptions, { dev: false, https: false, moduleSources: { 'script-src': [moduleSource] } })
      return policy.nonceParts?.join('N') ?? policy.staticHeader
    }

    expect(compile(['\'none\'', '\'self\''], 'https://module.test')).toBe('script-src \'self\' https://module.test \'nonce-N\'')
    expect(compile(['\'self\''], '\'none\'')).toBe('script-src \'self\' \'nonce-N\'')
    expect(compile(['\'none\''], 'https://module.test')).toBe('script-src \'none\'')
  })

  it('drops unsafe-inline from explicit nonce targets in every mode', () => {
    const compile = (scriptSrc: string[], context: Partial<CompileCspContext> = {}, nonce: CSPOptions['nonce'] = { directives: ['script-src'] }) => {
      const policy = compileCspPolicy(resolveCsp({ preset: 'none', nonce, directives: { 'script-src': scriptSrc as CSPKeyword[] } }) as ResolvedCSPOptions, { dev: false, https: false, ...context })
      const hashed = (hashes: string[]) => policy.hashHeaderTemplate && renderHashTemplate(policy.hashHeaderTemplate, hashes, [])
      return { nonce: policy.nonceParts?.join('N'), hashed: hashed(['H']), unhashed: hashed([]), meta: policy.metaTemplate && renderHashTemplate(policy.metaTemplate, [], []), staticHeader: policy.staticHeader }
    }

    expect(compile(['\'self\'', '\'unsafe-inline\''])).toEqual({
      nonce: 'script-src \'self\' \'nonce-N\'',
      hashed: 'script-src \'self\' H',
      unhashed: 'script-src \'self\'',
      meta: 'script-src \'self\'',
      staticHeader: undefined,
    })
    expect(compile(['\'unsafe-inline\''])).toMatchObject({ nonce: 'script-src \'nonce-N\'', hashed: 'script-src H', unhashed: 'script-src' })
    expect(compile(['\'unsafe-inline\''], { staticScriptHashes: ['\'sha256-LOADER\''] })).toMatchObject({
      nonce: 'script-src \'sha256-LOADER\' \'nonce-N\'',
      unhashed: 'script-src \'sha256-LOADER\'',
    })
    expect(compile(['\'unsafe-inline\''], {}, false).staticHeader).toBe('script-src \'unsafe-inline\'')
    expect(compile(['\'unsafe-inline\''], {}, true).staticHeader).toBe('script-src \'unsafe-inline\'')
  })

  it('never allows unsafe-inline without a nonce in a directive that otherwise has one', () => {
    const parse = (policy = '') => new Map(policy.split('; ').map((directive) => {
      const [name, ...tokens] = directive.split(' ')
      return [name!, tokens]
    }))
    const unsafe = '\'unsafe-inline\''
    const directives: CSPOptions['directives'][] = [{}, { 'script-src': ['\'self\''] }, { 'script-src': [unsafe], 'style-src': [unsafe] }, { 'script-src': ['\'strict-dynamic\'', unsafe] }]
    const moduleKeys = ['script-src', 'script-src-elem', 'script-src-attr', 'style-src', 'style-src-elem'] as const
    let checked = 0

    for (const preset of ['strict', 'none'] as const) {
      for (const nonce of [true, { directives: ['script-src'] }, { directives: ['script-src-elem', 'style-src'] }] satisfies CSPOptions['nonce'][]) {
        for (const own of directives) {
          for (const key of moduleKeys) {
            const policy = compileCspPolicy(resolveCsp({ preset, nonce, directives: own }) as ResolvedCSPOptions, {
              dev: false,
              https: false,
              moduleSources: { [key]: [unsafe], 'script-src-attr': ['\'unsafe-hashes\'', ...key === 'script-src-attr' ? [unsafe] : []] },
            })
            const withoutNonce = [policy.hashHeaderTemplate, policy.metaTemplate].map(template => parse(template && renderHashTemplate(template, ['HASH'], ['HASH'])))
            for (const [name, tokens] of parse(policy.nonceParts?.join('N'))) {
              if (!tokens.includes('\'nonce-N\'')) { continue }
              checked++
              for (const cached of withoutNonce) {
                expect(cached.get(name), `${name} of ${JSON.stringify({ preset, nonce, own, key })}`).toContain('HASH')
                expect(cached.get(name)).not.toContain(unsafe)
                if (name === 'script-src' && key !== 'script-src-attr') {
                  expect(cached.get('script-src-attr') ?? []).not.toContain(unsafe)
                }
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(50)
  })

  it('adds the nonce to a directive that module sources split from an explicit nonce target', () => {
    const compile = (directives: CSPOptions['directives']) => compileCspPolicy(
      resolveCsp({ preset: 'none', nonce: { directives: ['script-src'] }, directives }) as ResolvedCSPOptions,
      { dev: false, https: false, moduleSources: { 'script-src-elem': ['https://m.test'] } },
    ).nonceParts!.join('N')

    expect(compile({ 'script-src': ['\'self\''] })).toBe('script-src \'self\' \'nonce-N\'; script-src-elem \'self\' https://m.test \'nonce-N\'')
    expect(compile({ 'script-src': ['\'self\''], 'script-src-elem': ['https://own.test'] })).toBe('script-src \'self\' \'nonce-N\'; script-src-elem https://own.test https://m.test')
  })
})

describe('resolveCspRendererConfig', () => {
  it('shares module sources and route rule IDs between copies of `@nuxt/kit`', async () => {
    vi.resetModules()
    const copy = await import('../../kit/src/internal/csp.ts')
    expect(copy.resolveCspRendererConfig).not.toBe(resolveCspRendererConfig)

    const rule = (host: string) => ({ csp: { directives: { 'img-src': [host] } } })
    const nuxt = mockNuxt({ csp: resolveCsp(true), routeRules: { '/a': rule('https://a.test'), '/b': rule('https://b.test') } })
    copy.registerModuleCspSources({ 'img-src': ['https://module.test'] }, nuxt)
    expect(resolveCspRendererConfig(nuxt).input?.context.moduleSources).toEqual({ 'img-src': ['https://module.test'] })
    expect(resolveCspRendererConfig(mockNuxt({ csp: resolveCsp(true) })).input?.context.moduleSources).toBeUndefined()

    const reversed: Record<string, Record<string, any>> = { '/b': rule('https://b.test'), '/a': rule('https://a.test') }
    copy.assignCspRouteRuleIds(nuxt, reversed)
    const { rules } = resolveCspRendererConfig(nuxt).input!
    for (const path in reversed) {
      expect(rules![Object.keys(reversed[path]!['~cspRules'])[0]!]).toEqual(reversed[path]!.csp)
    }
  })

  it('returns all flags false when CSP is disabled', () => {
    expect(resolveCspRendererConfig(mockNuxt())).toEqual({ enabled: false, hasNonce: false, hasSri: false })
  })

  it('derives nonce and SRI flags from the global and route-rule options', () => {
    const strict = resolveCspRendererConfig(mockNuxt({ csp: resolveCsp(true) }))
    expect(strict).toMatchObject({ enabled: true, hasNonce: true, hasSri: true })
    expect(strict.input?.rules).toBeUndefined()

    expect(resolveCspRendererConfig(mockNuxt({ csp: resolveCsp({ nonce: false, sri: false }) }))).toMatchObject({ hasNonce: false, hasSri: false })
    expect(resolveCspRendererConfig(mockNuxt({
      csp: resolveCsp({ nonce: false }),
      routeRules: { '/nonce': { csp: { nonce: true } } },
    })).hasNonce).toBe(true)
    expect(resolveCspRendererConfig(mockNuxt({ routeRules: { '/strict': { csp: true } } }))).toMatchObject({ enabled: true, hasNonce: true })
  })

  it('resolves rank-sorted route rule IDs and policies for overlapping nested rules including named catch-alls and same-directive overrides', () => {
    const a = { directives: { 'frame-ancestors': ['\'none\''], 'img-src': ['\'self\'', 'https://a.test'] } }
    const b = { directives: { 'img-src': ['\'self\'', 'https://b.test'], 'connect-src': ['\'self\'', 'https://b.test'] } }
    const c = { directives: { 'font-src': ['\'self\'', 'https://fonts.test'] } }
    const nuxt = mockNuxt({
      csp: resolveCsp({ preset: 'none', directives: {} }),
      routeRules: {
        '/docs/a/b': { csp: c },
        '/docs/a/**': { csp: b },
        '/docs/:path*': { csp: a },
        '/disabled': { csp: false },
      },
    })
    assignCspRouteRuleIds(nuxt)
    const { cfg, policyFor } = compileForRoutes(nuxt)
    expect(cfg.enabled).toBe(true)

    const marker = (pattern: string) => Object.entries((nuxt.options.routeRules[pattern] as any)['~cspRules'] as Record<string, number>)[0]!
    expect(Number(marker('/docs/a/b')[0])).toBeLessThan(Number(marker('/docs/:path*')[0]))
    expect(marker('/docs/:path*')[1]).toBeLessThan(marker('/docs/a/**')[1])
    expect(marker('/docs/a/**')[1]).toBeLessThan(marker('/docs/a/b')[1])

    const pairHeader = headerOf(policyFor('/docs/a/b', '/docs/:path*'))
    expect(pairHeader).toContain('frame-ancestors \'none\'')
    expect(pairHeader).toContain('font-src \'self\' https://fonts.test')

    const tripleHeader = headerOf(policyFor('/docs/a/b', '/docs/:path*', '/docs/a/**'))
    expect(tripleHeader).toContain('frame-ancestors \'none\'')
    expect(tripleHeader).toContain('img-src \'self\' https://b.test')
    expect(tripleHeader).not.toContain('https://a.test')
    expect(tripleHeader).toContain('connect-src \'self\' https://b.test')
    expect(tripleHeader).toContain('font-src \'self\' https://fonts.test')

    expect(policyFor('/disabled')).toBeUndefined()
  })

  it('applies every matched rule, whichever patterns matched together', () => {
    const routeRules = {
      '/account-:id': { csp: { reportOnly: false } },
      '/account-settings': { csp: { directives: { 'img-src': ['\'self\'', 'https://img.test'] } } },
      '/docs/c\\+\\+/**': { csp: { reportOnly: false } },
      '/docs/c++/guide': { csp: { directives: { 'img-src': ['\'self\'', 'https://img.test'] } } },
      '/a/**': { csp: { reportOnly: false } },
      '/b/**': { csp: { directives: { 'img-src': ['\'self\'', 'https://img.test'] } } },
    }
    const nuxt = mockNuxt({ csp: resolveCsp({ reportOnly: true }), routeRules })
    assignCspRouteRuleIds(nuxt)
    const { policyFor } = compileForRoutes(nuxt)

    for (const [enforcing, child] of [['/account-:id', '/account-settings'], ['/docs/c\\+\\+/**', '/docs/c++/guide'], ['/a/**', '/b/**']] as const) {
      const policy = policyFor(enforcing, child)
      expect(policy?.headerName).toBe('content-security-policy')
      expect(headerOf(policy)).toContain('frame-ancestors \'none\'')
      expect(headerOf(policy)).toContain('img-src \'self\' https://img.test')
    }
    expect(policyFor('/b/**')?.headerName).toBe('content-security-policy-report-only')
  })

  it('reuses compiled policies and keeps resolving once older ones are evicted', () => {
    const routeRules: Record<string, any> = {}
    for (let i = 0; i < 10; i++) {
      routeRules[`/section-${i}/**`] = { csp: { directives: { 'img-src': [`https://s${i}.example.test`] } } }
    }
    const nuxt = mockNuxt({ csp: resolveCsp(true), routeRules })
    assignCspRouteRuleIds(nuxt)
    const { policyFor } = compileForRoutes(nuxt)

    const initial = policyFor('/section-1/**', '/section-2/**')
    expect(policyFor('/section-2/**', '/section-1/**')).toBe(initial)
    const patterns = Object.keys(routeRules)
    for (let mask = 1; mask < 1 << patterns.length; mask++) {
      policyFor(...patterns.filter((_, i) => mask & (1 << i)))
    }
    const recompiled = policyFor('/section-1/**', '/section-2/**')
    expect(recompiled).not.toBe(initial)
    expect(recompiled).toEqual(initial)
  })

  it('keeps an empty or fully dropped `trusted-types` allowlist as `\'none\'`', () => {
    for (const list of [[], ['bad;name']]) {
      const policy = compileCspPolicy({ ...resolveCsp({ preset: 'none', nonce: false }) as ResolvedCSPOptions, directives: { 'trusted-types': list } }, { dev: false, https: false })
      expect(policy.staticHeader).toBe('trusted-types \'none\'')
    }
  })

  it('drops sources and reporting URLs that cannot be written into a header', () => {
    const policy = compileCspPolicy({
      ...resolveCsp({ preset: 'none', nonce: false }) as ResolvedCSPOptions,
      directives: { 'img-src': ['https://ok.test', 'https://报告.test', 'https://a.test, script-src *', 'https://b.test https://c.test'] },
      reporting: { ok: 'https://reports.test/ok', slash: 'https://reports.test/a\\b', wide: 'https://reports.test/报告' },
    }, { dev: false, https: false })

    expect(policy.staticHeader).toBe('img-src https://ok.test; report-to ok')
    expect(policy.reportingEndpoints).toBe('ok="https://reports.test/ok"')
    expect(() => new Headers({ 'reporting-endpoints': policy.reportingEndpoints!, 'content-security-policy': policy.staticHeader! })).not.toThrow()
  })

  it('preserves empty source-list directives as deny-all instead of dropping them', () => {
    const resolved = resolveCsp({
      preset: 'none',
      nonce: false,
      sri: false,
      ssgMeta: false,
      directives: { 'default-src': [] },
    })
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })
    expect(policy.staticHeader).toBe('default-src \'none\'')
  })

  it('falls back from strict-dynamic to self in dev mode when nonce is false and SRI is inactive', () => {
    const { cfg, policy } = compileForRoutes(mockNuxt({
      csp: resolveCsp({ nonce: false }),
      dev: true,
    }))
    expect(cfg.hasSri).toBe(false)
    expect(cfg.hasNonce).toBe(false)
    const header = policy!.hashHeaderTemplate!.segments.join('')
    expect(header).toContain('script-src \'self\'')
    expect(header).not.toContain('\'strict-dynamic\'')
  })

  it('merges module sources from addCspSources without overriding disabled or none directives', () => {
    const nuxt = mockNuxt({
      csp: resolveCsp({
        directives: {
          'object-src': ['\'none\''],
          'font-src': false,
        },
      }),
    })
    addCspSources({
      'img-src': ['https://images.example.com'],
      'connect-src': 'https://api.example.com',
      'object-src': ['https://blocked.example.com'],
      'font-src': ['https://fonts.gstatic.com'],
    }, nuxt)

    const header = compileForRoutes(nuxt).policy!.nonceParts!.join('N')
    expect(header).toContain('img-src \'self\' data: https://images.example.com')
    expect(header).toContain('connect-src \'self\' https://api.example.com')
    expect(header).toContain('object-src \'none\'')
    expect(header).not.toContain('https://blocked.example.com')
    expect(header).not.toContain('font-src')
  })

  it('warns once for each unsafe value it drops from module sources, route rules, and reporting endpoints', () => {
    const warn = vi.spyOn(buildDiagnostics, 'NUXT_B1043').mockImplementation(() => ({}) as any)
    const nuxt = mockNuxt({
      csp: resolveCsp(true),
      routeRules: {
        '/embed/**': {
          csp: {
            directives: { 'img-src': ['\'self\'', 'https://ok.example', 'https://a.example; script-src *'] },
            reporting: { 'csp-endpoint': 'https://reports.example/"x' },
          },
        },
      },
    })
    addCspSources({ 'script-src': ['https://cdn.example', 'https://b.example\nscript-src *'] }, nuxt)

    const cfg = resolveCspRendererConfig(nuxt)
    resolveCspRendererConfig(nuxt)

    expect(warn.mock.calls.map(([params]) => params.source)).toEqual([
      '`addCspSources()` for `script-src`',
      '`routeRules[\'/embed/**\'].csp.directives[\'img-src\']`',
      '`routeRules[\'/embed/**\'].csp.reporting[\'csp-endpoint\']`',
    ])
    assignCspRouteRuleIds(nuxt)
    const { policyFor } = compileForRoutes(nuxt)
    const policies = JSON.stringify([cfg.input?.context, policyFor('/embed/**')])
    expect(policies).toContain('https://ok.example')
    expect(policies).not.toContain('a.example')
    expect(policies).not.toContain('b.example')
    warn.mockRestore()
  })

  it('pre-hashes static spaLoadingTemplate style and script blocks at build time', () => {
    const css = '.loader{color:green}'
    const js = 'window.__loader="</scripture>";window.__ready=1'
    const html = `<style>${css}</style ><script data-src="/ignored" data-type="application/json">${js.replace('=', '=\r\n')}</script ><script type="application/json">{"x":1}</script><script src="/ext.js"></script>`
    const { scriptHashes, styleHashes } = extractStaticHtmlHashes(html, 'sha256')
    const expectedScript = `'sha256-${createHash('sha256').update(js.replace('=', '=\n')).digest('base64')}'`
    const expectedStyle = `'sha256-${createHash('sha256').update(css).digest('base64')}'`

    expect(scriptHashes).toEqual([expectedScript])
    expect(styleHashes).toEqual([expectedStyle])

    const slashClosed = extractStaticHtmlHashes('<style>a{}</style/><script>window.a=1</script/><script>window.b=1</script>', 'sha256')
    expect(slashClosed.styleHashes).toHaveLength(1)
    expect(slashClosed.scriptHashes).toHaveLength(2)

    expect(extractStaticHtmlHashes('<script data-note="x src=\'/a.js\' type=\'text/plain\'">window.a=1</script>', 'sha256').scriptHashes).toHaveLength(1)
    expect(extractStaticHtmlHashes('<script async src>window.a=1</script>', 'sha256').scriptHashes).toHaveLength(0)

    const header = compileForRoutes(mockNuxt({ csp: resolveCsp(true) }), {}, { spaTemplate: html }).policy!.nonceParts!.join('N')
    expect(header).toContain(`script-src 'strict-dynamic' ${expectedScript} 'nonce-N'`)
    expect(header).toContain(`style-src 'self' ${expectedStyle} 'nonce-N'`)
  })

  it('compiles Reporting-Endpoints header and auto-populates report-to for a single endpoint', () => {
    const single = resolveCsp({
      reporting: { 'csp-endpoint': 'https://reports.example.com/csp' },
    })
    if (!single) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(single, { dev: false, https: false })
    expect(policy.reportingEndpoints).toBe('csp-endpoint="https://reports.example.com/csp"')
    expect(policy.nonceParts!.join('N')).toContain('report-to csp-endpoint')

    const optedOut = resolveCsp({
      reporting: { 'csp-endpoint': 'https://reports.example.com/csp' },
      directives: { 'report-to': false },
    })
    if (!optedOut) { throw new Error('expected resolved CSP') }
    const optedOutPolicy = compileCspPolicy(optedOut, { dev: false, https: false })
    expect(optedOutPolicy.reportingEndpoints).toBe('csp-endpoint="https://reports.example.com/csp"')
    expect(optedOutPolicy.nonceParts!.join('N')).not.toContain('report-to')
  })

  it('exposes runtimeCdnDirectives metadata on strict preset policies', () => {
    const resolved = resolveCsp({
      directives: { 'font-src': ['\'none\''] },
    })
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false, cdnOrigin: 'https://build.cdn.test' })
    expect(policy.buildCdnOrigin).toBe('https://build.cdn.test')
    expect(policy.runtimeCdnDirectives).toEqual(['script-src', 'style-src', 'img-src', 'connect-src'])
  })

  it('inherits script-src rather than default-src when addCspSources creates script-src-elem', () => {
    const nuxt = mockNuxt({
      csp: resolveCsp({
        preset: 'none',
        nonce: false,
        directives: {
          'default-src': ['\'self\''],
          'script-src': ['https://scripts.example.test'],
        },
      }),
    })
    addCspSources({ 'script-src-elem': 'https://module.example.test' }, nuxt)
    const header = compileForRoutes(nuxt).policy!.hashHeaderTemplate!.segments.join('')
    const elemDirective = header.split('; ').find(p => p.startsWith('script-src-elem '))!
    expect(elemDirective).toContain('https://scripts.example.test')
    expect(elemDirective).toContain('https://module.example.test')
    expect(elemDirective).not.toContain('\'self\'')
  })

  it('inherits module sources a fallback directive receives whatever order modules register them in', () => {
    const nuxt = mockNuxt({
      csp: resolveCsp({ preset: 'none', nonce: false, directives: { 'default-src': ['\'self\''] } }),
    })
    addCspSources({ 'script-src-elem': 'https://elem.test', 'worker-src': 'blob:' }, nuxt)
    addCspSources({ 'script-src': 'https://script.test', 'child-src': 'https://child.test' }, nuxt)
    const directives = compileForRoutes(nuxt).policy!.hashHeaderTemplate!.segments.join('').split('; ')
    expect(directives).toContain('script-src-elem \'self\' https://script.test https://elem.test')
    expect(directives).toContain('worker-src \'self\' https://child.test blob:')
  })

  it('inherits a default-src that module sources create', () => {
    const nuxt = mockNuxt({ csp: resolveCsp({ preset: 'none', nonce: false }) })
    addCspSources({ 'img-src': 'https://img.test', 'default-src': '\'self\'' }, nuxt)
    expect(compileForRoutes(nuxt).policy!.staticHeader).toBe('default-src \'self\'; img-src \'self\' https://img.test')
  })

  it('deep-merges reporting endpoints when compiling overlapping CSP route rules', () => {
    const parent = { reporting: { parent: 'https://reports.test/parent' } }
    const child = { reporting: { child: 'https://reports.test/child' }, directives: { 'img-src': ['\'none\''] } }
    const nuxt = mockNuxt({
      csp: false,
      routeRules: { '/a/**': { csp: parent }, '/a/b/**': { csp: child } },
    })
    assignCspRouteRuleIds(nuxt)
    const compiled = compileForRoutes(nuxt).policyFor('/a/**', '/a/b/**')
    expect(compiled).toBeDefined()
    expect(compiled!.nonceParts!.join('N')).toContain('img-src \'none\'')
    expect(compiled!.reportingEndpoints).toContain('parent="https://reports.test/parent"')
    expect(compiled!.reportingEndpoints).toContain('child="https://reports.test/child"')
  })

  it('walks the full worker-src fallback chain (child-src -> script-src -> default-src)', () => {
    const nuxt = mockNuxt({
      csp: resolveCsp({
        preset: 'none',
        nonce: false,
        directives: {
          'default-src': ['\'none\''],
          'script-src': ['\'self\''],
        },
      }),
    })
    addCspSources({ 'worker-src': 'blob:' }, nuxt)
    const header = compileForRoutes(nuxt).policy!.hashHeaderTemplate!.segments.join('')
    expect(header).toContain('worker-src \'self\' blob:')
  })

  it('stamps ~cspRules markers when writeRouteRules commits inline page rules', () => {
    const nuxt = mockNuxt({
      csp: resolveCsp(true),
      routeRules: {},
    })
    writeRouteRules(nuxt, 'app', {
      '/inline-disabled': { csp: false },
      '/inline-override': { csp: { directives: { 'img-src': ['https://inline.test'] } } },
    })
    const rules = nuxt.options.routeRules as Record<string, any>
    expect(rules['/inline-disabled']['~cspRules']).toBeDefined()
    expect(rules['/inline-override']['~cspRules']).toBeDefined()
    const { policyFor } = compileForRoutes(nuxt, rules)
    expect(policyFor('/inline-disabled')).toBeUndefined()
    expect(headerOf(policyFor('/inline-override'))).toContain('img-src https://inline.test')
  })

  it('keeps Nitro markers and compiled policies synchronized when inline CSP rules are written after Nitro init', async () => {
    const nitroRouteRules: Record<string, any> = {
      '/protected': { csp: true },
    }
    const nuxt = mockNuxt({
      csp: false,
      routeRules: { '/protected': { csp: true } },
    }) as any
    nuxt._nitro = {
      options: { routeRules: nitroRouteRules },
      updateConfig: ({ routeRules }: { routeRules: Record<string, any> }) => {
        nuxt._nitro.options.routeRules = routeRules
      },
      routing: { sync: () => {} },
    }
    assignCspRouteRuleIds(nuxt, nitroRouteRules)
    const initialProtectedId = Object.keys(nitroRouteRules['/protected']['~cspRules'])[0]!
    await writeRouteRules(nuxt, 'app', {
      '/aaa': { csp: true },
    })

    const liveRules = nuxt._nitro.options.routeRules
    const aaaId = Object.keys(liveRules['/aaa']['~cspRules'])[0]!
    const protectedId = Object.keys(liveRules['/protected']['~cspRules'])[0]!
    expect(protectedId).toBe(initialProtectedId)
    expect(aaaId).not.toBe(protectedId)

    const { cfg, policyFor } = compileForRoutes(nuxt, liveRules)
    expect(cfg.enabled).toBe(true)
    expect(headerOf(policyFor('/aaa'))).toContain('frame-ancestors \'none\'')
    expect(headerOf(policyFor('/protected'))).toContain('frame-ancestors \'none\'')
  })

  it('registers CSP when a module adds a CSP route rule during setup and stamps late nitro:config additions in nitro:init', async () => {
    const { createHooks } = await import('hookable')
    const { runWithNuxtContext } = await import('@nuxt/kit')
    const { setupCsp } = await import('../src/csp/setup.ts')
    const hooks = createHooks()
    const nitroRouteRules: Record<string, any> = {
      '/module-route': { csp: true },
    }
    const nuxt = {
      ...mockNuxt({ csp: false, routeRules: { '/module-route': { csp: true } } }),
      options: {
        ...mockNuxt({ csp: false, routeRules: { '/module-route': { csp: true } } }).options,
        builder: '@nuxt/vite-builder',
        app: { buildAssetsDir: '/_nuxt/', cdnURL: '' },
        experimental: {},
      },
      hooks,
      hook: hooks.hook.bind(hooks),
      callHook: hooks.callHook.bind(hooks),
      buildOutputs: {},
    } as any

    runWithNuxtContext(nuxt, () => setupCsp(nuxt))
    expect((nuxt.options.routeRules['/module-route'] as any)['~cspRules']).toBeDefined()

    // Simulate a late nitro:config callback adding a second CSP route directly to Nitro
    nitroRouteRules['/late-nitro'] = { csp: false }
    let synced = false
    await hooks.callHook('nitro:init', {
      options: { routeRules: nitroRouteRules },
      routing: { sync: () => { synced = true } },
    })
    expect(synced).toBe(true)
    expect(nitroRouteRules['/late-nitro']['~cspRules']).toBeDefined()
    expect(nitroRouteRules['/module-route']['~cspRules']).toBeDefined()
  })

  it('adds its client plugins to the app when only an inline route rule enables CSP', async () => {
    const { createHooks } = await import('hookable')
    const { runWithNuxtContext } = await import('@nuxt/kit')
    const { setupCsp } = await import('../src/csp/setup.ts')
    const hooks = createHooks()
    const base = mockNuxt({ csp: false })
    const nuxt = {
      ...base,
      options: { ...base.options, builder: '@nuxt/webpack-builder', plugins: [], app: { buildAssetsDir: '/_nuxt/', cdnURL: '' }, experimental: { inlineRouteRules: true } },
      hooks,
      hook: hooks.hook.bind(hooks),
      callHook: hooks.callHook.bind(hooks),
      buildOutputs: {},
    } as any

    runWithNuxtContext(nuxt, () => setupCsp(nuxt))
    nuxt.options.routeRules['/inline'] = { csp: true }
    const app = { plugins: [] as Array<{ src: string }> }
    await runWithNuxtContext(nuxt, () => hooks.callHook('app:templates', app))

    expect(app.plugins.map(plugin => plugin.src)).toEqual([expect.stringMatching(/webpack-nonce\.client\.[cm]?[jt]s$/)])
  })

  it('registers CSP when the first rule to enable it is added in nitro:config', async () => {
    const { createHooks } = await import('hookable')
    const { runWithNuxtContext } = await import('@nuxt/kit')
    const { setupCsp } = await import('../src/csp/setup.ts')
    const hooks = createHooks()
    const base = mockNuxt({ csp: false })
    const nuxt = {
      ...base,
      options: { ...base.options, builder: '@nuxt/vite-builder', app: { buildAssetsDir: '/_nuxt/', cdnURL: '' }, experimental: {} },
      hooks,
      hook: hooks.hook.bind(hooks),
      callHook: hooks.callHook.bind(hooks),
      buildOutputs: {},
    } as any

    runWithNuxtContext(nuxt, () => setupCsp(nuxt))
    expect(nuxt.buildOutputs.sriHashes).toBeUndefined()

    const routeRules: Record<string, any> = { '/late': { csp: true } }
    const sync = vi.fn()
    nuxt._nitro = { options: { routeRules }, routing: { sync } }
    await runWithNuxtContext(nuxt, () => hooks.callHook('app:templates', { plugins: [] }))

    expect(routeRules['/late']['~cspRules']).toBeDefined()
    expect(sync).toHaveBeenCalled()
    expect(nuxt.buildOutputs.sriHashes).toBeDefined()
  })
})
