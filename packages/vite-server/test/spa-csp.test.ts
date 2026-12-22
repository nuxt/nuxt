import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import { resolveCsp } from '../../nuxt/src/config/resolve/csp.ts'
import { SpaCspPlugin, applyDevSpaCsp, applyStaticSpaCsp } from '../src/spa-csp.ts'

function mockNuxt (options: Record<string, any> = {}): Nuxt {
  return {
    callHook: async () => {},
    options: {
      dev: false,
      ssr: false,
      app: { baseURL: '/', cdnURL: '' },
      devServer: { https: false },
      routeRules: {},
      nitro: { routeRules: {} },
      csp: resolveCsp(true),
      ...options,
    },
  } as unknown as Nuxt
}

describe('vite-server static SPA CSP', () => {
  it('attaches SRI hashes and emits meta CSP after meta charset in production SPA HTML', () => {
    const inlineJs = 'window.__NUXT__={serverRendered:false}'
    const inlineCss = '.loader{color:red}'
    const html = [
      '<!DOCTYPE html><html><head>',
      '<meta charset="utf-8">',
      '<link rel="stylesheet" href="/_nuxt/app.css">',
      '<link rel="modulepreload" href="/_nuxt/chunk.js">',
      '<link rel="canonical" href="https://example.com/">',
      `<style>${inlineCss}</style>`,
      `</head><body><div id="__nuxt"></div><script>${inlineJs}</script>`,
      '<script type="module" src="/_nuxt/entry.js"></script>',
      '</body></html>',
    ].join('')

    const sriHashes = {
      'entry.js': 'sha384-ENTRY',
      'chunk.js': 'sha384-CHUNK',
      'app.css': 'sha384-CSS',
    }

    const out = applyStaticSpaCsp(html, mockNuxt(), sriHashes)

    const charsetIdx = out.indexOf('<meta charset="utf-8">')
    const metaMatch = out.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)
    expect(metaMatch).toBeTruthy()
    expect(out.indexOf(metaMatch![0])).toBeGreaterThan(charsetIdx)

    const policy = metaMatch![1]!
    const expectedJs = `'sha256-${createHash('sha256').update(inlineJs).digest('base64')}'`
    const expectedCss = `'sha256-${createHash('sha256').update(inlineCss).digest('base64')}'`
    expect(policy).toContain(expectedJs)
    expect(policy).toContain(expectedCss)
    expect(policy).toContain('\'sha384-ENTRY\'')
    expect(policy).toContain('\'sha384-CHUNK\'')
    expect(policy).not.toContain('frame-ancestors')

    expect(out).toContain('<link rel="stylesheet" href="/_nuxt/app.css" integrity="sha384-CSS" crossorigin>')
    expect(out).toContain('<link rel="modulepreload" href="/_nuxt/chunk.js" integrity="sha384-CHUNK" crossorigin>')
    expect(out).toContain('<link rel="canonical" href="https://example.com/">')
    expect(out).toContain('<script type="module" src="/_nuxt/entry.js" integrity="sha384-ENTRY" crossorigin></script>')

    const relativeOut = applyStaticSpaCsp(
      '<html><head><meta charset="utf-8"></head><body><script type="module" src="./_nuxt/entry.js"></script></body></html>',
      mockNuxt(),
      sriHashes,
    )
    expect(relativeOut).toContain('src="./_nuxt/entry.js" integrity="sha384-ENTRY" crossorigin')
    expect(relativeOut).toContain('\'sha384-ENTRY\'')

    const cdnHtml = html.replaceAll('="/_nuxt/', '="https://cdn.example.com/_nuxt/')
    const cdnOut = applyStaticSpaCsp(cdnHtml, mockNuxt({ app: { baseURL: '/', cdnURL: 'https://cdn.example.com/' } }), sriHashes)
    expect(cdnOut).toContain('<script type="module" src="https://cdn.example.com/_nuxt/entry.js" integrity="sha384-ENTRY" crossorigin></script>')
    expect(cdnOut).toContain('<link rel="stylesheet" href="https://cdn.example.com/_nuxt/app.css" integrity="sha384-CSS" crossorigin>')
    expect(cdnOut.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1]).toContain('\'sha384-ENTRY\'')

    const edgeHtml = '<html><head><meta charset="utf-8"><link rel="modulepreload" href="/_nuxt/pre.js" integrity=sha384-EXISTING></head><body><script data-src="/_nuxt/entry.js" src="/_nuxt/chunk.js"></script><script src="/_nuxt/manual.js" integrity=sha384-MANUAL></script><script>window.tpl="</scripture><style>.fake{}</style>"</script></body></html>'
    const edgeOut = applyStaticSpaCsp(edgeHtml, mockNuxt(), sriHashes)
    expect(edgeOut).toContain('<script data-src="/_nuxt/entry.js" src="/_nuxt/chunk.js" integrity="sha384-CHUNK" crossorigin>')
    expect(edgeOut).toContain('<script src="/_nuxt/manual.js" integrity=sha384-MANUAL></script>')
    expect(edgeOut).toContain('window.tpl="</scripture><style>.fake{}</style>"')
    const edgePolicy = edgeOut.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1]
    expect(edgePolicy).toContain('\'sha384-MANUAL\'')
    expect(edgePolicy).toContain('\'sha384-EXISTING\'')

    const nestedHtml = '<html><head><meta charset="utf-8"><link rel="stylesheet" href="../_nuxt/app.css"></head><body><script type="module" src="../_nuxt/entry.js"></script></body></html>'
    const nestedOut = applyStaticSpaCsp(nestedHtml, mockNuxt(), sriHashes, 'pages')
    expect(nestedOut).toContain('<script type="module" src="../_nuxt/entry.js" integrity="sha384-ENTRY" crossorigin>')
    expect(nestedOut).toContain('<link rel="stylesheet" href="../_nuxt/app.css" integrity="sha384-CSS" crossorigin>')
  })

  it('hashes emitted asset bytes and updates index.html in SpaCspPlugin writeBundle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nuxt-spa-csp-'))
    try {
      const html = '<html><head><meta charset="utf-8"><link rel="stylesheet" href="./app.css"></head><body><script type="module" src="./entry.js"></script></body></html>'
      const js = 'window.__built = true'
      const css = new TextEncoder().encode('body{color:green}')
      const htmlWithPublic = html.replace('</body>', '<script src="/vendor.js"></script><script src="/_nuxt/lazy.js"></script></body>')
      let hookKeys: string[] = []
      await writeFile(join(dir, 'other.html'), html)
      await writeFile(join(dir, 'index.html'), htmlWithPublic)
      const nuxt = mockNuxt({ csp: resolveCsp({ sri: { algorithm: 'sha512' } }) })
      nuxt.callHook = ((name: string, hashes: Record<string, string>) => {
        if (name === 'csp:sriHashes') {
          hookKeys = Object.keys(hashes)
          hashes['/vendor.js'] = 'sha384-VENDOR'
          hashes['lazy.js'] = 'sha384-LAZY'
        }
      }) as any
      const plugin = SpaCspPlugin(nuxt, () => dir)
      const hook = plugin.writeBundle as (...args: any[]) => Promise<void>
      await hook({}, {
        'other.html': { type: 'asset', fileName: 'other.html', source: html },
        'index.html': { type: 'asset', fileName: 'index.html', source: htmlWithPublic },
        'entry.js': { type: 'chunk', fileName: 'entry.js', code: js },
        'app.css': { type: 'asset', fileName: 'app.css', source: css },
        '_nuxt/lazy.js': { type: 'chunk', fileName: '_nuxt/lazy.js', code: js },
      })
      expect(hookKeys).toEqual(['/entry.js', '/app.css', 'lazy.js'])
      const out = await readFile(join(dir, 'index.html'), 'utf8')
      const jsHash = `sha512-${createHash('sha512').update(js).digest('base64')}`
      const cssHash = `sha512-${createHash('sha512').update(css).digest('base64')}`
      expect(out).toContain(`<script type="module" src="./entry.js" integrity="${jsHash}" crossorigin>`)
      expect(out).toContain(`<script src="/vendor.js" integrity="sha384-VENDOR" crossorigin>`)
      expect(out).toContain(`<script src="/_nuxt/lazy.js" integrity="sha384-LAZY" crossorigin>`)
      expect(out).toContain(`<link rel="stylesheet" href="./app.css" integrity="${cssHash}" crossorigin>`)
      const policy = out.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1]
      expect(policy).toContain(`'${jsHash}'`)
      expect(policy).toContain('\'sha384-VENDOR\'')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('only matches a build asset digest to a URL inside `buildAssetsDir`', () => {
    const integrityOf = (src: string, app: Record<string, string> = {}) => applyStaticSpaCsp(
      `<html><head></head><body><script src="${src}"></script></body></html>`,
      mockNuxt({ app: { baseURL: '/', cdnURL: '', ...app } }),
      { 'widget.js': 'sha384-BUILD', '/public.js': 'sha384-PUBLIC', '/app/public.js': 'sha384-APP', 'https://sdk.test/a.js': 'sha384-SDK', 'https://cdn.test/sdk.js': 'sha384-CDN', '/_nuxt/override.js': 'sha384-OVERRIDE', 'override.js': 'sha384-BUILD' },
    ).match(/ integrity="([^"]+)"/)?.[1]

    expect(integrityOf('/_nuxt/widget.js')).toBe('sha384-BUILD')
    expect(integrityOf('/widget.js')).toBeUndefined()
    expect(integrityOf('widget.js')).toBeUndefined()
    expect(integrityOf('/public.js?v=1')).toBe('sha384-PUBLIC')
    expect(integrityOf('https://sdk.test/a.js')).toBe('sha384-SDK')
    expect(integrityOf('/app/_nuxt/widget.js', { baseURL: '/app/' })).toBe('sha384-BUILD')
    expect(integrityOf('/app/public.js', { baseURL: '/app/' })).toBe('sha384-APP')
    expect(integrityOf('https://cdn.test/public.js', { baseURL: '/app/', cdnURL: 'https://cdn.test' })).toBe('sha384-APP')
    expect(integrityOf('https://cdn.test/sdk.js?v=1', { cdnURL: 'https://cdn.test' })).toBe('sha384-CDN')
    expect(integrityOf('/_nuxt/override.js')).toBe('sha384-OVERRIDE')
    expect(integrityOf('./_nuxt/override.js')).toBe('sha384-OVERRIDE')
    expect(integrityOf('./public.js', { baseURL: '/app/' })).toBe('sha384-APP')
    expect(integrityOf('./_nuxt/widget.js', { baseURL: './' })).toBe('sha384-BUILD')
    expect(integrityOf('../_nuxt/widget.js', { baseURL: '/app/' })).toBeUndefined()
    expect(integrityOf('/_nuxt/widget.js', { baseURL: '/app/' })).toBeUndefined()
    expect(integrityOf('/widget.js', { buildAssetsDir: '/' })).toBe('sha384-BUILD')
  })

  it('ignores attribute-like text inside other attribute values', () => {
    const hashes = { 'a.js': 'sha384-AAA', 'b.js': 'sha384-BBB' }
    const script = `<script data-note="x src='/_nuxt/b.js' integrity='sha384-X' nonce='y'" src="/_nuxt/a.js">`
    const link = `<link title="x href='/_nuxt/b.js' rel='icon'" rel=modulepreload href=/_nuxt/a.js>`
    const html = `<html><head><meta charset="utf-8">${link}</head><body>${script}</script></body></html>`

    const out = applyStaticSpaCsp(html, mockNuxt(), hashes)
    expect(out).toContain(script.replace('>', ' integrity="sha384-AAA" crossorigin>'))
    expect(out).toContain(link.replace('>', ' integrity="sha384-AAA" crossorigin>'))
    expect(out).not.toContain('sha384-BBB')

    const { html: dev, nonce } = applyDevSpaCsp(html, mockNuxt({ dev: true }), new Headers())
    expect(dev).toContain(script.replace('>', ` nonce="${nonce}">`))
  })

  it('treats tags in `<title>`, `<textarea>`, comments and attribute values as text', () => {
    const hashes = { 'entry.js': 'sha384-ENTRY' }
    const text = '<title>how <script> works</title><!-- <style> --><textarea><script src="/_nuxt/entry.js"></textarea><div title="<title>" data-a=\'<script>\'></div><p title=it\'s>1 < 2</p>'
    const inline = 'window.a=1'
    const out = applyStaticSpaCsp(`<html><head><meta charset="utf-8"></head><body>${text}<script>${inline}</script><script src="/_nuxt/entry.js"></script></body></html>`, mockNuxt(), hashes)

    expect(out).toContain(text)
    expect(out).toContain('<script src="/_nuxt/entry.js" integrity="sha384-ENTRY" crossorigin></script>')
    const scriptSrc = out.match(/script-src ([^;]*)/)?.[1]
    expect(scriptSrc).toBe(`'self' 'sha256-${createHash('sha256').update(inline).digest('base64')}' 'sha384-ENTRY'`)
  })

  it('places the meta CSP after the real charset or `<head>`', () => {
    const place = (head: string) => applyStaticSpaCsp(`<!-- <head> --><html><head>${head}</head></html>`, mockNuxt(), {})
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/, '[CSP]')

    expect(place('<!-- <meta charset="utf-8"> --><meta charset="utf-8"><title>a</title>')).toContain('--><meta charset="utf-8">[CSP]<title>')
    expect(place('<meta name="x" content="<meta charset=a>"><meta charset=utf-8>')).toContain('<meta charset=utf-8>[CSP]')
    expect(place('<meta http-equiv="Content-Type" content="text/html; charset=utf-8">')).toContain('charset=utf-8">[CSP]')
    expect(place('<title>a</title>')).toContain('<!-- <head> --><html><head>[CSP]<title>')
  })

  it('stamps per-request nonces and sets CSP and Reporting-Endpoints headers in dev SPA HTML', () => {
    const html = '<!DOCTYPE html><html><head><meta charset="utf-8"><style>.a{}</style><link rel="canonical" href="/"></head><body><script type="text/template">tpl</script><script type="module" src="/@vite/client"></script></body></html>'
    const headers = new Headers()
    const nuxt = mockNuxt({
      dev: true,
      csp: resolveCsp({ reporting: { default: '/api/csp-report' } }),
    })
    const { html: out, nonce } = applyDevSpaCsp(html, nuxt, headers)

    expect(nonce).toBeTruthy()
    expect(headers.get('content-security-policy')).toContain(`'nonce-${nonce}'`)
    expect(headers.get('content-security-policy')).toContain('report-to default')
    expect(headers.get('reporting-endpoints')).toBe('default="/api/csp-report"')
    expect(out).toContain(`<meta property="csp-nonce" nonce="${nonce}">`)
    expect(out).toContain(`<style nonce="${nonce}">.a{}</style>`)
    expect(out).toContain('<script type="text/template">tpl</script>')
    expect(out).toContain(`<script type="module" src="/@vite/client" nonce="${nonce}"></script>`)
    expect(out).toContain('<link rel="canonical" href="/">')

    const presetHeaders = new Headers({ 'content-security-policy': 'default-src \'none\'' })
    applyDevSpaCsp(html, nuxt, presetHeaders)
    expect(presetHeaders.get('content-security-policy')).toBe('default-src \'none\'')

    const vitePreNonced = '<html><head><meta charset="utf-8"><meta property="csp-nonce" nonce="VITE_FIXED"><style nonce="VITE_FIXED">.a{}</style></head><body><script nonce="VITE_FIXED">window.tpl="<style>.x{}</style>"</script></body></html>'
    const headers2 = new Headers()
    const { html: out2, nonce: nonce2 } = applyDevSpaCsp(vitePreNonced, nuxt, headers2)
    expect(nonce2).toBeTruthy()
    expect(out2).not.toContain('VITE_FIXED')
    expect(out2).toContain(`<meta property="csp-nonce" nonce="${nonce2}">`)
    expect(out2).toContain(`<style nonce="${nonce2}">.a{}</style>`)
    expect(out2).toContain(`<script nonce="${nonce2}">window.tpl="<style>.x{}</style>"</script>`)

    const existing = ['nonce src="/a.js"', 'src="/a.js" nonce', 'nonce="a"src="/a.js"', 'nonce = a src="/a.js"']
    for (const attrs of existing) {
      const { html: replaced, nonce: fresh } = applyDevSpaCsp(`<script ${attrs}></script>`, nuxt, new Headers())
      expect(replaced.match(/<script[^>]*>/)![0].replace(/\s+/g, ' ')).toBe(`<script src="/a.js" nonce="${fresh}">`)
    }
    expect(applyDevSpaCsp('<script nonce-id="a" src="/a.js"></script>', nuxt, new Headers()).html).toContain('nonce-id="a" src="/a.js" nonce=')

    const slashHtml = '<html><head><meta charset="utf-8"></head><body><script type="application/json">{}</script/><script type="module" src="/entry.js"></script></body></html>'
    const headers3 = new Headers()
    const { html: out3, nonce: nonce3 } = applyDevSpaCsp(slashHtml, nuxt, headers3)
    expect(out3).toContain(`<script type="module" src="/entry.js" nonce="${nonce3}"></script>`)
  })
})
