import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import { resolveCsp } from '../../nuxt/src/config/resolve/csp.ts'
import { buildDiagnostics } from '../src/diagnostics/build.ts'
import { compileCsp, insertStaticCsp } from '../src/internal/csp.ts'

const sha256 = (content: string) => `'sha256-${createHash('sha256').update(content).digest('base64')}'`

function createNuxt (csp: unknown, options: Record<string, unknown> = {}): Nuxt {
  return { options: { app: {}, builder: '@nuxt/vite-builder', dev: false, devServer: {}, ...options, csp: resolveCsp(csp) } } as unknown as Nuxt
}

function parse (policy: string | undefined): Record<string, string> {
  return Object.fromEntries((policy ?? '').split('; ').map((directive) => {
    const [name, ...sources] = directive.split(' ')
    return [name, sources.join(' ')]
  }))
}

describe('compileCsp', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('returns nothing when CSP is disabled', () => {
    expect(compileCsp(createNuxt(false))).toBeUndefined()
  })

  it('compiles the default policies', () => {
    expect(compileCsp(createNuxt(true))).toMatchInlineSnapshot(`
      {
        "hash": "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'self' 'nuxt-script'; style-src 'self' 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=' 'nuxt-style'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:",
        "headerName": "content-security-policy",
        "meta": "default-src 'self'; base-uri 'none'; object-src 'none'; script-src 'self' 'nuxt-script'; style-src 'self' 'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=' 'nuxt-style'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:",
        "nonce": "default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; script-src 'strict-dynamic' 'nuxt-script'; style-src 'self' 'nuxt-style'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:",
      }
    `)
  })

  it('has no nonce policy with `nonce: false`, and no `<meta>` policy with `reportOnly`', () => {
    const policy = compileCsp(createNuxt({ nonce: false, reportOnly: true }))!
    expect(policy).toMatchObject({ headerName: 'content-security-policy-report-only', nonce: undefined, meta: undefined })
    expect(parse(policy.hash)['script-src']).toContain('\'nuxt-script\'')
  })

  it('leaves out what a `<meta>` tag does not support', () => {
    const { hash, meta } = compileCsp(createNuxt({ directives: { 'sandbox': true, 'report-uri': ['/csp'] } }))!
    expect(Object.keys(parse(hash))).toEqual(expect.arrayContaining(['frame-ancestors', 'sandbox', 'report-uri']))
    expect(Object.keys(parse(meta))).not.toEqual(expect.arrayContaining([expect.stringMatching(/^(?:frame-ancestors|sandbox|report-uri)$/)]))
  })

  it('escapes the `<meta>` policy for an attribute', () => {
    const { hash, meta } = compileCsp(createNuxt({ directives: { 'img-src': ['https://a.test/?a&b="'] } }))!
    expect(parse(hash)['img-src']).toBe('https://a.test/?a&b="')
    expect(meta).toContain('img-src https://a.test/?a&amp;b=&quot;')
  })

  it('replaces and removes directives', () => {
    const policy = parse(compileCsp(createNuxt({ directives: { 'img-src': ['https://images.example.com'], 'object-src': false, 'upgrade-insecure-requests': true } }))!.nonce)
    expect(policy).toMatchObject({ 'img-src': 'https://images.example.com', 'upgrade-insecure-requests': '' })
    expect(policy).not.toHaveProperty('object-src')
  })

  it('uses the sources a module adds to the resolved options', () => {
    const nuxt = createNuxt(true)
    const sources = nuxt.options.csp && nuxt.options.csp.directives['img-src']
    if (Array.isArray(sources)) { sources.push('https://images.example.com') }
    expect(parse(compileCsp(nuxt)!.hash)['img-src']).toBe('\'self\' data: https://images.example.com')
  })

  it('drops sources that would change the rest of the policy, and reports each once', () => {
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1043').mockImplementation(() => undefined as never)
    const nuxt = createNuxt({ directives: { 'img-src': ['\'self\'', 'https://a.test; script-src *', 'https://a.test,', 'a b', 'é'] } })
    expect(parse(compileCsp(nuxt)!.nonce)['img-src']).toBe('\'self\'')
    compileCsp(nuxt)
    expect(report).toHaveBeenCalledTimes(4)
  })

  it('ignores `\'none\'` beside other sources', () => {
    expect(parse(compileCsp(createNuxt({ directives: { 'frame-ancestors': ['\'none\'', 'https://partner.example'] } }))!.nonce)['frame-ancestors']).toBe('https://partner.example')
  })

  it('does not add a nonce or hashes that would turn off `\'unsafe-inline\'`, or that `\'none\'` rules out', () => {
    const policy = compileCsp(createNuxt({ directives: { 'script-src': ['\'none\''], 'style-src': ['\'self\'', '\'unsafe-inline\''] } }))!
    for (const value of [policy.nonce, policy.hash]) {
      expect(parse(value)).toMatchObject({ 'script-src': '\'none\'', 'style-src': '\'self\' \'unsafe-inline\'' })
    }
  })

  it.each([[[]], [true], [['\'none\'', '\'NONE\'']]])('does not allow anything in a directive set to %j', (value) => {
    const { nonce, hash } = compileCsp(createNuxt({ directives: { 'script-src': value, 'img-src': value } }, { app: { cdnURL: 'https://cdn.example.com' } }))!
    for (const policy of [nonce, hash]) {
      expect(parse(policy)).toMatchObject({ 'script-src': '\'none\'', 'img-src': '\'none\'' })
    }
  })

  it('matches keywords in any case, but not nonces or hashes', () => {
    const { nonce } = compileCsp(createNuxt({ directives: { 'script-src': ['\'NONE\''], 'style-src': ['\'self\'', '\'Unsafe-Inline\''], 'img-src': ['\'sha256-AbC=\''], 'font-src': ['\'nonce-AbCdEf\''] } }))!
    expect(parse(nonce)).toMatchObject({ 'script-src': '\'none\'', 'style-src': '\'self\' \'unsafe-inline\'', 'img-src': '\'sha256-AbC=\'', 'font-src': '\'nonce-AbCdEf\'' })
  })

  it('adds the nonce or hashes to the `-elem` directives when they are set', () => {
    const { nonce } = compileCsp(createNuxt({ directives: { 'script-src-elem': ['\'self\''], 'style-src-elem': ['\'self\''] } }))!
    expect(parse(nonce)).toMatchObject({
      'script-src': '\'strict-dynamic\'',
      'script-src-elem': '\'self\' \'nuxt-script\'',
      'style-src': '\'self\'',
      'style-src-elem': '\'self\' \'nuxt-style\'',
    })
  })

  it('keeps the hosts of a custom `script-src` in place of `\'strict-dynamic\'` where there is no nonce', () => {
    const { nonce, hash } = compileCsp(createNuxt({ directives: { 'script-src': ['\'strict-dynamic\'', 'https://scripts.example.com'] } }))!
    expect(parse(nonce)['script-src']).toBe('\'strict-dynamic\' https://scripts.example.com \'nuxt-script\'')
    expect(parse(hash)['script-src']).toBe('\'self\' https://scripts.example.com \'nuxt-script\'')
  })

  it('drops the fallbacks that `\'strict-dynamic\'` turns off where there is no nonce', () => {
    const { nonce, hash, meta } = compileCsp(createNuxt({ directives: { 'script-src': ['\'strict-dynamic\'', '\'unsafe-inline\'', 'https:', 'http://*', '*', '*:8080', '*/js/', 'https://*.example.com'] } }))!
    expect(parse(nonce)['script-src']).toContain('\'unsafe-inline\' https: http://* * *:8080 */js/')
    for (const policy of [hash, meta]) {
      expect(parse(policy)['script-src']).toBe('\'self\' https://*.example.com \'nuxt-script\'')
    }
  })

  it('allows the origin of `app.cdnURL`', () => {
    const { nonce, hash } = compileCsp(createNuxt({ directives: { 'font-src': ['\'none\''] } }, { app: { cdnURL: 'https://cdn.example.com/assets/' } }))!
    expect(parse(nonce)).toMatchObject({
      'script-src': '\'strict-dynamic\' \'nuxt-script\'',
      'img-src': '\'self\' data: https://cdn.example.com',
      'connect-src': '\'self\' https://cdn.example.com',
      'font-src': '\'none\'',
    })
    expect(parse(hash)['script-src']).toContain('\'self\' https://cdn.example.com')
    expect(parse(compileCsp(createNuxt(true, { app: { cdnURL: 'HTTPS://CDN.example.com' } }))!.hash)['img-src']).toBe('\'self\' data: https://cdn.example.com')
    expect(compileCsp(createNuxt(true, { app: { cdnURL: './' } }))).toEqual(compileCsp(createNuxt(true)))
  })

  it('does not add back a directive that was removed', () => {
    const directives = { 'connect-src': false, 'script-src': false, 'style-src': false }
    const { nonce, hash } = compileCsp(createNuxt({ directives }, { app: { cdnURL: 'https://cdn.example.com' }, dev: true, builder: '@nuxt/webpack-builder' }))!
    for (const name in directives) {
      expect(parse(nonce)).not.toHaveProperty(name)
      expect(parse(hash)).not.toHaveProperty(name)
    }
  })

  it.each<[Record<string, string[] | false>, string | undefined, string | undefined]>([
    [{ 'script-src': ['\'self\''] }, '\'self\' \'nuxt-script\'', '\'self\' https://cdn.example.com \'nuxt-script\''],
    [{ 'script-src-elem': ['\'self\''], 'script-src': ['\'none\''] }, '\'none\'', '\'none\''],
    [{ 'script-src': ['\'self\'', '\'unsafe-inline\''] }, '\'self\' \'unsafe-inline\' https://cdn.example.com', '\'self\' \'unsafe-inline\' https://cdn.example.com'],
    [{ 'script-src': ['\'none\''] }, '\'none\'', '\'none\''],
    [{ 'script-src': false }, undefined, undefined],
  ])('allows scripts from `app.cdnURL` where no nonce does with %j', (directives, nonce, hash) => {
    const policy = compileCsp(createNuxt({ directives }, { app: { cdnURL: 'https://cdn.example.com/' } }))!
    expect(parse(policy.nonce)['script-src']).toBe(nonce)
    expect(parse(policy.hash)['script-src']).toBe(hash)
    if (directives['script-src-elem']) {
      expect(parse(policy.hash)['script-src-elem']).toContain('https://cdn.example.com')
    }
  })

  it('allows what each builder needs in development', () => {
    const vite = compileCsp(createNuxt({ directives: { 'upgrade-insecure-requests': true } }, { dev: true }))!
    expect(parse(vite.nonce)).toMatchObject({ 'connect-src': '\'self\' ws: wss:', 'style-src': '\'self\' \'nuxt-style\'', 'script-src': '\'strict-dynamic\' \'nuxt-script\'' })
    expect(parse(vite.hash)['style-src']).toBe('\'self\' \'unsafe-inline\'')
    expect(parse(vite.nonce)).not.toHaveProperty('upgrade-insecure-requests')

    const webpack = compileCsp(createNuxt(true, { dev: true, builder: '@nuxt/webpack-builder' }))!
    expect(parse(webpack.nonce)).toMatchObject({ 'script-src': '\'strict-dynamic\' \'unsafe-eval\' \'nuxt-script\'', 'style-src': '\'self\' \'nuxt-style\'' })
  })

  it.each([
    [{ 'script-src-elem': ['\'self\''] }, '\'strict-dynamic\' \'unsafe-eval\''],
    [{ 'script-src-elem': ['\'self\''], 'script-src': ['\'none\''] }, '\'none\''],
    [{ 'script-src': [] }, '\'none\''],
    [{ 'script-src': false }, undefined],
  ])('allows `eval()` for webpack in development with %j', (directives, scriptSrc) => {
    const policy = parse(compileCsp(createNuxt({ directives }, { dev: true, builder: '@nuxt/webpack-builder' }))!.nonce)
    expect(policy['script-src']).toBe(scriptSrc)
    expect(policy['script-src-elem'] ?? '').not.toContain('unsafe-eval')
  })

  it('allows the inline scripts and styles of the SPA loading template', () => {
    const { nonce, hash } = compileCsp(createNuxt(true), '<style>.a{}</style><script src="/a.js"></script><script>\r\nstart()</script>')!
    for (const policy of [parse(nonce), parse(hash)]) {
      expect(policy['script-src']).toContain(sha256('\nstart()'))
      expect(policy['style-src']).toContain(sha256('.a{}'))
    }
  })
})

