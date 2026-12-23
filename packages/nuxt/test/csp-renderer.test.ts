import { createHash } from 'node:crypto'
import process from 'node:process'
import { useHead, useHeadSafe } from 'unhead'
import { createHead, renderSSRHead } from 'unhead/server'
import { describe, expect, it, vi } from 'vitest'
import { resolveCsp } from '../src/config/resolve/csp.ts'
import {
  attachCspHeadPlugin,
  computeContentHash,
  generateCspNonce,
  getRenderedTagContent,
  insertMetaCspTag,
  lookupSriHash,
  withRuntimeCdnOrigin,
} from '../src/runtime/server/renderer/csp.ts'
import { compileCspPolicy, renderHashTemplate } from '../src/runtime/server/renderer/csp-compiler.ts'
import type { ResolvedCSPOptions } from '@nuxt/schema'
import type { CspRenderState } from '../src/runtime/server/renderer/csp.ts'
import { getNonceableLinkKind, isExecutableScriptType } from '../src/csp/runtime/tags.ts'
import { formatCspViolation } from '../src/csp/runtime/format-violation.ts'
import { getCspNonce, getPrerenderCspHeaders } from '../src/server/csp.ts'

describe('CSP renderer utilities', () => {
  it('generates unique 128-bit base64 nonces', () => {
    const nonces = Array.from({ length: 600 }, () => generateCspNonce())
    expect(new Set(nonces).size).toBe(nonces.length)
    for (const nonce of nonces) {
      expect(nonce).toMatch(/^[a-z0-9+/]{22}==$/i)
      expect(Buffer.from(nonce, 'base64').toString('base64')).toBe(nonce)
    }
  })

  it('classifies executable script types accurately', () => {
    expect(isExecutableScriptType(undefined)).toBe(true)
    expect(isExecutableScriptType('')).toBe(true)
    expect(isExecutableScriptType('module')).toBe(true)
    expect(isExecutableScriptType('importmap')).toBe(true)
    expect(isExecutableScriptType('speculationrules')).toBe(true)
    expect(isExecutableScriptType('text/javascript')).toBe(true)
    expect(isExecutableScriptType('application/javascript; charset=utf-8')).toBe(true)

    expect(isExecutableScriptType('application/json')).toBe(false)
    expect(isExecutableScriptType('application/ld+json')).toBe(false)
    expect(isExecutableScriptType('text/plain')).toBe(false)
    expect(isExecutableScriptType('text/template')).toBe(false)
  })

  it('classifies nonceable link tags accurately', () => {
    expect(getNonceableLinkKind({ rel: 'stylesheet' })).toBe('style')
    expect(getNonceableLinkKind({ rel: 'alternate stylesheet' })).toBe('style')
    expect(getNonceableLinkKind({ rel: 'modulepreload' })).toBe('script')
    expect(getNonceableLinkKind({ rel: 'preload', as: 'script' })).toBe('script')
    expect(getNonceableLinkKind({ rel: 'preload', as: 'style' })).toBe('style')

    expect(getNonceableLinkKind({ rel: 'canonical' })).toBeUndefined()
    expect(getNonceableLinkKind({ rel: 'icon' })).toBeUndefined()
    expect(getNonceableLinkKind({ rel: 'preconnect' })).toBeUndefined()
    expect(getNonceableLinkKind({ rel: 'dns-prefetch' })).toBeUndefined()
    expect(getNonceableLinkKind({ rel: 'prefetch', as: 'script' })).toBeUndefined()
    expect(getNonceableLinkKind({ rel: 'preload', as: 'fetch' })).toBeUndefined()
    expect(getNonceableLinkKind({ rel: 'preload', as: 'font' })).toBeUndefined()
    expect(getNonceableLinkKind({ rel: 'preload', as: 'image' })).toBeUndefined()
  })

  it('looks up SRI hashes across relative and CDN URLs', () => {
    const hashes = {
      'entry.abc.js': 'sha384-JS',
      'entry.def.css': 'sha384-CSS',
      '/vendor.js': 'sha384-VENDOR',
      'https://external.example.com/sdk.js': 'sha384-SDK',
    }
    expect(lookupSriHash('/_nuxt/entry.abc.js', '/_nuxt/', hashes)).toBe('sha384-JS')
    expect(lookupSriHash('https://cdn.example.com/_nuxt/entry.def.css?v=1', 'https://cdn.example.com/_nuxt/', hashes)).toBe('sha384-CSS')
    expect(lookupSriHash('/vendor.js?v=2', '/_nuxt/', hashes)).toBe('sha384-VENDOR')
    expect(lookupSriHash('https://external.example.com/sdk.js', '/_nuxt/', hashes)).toBe('sha384-SDK')
    expect(lookupSriHash('/other/external.js', '/_nuxt/', hashes)).toBeUndefined()
    expect(lookupSriHash('/_nuxt/entry.abc.js', '/_nuxt/', { ...hashes, '/_nuxt/entry.abc.js': 'sha384-OVERRIDE' })).toBe('sha384-OVERRIDE')
    expect(lookupSriHash('/entry.abc.js', '/_nuxt/', hashes)).toBeUndefined()
    expect(lookupSriHash('entry.abc.js', '/_nuxt/', hashes)).toBeUndefined()
  })

  it('inserts meta CSP tag immediately after meta charset and escapes attributes', () => {
    const head = '<meta charset="utf-8"><meta name="viewport" content="width=device-width">'
    const out = insertMetaCspTag(head, 'default-src \'self\'; report-to "a&b"')
    expect(out).toBe('<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'; report-to &quot;a&amp;b&quot;"><meta name="viewport" content="width=device-width">')

    expect(insertMetaCspTag('<title>No charset</title>', 'default-src \'self\''))
      .toBe('<meta http-equiv="Content-Security-Policy" content="default-src \'self\'"><title>No charset</title>')
  })

  it('computes content hashes and normalizes CR/CRLF', () => {
    const code = 'window.__NUXT__={};window.__NUXT__.config={"→":1}'
    for (const algorithm of ['sha256', 'sha384', 'sha512'] as const) {
      expect(computeContentHash(code, algorithm)).toBe(`'${algorithm}-${createHash(algorithm).update(code, 'utf8').digest('base64')}'`)
    }
    expect(getRenderedTagContent({ tag: 'script', innerHTML: 'a\r\nb\rc' })).toBe('a\nb\nc')
  })

  it('falls back to Web Crypto hashing without node:crypto', async () => {
    vi.resetModules()
    vi.spyOn(process, 'getBuiltinModule').mockReturnValue(undefined)
    const { computeContentHash } = await import('../src/runtime/server/renderer/csp.ts')
    for (const algorithm of ['sha256', 'sha384', 'sha512'] as const) {
      for (const code of ['', 'window.__NUXT__={"→":1}']) {
        const hash = computeContentHash(code, algorithm)
        expect(hash).toBeInstanceOf(Promise)
        expect(await hash).toBe(`'${algorithm}-${createHash(algorithm).update(code, 'utf8').digest('base64')}'`)
      }
    }
    vi.restoreAllMocks()
  })
})

describe('attachCspHeadPlugin', () => {
  it('stamps nonces only on valid elements and attaches SRI with crossorigin', () => {
    const resolved = resolveCsp(true)
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })
    const head = createHead({ disableDefaults: true })
    const state: CspRenderState = {
      policies: [policy],
      nonce: 'TESTNONCE==',
      useNonce: true,
      needsHashes: false,
      skipHeaders: [],
      inlineScripts: [],
      inlineStyles: [],
      externalScriptHashes: new Set(),
    }

    attachCspHeadPlugin(
      head as any,
      state,
      '/_nuxt/',
      {
        'entry.js': 'sha384-ENTRY',
        'chunk.js': 'sha384-CHUNK',
        'app.css': 'sha384-STYLE',
      },
      true,
    )

    head.push({
      meta: [{ charset: 'utf-8' }],
      link: [
        { rel: 'canonical', href: 'https://example.com/' },
        { rel: 'icon', href: '/favicon.ico' },
        { rel: 'preconnect', href: 'https://fonts.googleapis.com' },
        { rel: 'preload', as: 'fetch', href: '/_payload.json', crossorigin: 'anonymous' },
        { rel: 'stylesheet', href: '/_nuxt/app.css' },
        { rel: 'modulepreload', as: 'script', href: '/_nuxt/chunk.js' },
      ],
      style: [{ innerHTML: 'body{color:red}' }],
      script: [
        { type: 'importmap', innerHTML: { imports: { '#entry': '/_nuxt/entry.js' } } },
        { type: 'speculationrules', innerHTML: { prefetch: [] } },
        { type: 'module', src: '/_nuxt/entry.js' },
        { type: 'application/json', id: '__NUXT_DATA__', innerHTML: '{"ok":true}' },
        { type: 'application/ld+json', innerHTML: '{"@type":"WebSite"}' },
        { innerHTML: 'window.__NUXT__={}' },
      ],
    })

    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const { headTags } = renderSSRHead(head)

    expect(headTags).toContain('<link rel="canonical" href="https://example.com/">')
    expect(headTags).toContain('<link rel="icon" href="/favicon.ico">')
    expect(headTags).toContain('<link rel="preconnect" href="https://fonts.googleapis.com">')
    expect(headTags).toContain('<link rel="preload" as="fetch" href="/_payload.json" crossorigin="anonymous">')

    expect(headTags).toContain('<link rel="stylesheet" href="/_nuxt/app.css" integrity="sha384-STYLE" crossorigin="" nonce="TESTNONCE==">')
    expect(headTags).toContain('<link rel="modulepreload" as="script" href="/_nuxt/chunk.js" integrity="sha384-CHUNK" crossorigin="" nonce="TESTNONCE==">')

    expect(headTags).toContain('<style nonce="TESTNONCE==">body{color:red}</style>')
    expect(headTags).toContain('<script type="importmap" nonce="TESTNONCE==">')
    expect(headTags).toContain('<script type="speculationrules" nonce="TESTNONCE==">')
    expect(headTags).toContain('<script type="module" src="/_nuxt/entry.js" integrity="sha384-ENTRY" crossorigin="" nonce="TESTNONCE=="></script>')
    expect(headTags).toContain('<script nonce="TESTNONCE==">window.__NUXT__={}</script>')

    expect(headTags).toContain('<script type="application/json" id="__NUXT_DATA__">{"ok":true}</script>')
    expect(headTags).toContain('<script type="application/ld+json">{"@type":"WebSite"}</script>')
  })

  it('collects hashes for executable inline scripts, styles, and external SRI scripts while skipping JSON payloads', async () => {
    const resolved = resolveCsp(true)
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })
    const head = createHead({ disableDefaults: true })
    const state: CspRenderState = {
      policies: [policy],
      useNonce: false,
      needsHashes: true,
      skipHeaders: [],
      inlineScripts: [],
      inlineStyles: [],
      externalScriptHashes: new Set(),
    }

    attachCspHeadPlugin(
      head as any,
      state,
      '/_nuxt/',
      { 'entry.js': 'sha384-ENTRY', 'chunk.js': 'sha384-CHUNK' },
      true,
    )

    head.push({
      link: [{ rel: 'modulepreload', as: 'script', href: '/_nuxt/chunk.js' }],
      style: [{ innerHTML: '.a{color:blue}' }],
      script: [
        { type: 'importmap', innerHTML: { imports: { '#entry': '/_nuxt/entry.js' } } },
        { type: 'speculationrules', innerHTML: { prefetch: [] } },
        { type: 'module', src: '/_nuxt/entry.js' },
        { type: 'application/json', id: '__NUXT_DATA__', innerHTML: '{"secret":"data"}' },
        { type: 'application/ld+json', innerHTML: '{"@context":"https://schema.org"}' },
        { innerHTML: 'console.log("</script>")' },
      ],
    })

    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const { headTags } = renderSSRHead(head)

    expect(headTags).not.toContain('nonce=')
    expect(state.inlineScripts).toEqual([
      '{"imports":{"#entry":"/_nuxt/entry.js"}}',
      'console.log("<\\/script>")',
      '{"prefetch":[]}',
    ])
    expect(state.inlineStyles).toEqual(['.a{color:blue}'])
    expect([...state.externalScriptHashes].sort()).toEqual(['\'sha384-CHUNK\'', '\'sha384-ENTRY\''])

    const inlineHashes = await Promise.all(state.inlineScripts.map(s => computeContentHash(s, policy.hashAlgorithm)))
    const styleHashes = await Promise.all(state.inlineStyles.map(s => computeContentHash(s, policy.hashAlgorithm)))
    const meta = renderHashTemplate(policy.metaTemplate!, [...inlineHashes, ...state.externalScriptHashes], styleHashes)
    expect(meta).toContain('\'sha384-ENTRY\'')
    expect(meta).toContain('\'sha384-CHUNK\'')
    expect(meta).not.toContain('frame-ancestors')
    expect(meta).not.toContain('nonce-')
  })
})

