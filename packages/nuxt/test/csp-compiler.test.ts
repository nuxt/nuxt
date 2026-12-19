import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import { addCspSources } from '@nuxt/kit'
import { compileCspPolicy, compileCspRendererConfig, extractStaticHtmlHashes } from '@nuxt/kit/internal'
import { resolveCsp } from '../src/config/resolve/csp.ts'
import { renderHashTemplate } from '../src/runtime/server/renderer/csp.ts'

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
})

describe('compileCspRendererConfig', () => {
  it('returns all flags false when CSP is disabled', () => {
    expect(compileCspRendererConfig(mockNuxt())).toEqual({
      enabled: false,
      hasNonce: false,
      hasRuntimeHash: false,
      hasSri: false,
      hasSsgMeta: false,
      hasRouteRules: false,
    })
  })

  it('keeps hasRuntimeHash false on uncached SSR app with nonces enabled', () => {
    const cfg = compileCspRendererConfig(mockNuxt({ csp: resolveCsp(true) }))
    expect(cfg.enabled).toBe(true)
    expect(cfg.hasNonce).toBe(true)
    expect(cfg.hasRuntimeHash).toBe(false)
    expect(cfg.hasSri).toBe(true)
    expect(cfg.hasSsgMeta).toBe(true)
    expect(cfg.hasRouteRules).toBe(false)
    expect(cfg.policy?.hashHeaderTemplate).toBeDefined()
  })

  it('enables hasRuntimeHash when cached routes exist or nonce is false', () => {
    const withCache = compileCspRendererConfig(mockNuxt({
      csp: resolveCsp(true),
      routeRules: { '/cached': { cache: { maxAge: 60 } } },
    }))
    expect(withCache.hasRuntimeHash).toBe(true)
    expect(withCache.policy?.hashHeaderTemplate).toBeDefined()

    const withoutNonce = compileCspRendererConfig(mockNuxt({
      csp: resolveCsp({ nonce: false }),
    }))
    expect(withoutNonce.hasNonce).toBe(false)
    expect(withoutNonce.hasRuntimeHash).toBe(true)
  })

  it('pre-compiles route rule matcher and policies for overlapping nested rules including same-directive overrides', () => {
    const a = { directives: { 'img-src': ['\'self\'', 'https://a.test'] } }
    const b = { directives: { 'img-src': ['\'self\'', 'https://b.test'], 'connect-src': ['\'self\'', 'https://b.test'] } }
    const c = { directives: { 'frame-ancestors': ['\'self\'', 'https://partner.test'] } }
    const cfg = compileCspRendererConfig(mockNuxt({
      csp: false,
      routeRules: {
        '/a/**': { csp: a },
        '/a/b/**': { csp: b },
        '/a/b/c': { csp: c },
        '/disabled': { csp: false },
      },
    }))

    expect(cfg.enabled).toBe(true)
    expect(cfg.hasRouteRules).toBe(true)
    expect(cfg.routeMatcherCode).toBeDefined()

    const match = new Function(`return ${cfg.routeMatcherCode}`)() as (path: string) => number[]

    const parentIds = match('/a/only')
    const parentPolicy = cfg.routePolicies?.[parentIds.join(',')]
    expect(parentPolicy?.nonceParts?.join('N')).toContain('img-src \'self\' https://a.test')

    const childIds = match('/a/b/page')
    const childPolicy = cfg.routePolicies?.[childIds.join(',')]
    expect(childPolicy).toBeDefined()
    expect(childPolicy!.nonceParts!.join('N')).toContain('img-src \'self\' https://b.test')
    expect(childPolicy!.nonceParts!.join('N')).not.toContain('https://a.test')
    expect(childPolicy!.nonceParts!.join('N')).toContain('connect-src \'self\' https://b.test')

    const leafIds = match('/a/b/c')
    const leafPolicy = cfg.routePolicies?.[leafIds.join(',')]
    expect(leafPolicy).toBeDefined()
    const leafHeader = leafPolicy!.nonceParts!.join('N')
    expect(leafHeader).toContain('img-src \'self\' https://b.test')
    expect(leafHeader).toContain('connect-src \'self\' https://b.test')
    expect(leafHeader).toContain('frame-ancestors \'self\' https://partner.test')

    const disabledIds = match('/disabled')
    expect(cfg.routePolicies?.[disabledIds.join(',')]).toBeNull()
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
    const cfg = compileCspRendererConfig(mockNuxt({
      csp: resolveCsp({ nonce: false }),
      dev: true,
    }))
    expect(cfg.hasSri).toBe(false)
    expect(cfg.hasNonce).toBe(false)
    const header = cfg.policy!.hashHeaderTemplate!.segments.join('')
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

    const cfg = compileCspRendererConfig(nuxt)
    const header = cfg.policy!.nonceParts!.join('N')
    expect(header).toContain('img-src \'self\' data: https://images.example.com')
    expect(header).toContain('connect-src \'self\' https://api.example.com')
    expect(header).toContain('object-src \'none\'')
    expect(header).not.toContain('https://blocked.example.com')
    expect(header).not.toContain('font-src')
  })

  it('pre-hashes static spaLoadingTemplate style and script blocks at build time', () => {
    const css = '.loader{color:green}'
    const js = 'window.__loader=1'
    const html = `<style>${css}</style ><script data-src="/ignored" data-type="application/json">${js.replace('=', '=\r\n')}</script ><script type="application/json">{"x":1}</script><script src="/ext.js"></script>`
    const { scriptHashes, styleHashes } = extractStaticHtmlHashes(html, 'sha256')
    const expectedScript = `'sha256-${createHash('sha256').update(js.replace('=', '=\n')).digest('base64')}'`
    const expectedStyle = `'sha256-${createHash('sha256').update(css).digest('base64')}'`

    expect(scriptHashes).toEqual([expectedScript])
    expect(styleHashes).toEqual([expectedStyle])

    const cfg = compileCspRendererConfig(mockNuxt({ csp: resolveCsp(true) }), { spaTemplate: html })
    const header = cfg.policy!.nonceParts!.join('N')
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
    expect(policy.runtimeCdnDirectives).toEqual(['style-src', 'img-src', 'connect-src'])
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
    const cfg = compileCspRendererConfig(nuxt)
    const header = cfg.policy!.hashHeaderTemplate!.segments.join('')
    const elemDirective = header.split('; ').find(p => p.startsWith('script-src-elem '))!
    expect(elemDirective).toContain('https://scripts.example.test')
    expect(elemDirective).toContain('https://module.example.test')
    expect(elemDirective).not.toContain('\'self\'')
  })

  it('deep-merges reporting endpoints when compiling overlapping CSP route rules', () => {
    const parent = { reporting: { parent: 'https://reports.test/parent' } }
    const child = { reporting: { child: 'https://reports.test/child' }, directives: { 'img-src': ['\'none\''] } }
    const cfg = compileCspRendererConfig(mockNuxt({
      csp: false,
      routeRules: { '/a/**': { csp: parent }, '/a/b/**': { csp: child } },
    }))
    const match = new Function(`return ${cfg.routeMatcherCode}`)() as (path: string) => number[]
    const ids = match('/a/b/page')
    const compiled = cfg.routePolicies?.[ids.join(',')]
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
    const cfg = compileCspRendererConfig(nuxt)
    const header = cfg.policy!.hashHeaderTemplate!.segments.join('')
    expect(header).toContain('worker-src \'self\' blob:')
  })

  it('does not generate cross-product combinations for disjoint wildcard route rules', () => {
    const routeRules: Record<string, any> = {}
    for (let i = 0; i < 10; i++) {
      routeRules[`/section-${i}/**`] = { csp: { directives: { 'img-src': [`https://s${i}.example.test`] } } }
    }
    const cfg = compileCspRendererConfig(mockNuxt({ csp: false, routeRules }))
    expect(Object.keys(cfg.routePolicies || {})).toHaveLength(10)
  })
})
