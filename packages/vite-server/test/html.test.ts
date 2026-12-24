import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'

import { renderIndexHtml } from '../src/html.ts'

function createNuxt (overrides: Record<string, unknown> = {}, head: Record<string, unknown> = {}) {
  return {
    options: {
      ssr: false,
      app: {
        baseURL: '/',
        buildAssetsDir: '/_nuxt/',
        rootTag: 'div',
        rootAttrs: { id: '__nuxt' },
        teleportTag: 'div',
        teleportAttrs: { id: 'teleports' },
        spaLoaderTag: 'div',
        spaLoaderAttrs: { id: '__nuxt-loader' },
        head: {
          title: 'Test app',
          meta: [{ charset: 'utf-8' }],
          link: [],
          style: [],
          script: [],
          noscript: [],
          htmlAttrs: { lang: 'en' },
          ...head,
        },
      },
      unhead: { renderSSRHeadOptions: { omitLineBreaks: true } },
      runtimeConfig: {
        app: { baseURL: '/', buildAssetsDir: '/_nuxt/' },
        public: { greeting: 'hello' },
      },
      experimental: { spaLoadingTemplateLocation: 'body' },
      ...overrides,
    },
  } as unknown as Nuxt
}

describe('renderIndexHtml', () => {
  it('renders the app root, teleport target and configured head', () => {
    const html = renderIndexHtml(createNuxt(), './entry.js')

    expect(html).toContain('<html lang="en">')
    expect(html).toContain('<title>Test app</title>')
    expect(html).toContain('<meta charset="utf-8">')
    expect(html).toContain('<div id="__nuxt"></div>')
    expect(html).toContain('<div id="teleports"></div>')
    expect(html).toContain('<script type="module" src="./entry.js"></script>')
  })

  it('renders no unhead option as an attribute', () => {
    const html = renderIndexHtml(createNuxt({}, {
      script: [{ innerHTML: 'start()', key: 'start', tagPriority: 'critical', tagPosition: 'head', tagDuplicateStrategy: 'replace', processTemplateParams: true }],
    }), './entry.js')

    expect(html).toContain('<script data-hid="start">start()</script>')
  })

  it('renders tags at their `tagPosition`', () => {
    const html = renderIndexHtml(createNuxt({}, {
      noscript: [{ innerHTML: 'open', tagPosition: 'bodyOpen' }],
      script: [{ innerHTML: 'close()', tagPosition: 'bodyClose' }],
    }), './entry.js')

    expect(html).toContain('<body><noscript>open</noscript><div id="__nuxt">')
    expect(html).toContain('<script>close()</script></body>')
    expect(html.match(/<head>.*<\/head>/)![0]).not.toMatch(/<(?:script|noscript)/)
  })

  it('renders the payload ahead of other end of body scripts, unless they are critical', () => {
    const html = renderIndexHtml(createNuxt({}, {
      script: [
        { innerHTML: 'last()', tagPosition: 'bodyClose' },
        { innerHTML: 'first()', tagPosition: 'bodyClose', tagPriority: 'critical' },
      ],
    }), './entry.js')

    expect(html).toMatch(/<script>first\(\)<\/script><script>window\.__NUXT__=.*<\/script><script>last\(\)<\/script><\/body>/)
  })

  it('sorts tags by priority', () => {
    const html = renderIndexHtml(createNuxt({}, {
      link: [{ rel: 'stylesheet', href: '/a.css' }],
      script: [{ innerHTML: 'late()' }, { innerHTML: 'start()', tagPriority: 'critical' }],
    }), './entry.js')

    expect(html).toContain('<head><meta charset="utf-8"><title>Test app</title><script>start()</script><script>late()</script><link rel="stylesheet" href="/a.css"></head>')
  })

  it('dedupes tags', () => {
    const html = renderIndexHtml(createNuxt({}, {
      meta: [{ name: 'description', content: 'first' }, { name: 'description', content: 'second' }],
      script: [{ innerHTML: 'first()', key: 'start' }, { innerHTML: 'second()', key: 'start' }],
    }), './entry.js')

    expect(html).toContain('<meta name="description" content="second">')
    expect(html).toContain('second()')
    expect(html).not.toContain('first')
  })

  it('applies `titleTemplate` and `templateParams`', () => {
    const nuxt = createNuxt({}, {
      titleTemplate: '%s %separator %siteName',
      templateParams: { siteName: 'Nuxt', separator: '-' },
      meta: [{ name: 'description', content: 'Welcome to %siteName' }],
    })

    for (const html of [renderIndexHtml(nuxt, './entry.js'), renderIndexHtml(nuxt, './entry.js')]) {
      expect(html).toContain('<title>Test app - Nuxt</title>')
      expect(html).toContain('<meta name="description" content="Welcome to Nuxt">')
    }
  })

  it('renders `htmlAttrs` and `bodyAttrs`', () => {
    const html = renderIndexHtml(createNuxt({}, {
      htmlAttrs: { lang: 'fr', class: ['a', { b: true, c: false }] },
      bodyAttrs: { 'data-theme': 'dark', 'style': { color: 'red' } },
    }), './entry.js')

    expect(html).toContain('<html lang="fr" class="a b">')
    expect(html).toContain('<body data-theme="dark" style="color:red">')
  })

  it('renders the head tags that are left out of the client bundle', () => {
    const html = renderIndexHtml(createNuxt({ _serverHead: { script: [{ innerHTML: 'start()' }] } }), './entry.js')

    expect(html).toContain('<script vite-ignore>start()</script></head>')
  })

  it('leaves only server-only meta tags out of the client build', () => {
    const html = renderIndexHtml(createNuxt(
      { _serverHead: { meta: [{ property: 'og:image', content: '/server.png' }] } },
      { meta: [{ name: 'twitter:image', content: '/app.png' }] },
    ), './entry.js')

    expect(html).toContain('<meta property="og:image" content="/server.png" vite-ignore>')
    expect(html).toContain('<meta name="twitter:image" content="/app.png">')
  })

  it('leaves out the root id and the teleport target when their ids are `false`', () => {
    const nuxt = createNuxt()
    nuxt.options.app.rootAttrs = { id: false }
    nuxt.options.app.teleportAttrs = { id: false }
    const html = renderIndexHtml(nuxt, './entry.js')

    expect(html).toContain('<body><div></div><script')
  })

  it('inlines public runtime config and marks the document as client-rendered', () => {
    const html = renderIndexHtml(createNuxt(), './entry.js')

    expect(html).toContain('"serverRendered":false')
    expect(html).toContain('"greeting":"hello"')
  })

  it('leaves stylesheets and preloads to vite', () => {
    const html = renderIndexHtml(createNuxt(), './entry.js')

    expect(html).not.toContain('rel="stylesheet"')
    expect(html).not.toContain('rel="modulepreload"')
  })

  it('renders an ssr outlet when rendering on the server is enabled', () => {
    expect(renderIndexHtml(createNuxt({ ssr: true }), './entry.js')).toContain('<div id="__nuxt"><!--ssr-outlet--></div>')
    expect(renderIndexHtml(createNuxt({ ssr: false }), './entry.js')).toContain('<div id="__nuxt"></div>')
  })

  it('wraps a provided loading template', () => {
    const html = renderIndexHtml(createNuxt(), './entry.js', '<p>loading</p>')

    expect(html).toContain('<div id="__nuxt-loader"><p>loading</p></div>')
  })

  it('renders the loading template inside the app root with `spaLoadingTemplateLocation: within`', () => {
    const html = renderIndexHtml(createNuxt({ experimental: { spaLoadingTemplateLocation: 'within' } }), './entry.js', '<p>loading</p>')

    expect(html).toContain('<div id="__nuxt"><p>loading</p></div>')
    expect(html).not.toContain('__nuxt-loader')
  })

  it('keeps the ssr outlet in the app root with `spaLoadingTemplateLocation: within`', () => {
    const html = renderIndexHtml(createNuxt({ ssr: true, experimental: { spaLoadingTemplateLocation: 'within' } }), './entry.js', '<p>loading</p>')

    expect(html).toContain('<div id="__nuxt"><!--ssr-outlet--></div>')
  })
})