describe('insertStaticCsp', () => {
  it('adds a policy with the hashes of the document after its charset', () => {
    const html = insertStaticCsp('<html><head><title>a</title><meta charset="utf-8"><style>.a{}</style></head><body><script>start()</script></body></html>', createNuxt(true))
    const [, before, policy] = /^(.*)<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)!
    expect(before).toMatch(/<meta charset="utf-8">$/)
    expect(parse(policy)['script-src']).toBe(`'self' ${sha256('start()')}`)
    expect(parse(policy)['style-src']).toContain(sha256('.a{}'))
  })

  it('hashes each element, whatever is around it', () => {
    const html = insertStaticCsp('<head><style></style><style title="a>b">.a{}</style><!-- <style>.commented{}</style> --><script data-a="> src=a">start()</script><script data-a="a" src="/a.js">ignored()</script></head>', createNuxt(true))
    const policy = parse(/content="([^"]*)"/.exec(html)![1])
    expect(policy['style-src']!.split(' ').slice(2)).toEqual([sha256('.a{}')])
    expect(policy['script-src']).toBe(`'self' ${sha256('start()')}`)
  })

  it.each([
    ['type="application/json"', false],
    ['data-a="b" type=text/plain', false],
    ['type="text/template"', false],
    ['type="modules"', false],
    ['type="module"', true],
    ['type=importmap async', true],
    ['type="speculationrules"', true],
    ['type="Text/JavaScript"', true],
    ['type=""', true],
    ['data-a=" type=text/plain"', true],
    ['src', false],
    ['src=""', false],
    ['a=x\'=\' b=\' src=x type=text/plain\'', true],
    ['a="b"src="/a.js"', false],
  ])('allows a script with %s: %s', (attrs, isAllowed) => {
    const html = `<head></head><script ${attrs}>start()</script>`
    expect(insertStaticCsp(html, createNuxt(true)).includes(sha256('start()'))).toBe(isAllowed)
    expect(compileCsp(createNuxt(true), html)!.nonce!.includes(sha256('start()'))).toBe(isAllowed)
  })

  it('allows an apostrophe in an unquoted attribute value', () => {
    const html = insertStaticCsp('<head><meta name=it\'s content=\'a charset=b\'><script data-a=it\'s data-b=\'a src=b\'>start()</script></head>', createNuxt(true))
    expect(html).toMatch(/^<head><meta http-equiv="Content-Security-Policy"/)
    expect(html).toContain(sha256('start()'))
  })

  it.each([
    '<div data-example="<script>"></div>',
    '<div data-example=\'<style>\'></div>',
    '<br/><p title=it\'s>it\'s</p>',
    '<p a=x\'=\'><b c=\'>\'></b></p>',
    '<p a = "<script>" b></p><!--><p>--&gt;</p><p a=></p>',
    '<img alt="a > b" data-example="<!--">',
    '<title>a</title/><textarea></textarea\n>',
  ])('hashes the elements after %s', (before) => {
    const html = insertStaticCsp(`<head></head>${before}<script>start()</script/><style>.a{}</style data-a="b">`, createNuxt(true))
    const policy = parse(/content="([^"]*)"/.exec(html)![1])
    expect(policy['script-src']).toBe(`'self' ${sha256('start()')}`)
    expect(policy['style-src']!.split(' ').slice(2)).toEqual([sha256('.a{}')])
  })

  it.each([
    ['<!-- <head><meta charset="utf-8"> --><html>', '<head>', '<title>a</title></head></html>'],
    ['<!-- <meta charset="utf-8"> --><head><title><meta charset="utf-8"></title>', '<META CharSet=utf-8>', '</head>'],
  ])('ignores tags in comments and text when it places the policy after %s', (before, target, after) => {
    const html = insertStaticCsp(before + target + after, createNuxt(true))
    expect(html.startsWith(`${before}${target}<meta http-equiv="Content-Security-Policy"`)).toBe(true)
  })

  it.each([
    '<meta name="description" content="charset">',
    '<meta name="description" content="a charset=utf-8 b">',
    '<meta name="charset" content=" http-equiv=content-type">',
    '<meta a=x\'=\' b=\' charset=x\'>',
    '<title>a <meta charset="utf-8">',
  ])('adds it before any script when only %s mentions a charset', (meta) => {
    expect(insertStaticCsp(`<head><script src="https://a.test/a.js"></script>${meta}</head>`, createNuxt(true))).toMatch(/^<head><meta http-equiv="Content-Security-Policy"/)
  })

  it.each(['<meta charset=utf-8>', '<meta name="a" charset="utf-8">', '<meta http-equiv="Content-Type" content="text/html; charset=utf-8">'])('adds it after %s', (meta) => {
    expect(insertStaticCsp(`<head>${meta}</head>`, createNuxt(true)).startsWith(`<head>${meta}<meta http-equiv="Content-Security-Policy"`)).toBe(true)
  })

  it('adds it at the start of a `<head>` without a charset', () => {
    expect(insertStaticCsp('<head><title>a</title></head>', createNuxt(true))).toMatch(/^<head><meta http-equiv/)
  })

  it.each([false, { reportOnly: true }])('leaves the document as it is with `csp: %o`', (csp) => {
    expect(insertStaticCsp('<head></head>', createNuxt(csp))).toBe('<head></head>')
  })
})