describe('applyCspHeader & finalizeCspBuffered', () => {
  it('enforces the policy of every reading of an ambiguous request path', async () => {
    vi.resetModules()
    const global = resolveCsp(true)
    if (!global) { throw new Error('expected resolved CSP') }
    vi.doMock('nuxt/internal/renderer-config', () => ({
      NUXT_CSP: true,
      NUXT_CSP_SRI: false,
      NUXT_CSP_INPUT: {
        global,
        rules: {
          0: { directives: { 'img-src': ['https://protected.test'] } },
          1: false,
          2: { reportOnly: true, directives: { 'img-src': ['https://report.test'] } },
          3: { directives: { 'img-src': ['https://other.test'] } },
        },
        context: { dev: false, https: false },
      },
    }))
    vi.doMock('nuxt/internal/sri-hashes', () => ({ default: {} }))
    const { applyCspHeader, finalizeCspBuffered, resolveRouteCspPolicies } = await import('../src/runtime/server/renderer/csp.ts')

    expect(resolveRouteCspPolicies({ '~cspRules': { 0: 1, 1: 5 } })).toEqual([])
    const [protectedPolicy, ...rest] = resolveRouteCspPolicies({ '~cspRules': { 0: 1, 1: 5 }, '~cspReadings': [{ 0: 1 }, { 1: 5 }] })
    expect(rest).toEqual([])
    expect(protectedPolicy!.nonceParts!.join('N')).toContain('img-src https://protected.test')

    const policies = resolveRouteCspPolicies({ '~cspReadings': [{ 0: 1 }, { 2: 5 }, { 3: 5 }] })
    const event = { res: { headers: new Headers() }, context: {} } as any
    applyCspHeader({ policies, nonce: 'N', useNonce: true, needsHashes: false, skipHeaders: [], inlineScripts: [], inlineStyles: [], externalScriptHashes: new Set() }, event)
    const enforced = event.res.headers.get('content-security-policy')!.split(', ')
    expect(enforced).toHaveLength(2)
    expect(enforced[0]).toContain('img-src https://protected.test')
    expect(enforced[1]).toContain('img-src https://other.test')
    expect(event.res.headers.get('content-security-policy-report-only')).toContain('img-src https://report.test')

    const sha256Policy = compileCspPolicy(resolveCsp({ nonce: false, hashAlgorithm: 'sha256' }) as ResolvedCSPOptions, { dev: false, https: false })
    const sha384Policy = compileCspPolicy(resolveCsp({ nonce: false, hashAlgorithm: 'sha384' }) as ResolvedCSPOptions, { dev: false, https: false })
    const hashedEvent = { res: { headers: new Headers() }, context: {} } as any
    await finalizeCspBuffered({
      policies: [protectedPolicy!, sha256Policy, sha384Policy],
      nonce: 'N',
      useNonce: true,
      needsHashes: true,
      skipHeaders: [],
      inlineScripts: ['window.__A__=1'],
      inlineStyles: ['body{color:red}'],
      externalScriptHashes: new Set(['\'sha384-EXT\'']),
    }, hashedEvent, '')
    const combined = hashedEvent.res.headers.get('content-security-policy')!.split(', ')
    expect(combined).toHaveLength(3)
    expect(combined[0]).toContain('\'nonce-N\'')
    for (const [header, algorithm] of [[combined[1]!, 'sha256'], [combined[2]!, 'sha384']] as const) {
      expect(header).toContain(`'${algorithm}-${createHash(algorithm).update('window.__A__=1').digest('base64')}' 'sha384-EXT'`)
      expect(header).toContain(`'${algorithm}-${createHash(algorithm).update('body{color:red}').digest('base64')}'`)
      expect(header).not.toContain('nonce-')
    }

    vi.doUnmock('nuxt/internal/renderer-config')
    vi.doUnmock('nuxt/internal/sri-hashes')
  })

  it('hashes inline scripts on a cached route when an explicit nonce target allows unsafe-inline', async () => {
    vi.resetModules()
    const global = resolveCsp({
      preset: 'none',
      nonce: { directives: ['script-src'] },
      directives: { 'default-src': ['\'self\''], 'script-src': ['\'unsafe-inline\''] },
    })
    vi.doMock('nuxt/internal/renderer-config', () => ({
      NUXT_CSP: true,
      NUXT_CSP_SRI: false,
      NUXT_CSP_INPUT: { global, context: { dev: false, https: false } },
    }))
    vi.doMock('nuxt/internal/sri-hashes', () => ({ default: {} }))
    const { computeContentHash, createCspRenderState, finalizeCspBuffered } = await import('../src/runtime/server/renderer/csp.ts')

    const render = async (script?: string) => {
      const event = { res: { headers: new Headers() }, context: {} } as any
      const ssrContext = { head: createHead({ disableDefaults: true }), runtimeConfig: { app: {} } } as any
      const state = createCspRenderState(event, ssrContext, { swr: true } as any, () => '/')!
      if (script) { ssrContext.head.push({ script: [{ innerHTML: script }] }) }
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      await finalizeCspBuffered(state, event, renderSSRHead(ssrContext.head).headTags)
      return event.res.headers.get('content-security-policy')
    }
    expect(await render()).toBe('default-src \'self\'; script-src')
    expect(await render('window.a=1')).toBe(`default-src 'self'; script-src ${await computeContentHash('window.a=1', 'sha256')}`)

    vi.doUnmock('nuxt/internal/renderer-config')
    vi.doUnmock('nuxt/internal/sri-hashes')
  })

  it('sets staticHeader and respects an existing CSP header on the response', async () => {
    const resolved = resolveCsp({
      preset: 'none',
      nonce: false,
      directives: { 'default-src': ['\'self\''] },
    })
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })
    const state: CspRenderState = {
      policies: [policy],
      useNonce: false,
      needsHashes: false,
      skipHeaders: [],
      inlineScripts: [],
      inlineStyles: [],
      externalScriptHashes: new Set(),
    }

    const { applyCspHeader } = await import('../src/runtime/server/renderer/csp.ts')

    const event1 = { res: { headers: new Headers() } } as any
    applyCspHeader(state, event1)
    expect(event1.res.headers.get('content-security-policy')).toBe('default-src \'self\'')

    const event2 = { res: { headers: new Headers({ 'content-security-policy': 'default-src \'none\'' }) } } as any
    applyCspHeader(state, event2)
    expect(event2.res.headers.get('content-security-policy')).toBe('default-src \'none\'')

    const event3 = { res: { headers: new Headers() } } as any
    applyCspHeader({ ...state, skipHeaders: ['content-security-policy'] }, event3)
    expect(event3.res.headers.get('content-security-policy')).toBeNull()
  })

  it('sets report-only header and hashes inline tags on cached/hash SSR routes', async () => {
    vi.resetModules()
    vi.doMock('nuxt/internal/renderer-config', () => ({
      NUXT_CSP: true,
      NUXT_CSP_SRI: true,
      NUXT_CSP_INPUT: undefined,
    }))
    vi.doMock('nuxt/internal/sri-hashes', () => ({ default: {} }))

    const { finalizeCspBuffered } = await import('../src/runtime/server/renderer/csp.ts')
    const resolved = resolveCsp({ reportOnly: true, nonce: false })
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })
    const state: CspRenderState = {
      policies: [policy],
      useNonce: false,
      needsHashes: true,
      skipHeaders: [],
      inlineScripts: ['window.__OK__=1'],
      inlineStyles: ['body{margin:0}'],
      externalScriptHashes: new Set(['\'sha384-EXT\'']),
    }

    const event = { res: { headers: new Headers() } } as any
    const headTags = await finalizeCspBuffered(state, event, '<meta charset="utf-8">')
    expect(headTags).toBe('<meta charset="utf-8">')
    expect(event.res.headers.get('content-security-policy')).toBeNull()
    const reportOnly = event.res.headers.get('content-security-policy-report-only') as string
    const scriptHash = `'sha256-${createHash('sha256').update('window.__OK__=1').digest('base64')}'`
    const styleHash = `'sha256-${createHash('sha256').update('body{margin:0}').digest('base64')}'`
    const scriptDirective = reportOnly.split('; ').find(d => d.startsWith('script-src '))!
    const styleDirective = reportOnly.split('; ').find(d => d.startsWith('style-src '))!
    expect(scriptDirective).toContain(scriptHash)
    expect(scriptDirective).toContain('\'sha384-EXT\'')
    expect(scriptDirective).not.toContain(styleHash)
    expect(styleDirective).toContain(styleHash)
    expect(styleDirective).not.toContain(scriptHash)
    expect(reportOnly).not.toContain('nonce-')

    vi.doUnmock('nuxt/internal/renderer-config')
    vi.doUnmock('nuxt/internal/sri-hashes')
  })

  it('expands runtime NUXT_APP_CDN_URL origin when it differs from build-time cdnURL', () => {
    const resolved = resolveCsp(true)
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false, cdnOrigin: 'https://build.cdn.test' })
    const baseHeader = policy.nonceParts!.join('N')

    expect(withRuntimeCdnOrigin(baseHeader, undefined, policy)).toBe(baseHeader)
    expect(withRuntimeCdnOrigin(baseHeader, 'https://build.cdn.test/assets', policy)).toBe(baseHeader)

    const expanded = withRuntimeCdnOrigin(baseHeader, 'https://runtime.cdn.test/static', policy)
    expect(expanded).not.toMatch(/script-src[^;]*https:\/\/runtime\.cdn\.test/)
    expect(expanded).toContain('style-src \'self\' https://build.cdn.test \'nonce-N\' https://runtime.cdn.test')

    const hashBase = renderHashTemplate(policy.hashHeaderTemplate!, ['\'sha256-AAA\''], [])
    const hashExpanded = withRuntimeCdnOrigin(hashBase, 'https://runtime.cdn.test/static', policy)
    expect(hashExpanded).toContain('script-src \'self\' https://build.cdn.test \'sha256-AAA\' https://runtime.cdn.test')
    expect(expanded).toContain('img-src \'self\' data: https://build.cdn.test https://runtime.cdn.test')
    expect(expanded).toContain('font-src \'self\' data: https://build.cdn.test https://runtime.cdn.test')
    expect(expanded).toContain('connect-src \'self\' https://build.cdn.test https://runtime.cdn.test')

    const tokensOf = (options: Parameters<typeof resolveCsp>[0], name: string) => {
      const elemPolicy = compileCspPolicy(resolveCsp(options) as ResolvedCSPOptions, {
        dev: false,
        https: false,
        moduleSources: { 'script-src-elem': ['https://module.test'], 'style-src-elem': ['https://module.test'] },
      })
      const header = elemPolicy.nonceParts?.join('N') ?? renderHashTemplate(elemPolicy.hashHeaderTemplate!, [], [])
      return withRuntimeCdnOrigin(header, 'https://runtime.cdn.test', elemPolicy).split('; ').find(directive => directive.startsWith(`${name} `))
    }
    expect(tokensOf({ nonce: false }, 'script-src-elem')).toBe('script-src-elem \'self\' https://module.test https://runtime.cdn.test')
    expect(tokensOf({ nonce: false }, 'style-src-elem')).toBe('style-src-elem \'self\' https://module.test https://runtime.cdn.test')
    expect(tokensOf(true, 'script-src-elem')).toBe('script-src-elem \'strict-dynamic\' https://module.test \'nonce-N\'')
    expect(tokensOf(true, 'style-src-elem')).toBe('style-src-elem \'self\' https://module.test \'nonce-N\' https://runtime.cdn.test')
    expect(tokensOf({ nonce: false, directives: { 'script-src-elem': ['\'self\''] } }, 'script-src-elem')).toBe('script-src-elem \'self\' https://module.test')

    const prefixCollision = withRuntimeCdnOrigin(
      'img-src \'self\' https://cdn.example.com.evil.test',
      'https://cdn.example.com/assets',
      { runtimeCdnDirectives: ['img-src'] },
    )
    expect(prefixCollision.split(/\s+/)).toContain('https://cdn.example.com')
  })

  it('emits Reporting-Endpoints header alongside CSP without overwriting an existing one', async () => {
    const resolved = resolveCsp({
      preset: 'none',
      nonce: false,
      directives: { 'default-src': ['\'self\''] },
      reporting: { 'csp-endpoint': 'https://reports.example.com/csp' },
    })
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })
    const state: CspRenderState = {
      policies: [policy],
      useNonce: false,
      needsHashes: false,
      skipHeaders: [],
      inlineScripts: [],
      inlineStyles: [],
      externalScriptHashes: new Set(),
    }

    const { applyCspHeader } = await import('../src/runtime/server/renderer/csp.ts')

    const event1 = { res: { headers: new Headers() } } as any
    applyCspHeader(state, event1)
    expect(event1.res.headers.get('content-security-policy')).toContain('report-to csp-endpoint')
    expect(event1.res.headers.get('reporting-endpoints')).toBe('csp-endpoint="https://reports.example.com/csp"')

    const event2 = { res: { headers: new Headers({ 'reporting-endpoints': 'custom="https://other.test"' }) } } as any
    applyCspHeader(state, event2)
    expect(event2.res.headers.get('reporting-endpoints')).toBe('custom="https://other.test"')
  })

  it('lists the dev badge bootstrap script in a hash-based policy', async () => {
    const { renderDevBadge } = await import('../src/runtime/server/dev-error/report.ts')
    const { collectCspInlineContent } = await import('../src/runtime/server/renderer/csp.ts')
    const badge = await renderDevBadge({ channel: '/__nuxt_dev_error' })
    const state = (needsHashes: boolean): CspRenderState => ({ policies: [], useNonce: false, needsHashes, skipHeaders: [], inlineScripts: [], inlineStyles: [], externalScriptHashes: new Set() })

    const hashed = state(true)
    collectCspInlineContent(hashed, `${badge}<style>.badge{color:red}</style>`)
    expect(hashed.inlineScripts).toHaveLength(1)
    expect(hashed.inlineScripts[0]).toContain('window.__NUXT_DEV_ERROR__=')
    expect(hashed.inlineStyles).toEqual(['.badge{color:red}'])

    const nonced = state(false)
    collectCspInlineContent(nonced, badge)
    expect(nonced.inlineScripts).toEqual([])
  })

  it('hashes the style of the fallback static error page on a cached route', async () => {
    vi.resetModules()
    vi.doMock('nuxt/internal/renderer-config', () => ({
      NUXT_CSP: true,
      NUXT_CSP_SRI: false,
      NUXT_CSP_INPUT: { global: resolveCsp(true), context: { dev: false, https: false } },
    }))
    vi.doMock('nuxt/internal/sri-hashes', () => ({ default: {} }))
    const { applyCspToStaticError, computeContentHash } = await import('../src/runtime/server/renderer/csp.ts')

    const page = '<html><head><style>body{margin:0}</style></head></html>'
    for (const rule of [{ swr: true }, { isr: true }, { cache: { maxAge: 60 } }]) {
      const headers = new Headers()
      expect(await applyCspToStaticError(page, headers, undefined, rule as any)).toBe(page)
      expect(headers.get('content-security-policy')).toContain(`style-src 'self' ${await computeContentHash('body{margin:0}', 'sha256')}`)
      expect(headers.get('content-security-policy')).not.toContain('nonce-')
    }

    vi.doUnmock('nuxt/internal/renderer-config')
    vi.doUnmock('nuxt/internal/sri-hashes')
  })

  it('applies nonce and CSP header to fallback static error page HTML', async () => {
    vi.resetModules()
    const resolved = resolveCsp(true)
    if (!resolved) { throw new Error('expected resolved CSP') }

    vi.doMock('nuxt/internal/renderer-config', () => ({
      NUXT_CSP: true,
      NUXT_CSP_SRI: false,
      NUXT_CSP_INPUT: { global: resolved, context: { dev: false, https: false } },
    }))
    vi.doMock('nuxt/internal/sri-hashes', () => ({ default: {} }))

    const { applyCspToStaticError } = await import('../src/runtime/server/renderer/csp.ts')
    const headers = new Headers()
    const html = await applyCspToStaticError('<html><head><style>body{margin:0}</style></head><body>500</body></html>', headers)

    const csp = headers.get('content-security-policy')
    expect(csp).toBeTruthy()
    const nonce = csp!.match(/'nonce-([^']+)'/)?.[1]
    expect(nonce).toBeTruthy()
    expect(html).toContain(`<style nonce="${nonce}">body{margin:0}</style>`)

    // Replacing a Nuxt-owned header from a failed render updates the nonce to match the fallback
    const ownedHeaders = new Headers({ 'content-security-policy': 'script-src \'nonce-OLD\'' })
    const ownedEvent = { url: new URL('http://localhost/'), context: { nuxt: { '~cspHeaderWritten': { 'content-security-policy': 'script-src \'nonce-OLD\'' } } } } as any
    const replacedHtml = await applyCspToStaticError('<html><head><style>body{margin:0}</style></head></html>', ownedHeaders, ownedEvent)
    const replacedNonce = ownedHeaders.get('content-security-policy')!.match(/'nonce-([^']+)'/)?.[1]
    expect(replacedNonce).toBeTruthy()
    expect(replacedNonce).not.toBe('OLD')
    expect(replacedHtml).toContain(`<style nonce="${replacedNonce}">`)

    // Preserving an app-owned CSP header (even after Nuxt previously wrote one) leaves it untouched
    const appHeaders = new Headers({ 'content-security-policy': 'default-src \'none\'' })
    const appEvent = { url: new URL('http://localhost/'), context: { nuxt: { '~cspHeaderWritten': { 'content-security-policy': 'script-src \'nonce-OLD\'' } } } } as any
    await applyCspToStaticError('<html><head><style>body{margin:0}</style></head></html>', appHeaders, appEvent)
    expect(appHeaders.get('content-security-policy')).toBe('default-src \'none\'')

    // the fallback for a request that already has a nonce keeps it, so a policy a hook kept still authorises the page
    const amendedPolicy = 'script-src \'nonce-KEEP\'; style-src \'nonce-KEEP\''
    const amendedHeaders = new Headers({ 'content-security-policy': amendedPolicy })
    const amendedEvent = { url: new URL('http://localhost/'), context: { nuxt: { '~cspNonce': 'KEEP', '~cspHeaderWritten': { 'content-security-policy': 'script-src \'nonce-KEEP\'' } } } } as any
    const amendedHtml = await applyCspToStaticError('<html><head><style>body{margin:0}</style></head></html>', amendedHeaders, amendedEvent)
    expect(amendedHeaders.get('content-security-policy')).toBe(amendedPolicy)
    expect(amendedHtml).toContain('<style nonce="KEEP">')

    const { createCspRenderState } = await import('../src/runtime/server/renderer/csp.ts')
    const ssrContext = { head: createHead({ disableDefaults: true }), runtimeConfig: { app: {} } } as any
    expect(createCspRenderState({ context: { nuxt: { '~cspNonce': 'KEEP' } } } as any, ssrContext, {}, () => '/')!.nonce).toBe('KEEP')
    expect(ssrContext['~cspNonce']).toBe('KEEP')

    vi.doUnmock('nuxt/internal/renderer-config')
    vi.doUnmock('nuxt/internal/sri-hashes')
  })

  it('stamps SRI integrity and nonce on late streamed scripts in ssr:streamChunk', async () => {
    const { createStreamableHead, renderSSRHeadSuspenseChunk } = await import('unhead/stream/server')
    const resolved = resolveCsp(true)
    if (!resolved) { throw new Error('expected resolved CSP') }
    const policy = compileCspPolicy(resolved, { dev: false, https: false })
    const { head } = createStreamableHead({ disableDefaults: true })
    const state: CspRenderState = {
      policies: [policy],
      nonce: 'STREAMNONCE==',
      useNonce: true,
      needsHashes: false,
      skipHeaders: [],
      inlineScripts: [],
      inlineStyles: [],
      externalScriptHashes: new Set(),
    }
    attachCspHeadPlugin(head as any, state, '/_nuxt/', { 'late.js': 'sha384-LATE' }, true)
    head.push({
      script: [{ src: '/_nuxt/late.js' }],
    })
    const chunk = renderSSRHeadSuspenseChunk(head)
    expect(chunk).toContain('sha384-LATE')
    expect(chunk).toContain('STREAMNONCE==')
  })

  it('formats actionable dev violation diagnostics for external, inline, eval, and scheme blocks', () => {
    expect(formatCspViolation({
      effectiveDirective: 'img-src',
      blockedURI: 'https://cdn.example.com/photo.png',
      sourceFile: 'https://localhost:3000/',
      lineNumber: 12,
    })).toContain('Add `\'https://cdn.example.com\'` to `csp.directives[\'img-src\']`')

    expect(formatCspViolation({
      effectiveDirective: 'script-src-elem',
      blockedURI: 'inline',
    })).toContain('useHead({ script: [...] })')

    expect(formatCspViolation({
      effectiveDirective: 'style-src-elem',
      blockedURI: 'inline',
    })).toContain('useHead({ style: [...] })')

    expect(formatCspViolation({
      effectiveDirective: 'script-src',
      blockedURI: 'eval',
      disposition: 'report',
    })).toContain('[report-only]')

    expect(formatCspViolation({
      effectiveDirective: 'img-src',
      blockedURI: 'blob',
    })).toContain('Add `\'blob:\'` to `csp.directives[\'img-src\']`')

    expect(formatCspViolation({
      effectiveDirective: 'script-src',
      blockedURI: 'wasm-eval',
    })).toContain('\'wasm-unsafe-eval\'')
  })

  it('only adds script hashes from links and integrity values a browser would use', () => {
    const policy = compileCspPolicy(resolveCsp({ nonce: false }) as ResolvedCSPOptions, { dev: false, https: false })
    const collect = (integrity: string, push: (head: any, input: any) => unknown, rel = 'modulepreload') => {
      const head = createHead({ disableDefaults: true })
      const state: CspRenderState = {
        policies: [policy],
        useNonce: false,
        needsHashes: true,
        skipHeaders: [],
        inlineScripts: [],
        inlineStyles: [],
        externalScriptHashes: new Set(),
      }
      attachCspHeadPlugin(head as any, state, '/_nuxt/', {}, true)
      push(head, { link: [{ rel, href: '/a.js', integrity }] })
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      renderSSRHead(head)
      return [...state.externalScriptHashes]
    }

    expect(collect('sha384-abc+/=?opt \n sha512-def', useHead)).toEqual(['\'sha384-abc+/=\'', '\'sha512-def\''])
    expect(collect('sha384-\u{1F600} sha384-a\';script-src-attr sha384-a,b md5-abc unsafe-inline', useHead)).toEqual([])
    expect(collect('sha384-abc', useHeadSafe, 'x\u00A0modulepreload')).toEqual([])
    expect(getNonceableLinkKind({ rel: 'x\u00A0modulepreload' })).toBeUndefined()
    expect(getNonceableLinkKind({ rel: 'x\tmodulepreload' })).toBe('script')
  })

  it('exposes getCspNonce and getPrerenderCspHeaders from nuxt/server', () => {
    expect(getCspNonce({ context: {} })).toBeUndefined()
    expect(getCspNonce({ context: { nuxt: { '~cspNonce': 'ABC123==' } } as any })).toBe('ABC123==')

    expect(getPrerenderCspHeaders({ context: {} })).toBeUndefined()
    expect(getPrerenderCspHeaders({
      context: {
        nuxt: {
          '~cspPrerender': {
            headerName: 'content-security-policy',
            headerValue: 'default-src \'self\'; frame-ancestors \'none\'',
            reportingEndpoints: 'default="/api/csp"',
          },
        },
      } as any,
    })).toEqual({
      headerName: 'content-security-policy',
      headerValue: 'default-src \'self\'; frame-ancestors \'none\'',
      reportingEndpoints: 'default="/api/csp"',
    })
  })
})
