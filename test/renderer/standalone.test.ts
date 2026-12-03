import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'devalue'
import { createNuxtRenderer } from '../../packages/nuxt/src/runtime/server/renderer/index.ts'
import { renderPayloadJsonScript } from '../../packages/nuxt/src/runtime/server/renderer/payload.ts'
import type { NuxtSSRContext } from '../../packages/nuxt/src/app/types.ts'

import { BUILD_ASSETS_DIR, createEvent, options, render } from './harness'

function streamedPayload (html: string): { error?: { status?: number } } {
  const json = /data-nuxt-data="nuxt-app"[^>]*id="__NUXT_DATA__">([\s\S]*?)<\/script>/.exec(html)?.[1]
  return parse(json!, { ShallowReactive: (value: unknown) => value, NuxtError: (value: unknown) => value })
}

vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_SSR_STREAMING: true,
  NUXT_RUNTIME_PAYLOAD_EXTRACTION: true,
  NUXT_PAYLOAD_INLINE: false,
}))

describe('renderer without a server builder', () => {
  it('renders a document from a web-standard request event', async () => {
    const { response, html } = await render('/')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html;charset=utf-8')
    expect(response.headers.get('x-powered-by')).toBe('Nuxt')

    expect(html).toContain('<title>Standalone renderer | nuxt</title>')
    expect(html).toContain('<div id="__nuxt"><div><h1>rendered without nitro</h1>')
    expect(html).toContain('<p id="greeting">hello from runtime config</p>')
    expect(html).toContain('data-ssr="true" id="__NUXT_DATA__"')
    expect(html).toContain('"serverRendered":')
  })

  it('sends the document as chunks when the runtime can encode them', async () => {
    const { html: joined } = await render('/')

    let chunks: string[] | undefined
    const { html } = await render('/', {
      createDocumentResponse: (received, init) => {
        chunks = received
        return new Response(received.join(''), init)
      },
    })

    expect(chunks!.length).toBeGreaterThan(2)
    expect(chunks!.some(chunk => chunk.includes('<h1>rendered without nitro</h1>'))).toBe(true)
    expect(html).toBe(joined)
  })

  it('falls back to a single string once a listener replaces the app markup', async () => {
    let chunks: string[] | undefined
    const { html } = await render('/', {
      hooks: () => ({
        callHook: ((name: string, context: { body: string[] }) => {
          if (name === 'render:html') {
            context.body[0] = context.body[0]!.replace('rendered without nitro', 'rendered and replaced')
          }
        }) as never,
      }),
      createDocumentResponse: (received, init) => {
        chunks = received
        return new Response(received.join(''), init)
      },
    })

    expect(chunks).toBeUndefined()
    expect(html).toContain('<h1>rendered and replaced</h1>')
  })

  it('sends the document as chunks when a `render:document` listener only reads it', async () => {
    let document: string | undefined
    let chunks: string[] | undefined
    const { html } = await render('/', {
      hooks: () => ({
        callHook: ((name: string, context: { html: string }) => {
          if (name === 'render:document') {
            document = context.html
          }
        }) as never,
      }),
      createDocumentResponse: (received, init) => {
        chunks = received
        return new Response(received.join(''), init)
      },
    })

    expect(chunks!.length).toBeGreaterThan(2)
    expect(html).toBe(document)
  })

  it('sends the app markup an `app:rendered` listener rewrote', async () => {
    const { html } = await render('/rewritten', {
      createDocumentResponse: (received, init) => new Response(received.join(''), init),
    })

    expect(html).toContain('<h1>rewritten after render</h1>')
  })

  it.each([false, true])('leaves `prefetchLinks` out of an inlined payload (streaming: %s)', async (streaming) => {
    const event = createEvent('/prefetch-links', { headers: { 'user-agent': 'Mozilla/5.0' } })
    const { html } = await render('/prefetch-links', { getRouteRules: () => ({ ssr: true, streaming }) }, event)

    expect(html.includes('window.__unhead__')).toBe(streaming)
    expect(html).toContain('rendered without nitro')
    expect(html).not.toContain('next-page.js')
  })

  it('resolves asset URLs through the helpers it was given', async () => {
    const { html } = await render('/')

    expect(html).toContain(`<script type="importmap">{"imports":{"#entry":"${BUILD_ASSETS_DIR}`)
    expect(html).toContain(`<script type="module" src="${BUILD_ASSETS_DIR}`)
    expect(html).not.toContain('src="/_nuxt/')
  })

  it.each([
    ['data', {}, { key: 'value' }],
    ['state', {}, { key: 'value' }],
    ['once', new Set<string>(), new Set(['key'])],
    ['_errors', {}, { key: 'value' }],
  ] as const)('omits only empty %s payload containers, without mutating the payload', (key, empty, populated) => {
    for (const value of [empty, populated]) {
      const original = value instanceof Set ? new Set(value) : { ...value }
      const payload = { [key]: value, serverRendered: true }
      const ssrContext = { config: {}, payload } as unknown as NuxtSSRContext
      const [script] = renderPayloadJsonScript({ ssrContext, data: payload })

      expect(parse(script!.innerHTML as string)).toEqual(value === empty ? { serverRendered: true } : { [key]: original, serverRendered: true })
      expect(payload[key]).toBe(value)
      expect(payload[key]).toEqual(original)
    }
  })

  it('omits all empty payload containers at once', () => {
    const payload = { data: {}, state: {}, once: new Set(), _errors: {}, serverRendered: true }
    const ssrContext = { config: {}, payload } as unknown as NuxtSSRContext
    const [script] = renderPayloadJsonScript({ ssrContext, data: payload })

    expect(parse(script!.innerHTML as string)).toEqual({ serverRendered: true })
    expect(payload).toEqual({ data: {}, state: {}, once: new Set(), _errors: {}, serverRendered: true })
  })

  it.each([
    ['buffered render', { ssr: true, streaming: false }],
    ['streamed render', { ssr: true, streaming: true }],
    ['spa shell', { ssr: false, streaming: false }],
  ])('modulepreloads the entry script of a %s, which a hash-based CSP relies on', async (_, rules) => {
    const event = createEvent('/', { headers: { 'user-agent': 'Mozilla/5.0' } })
    const { html } = await render('/', { getRouteRules: () => rules }, event)

    expect(html.includes('window.__unhead__')).toBe(rules.streaming === true)
    expect(html).toContain(`rel="preload" as="font" type="font/woff2" crossorigin href="${BUILD_ASSETS_DIR}fonts/standalone.woff2"`)

    const entry = html.match(/<script type="module" src="([^"]+)"/)?.[1]
    expect(entry).toBeTruthy()
    const preloaded = [...html.matchAll(/<link rel="modulepreload"[^>]*href="([^"]+)"/g)].map(match => match[1])
    expect(preloaded).toContain(entry)
  })

  it('does not key the payload url of a cached route on the build id', async () => {
    const { html } = await render('/?page=2', { getRouteRules: () => ({ ssr: true, isr: 60 }) })

    expect(html).toContain('data-src="/_payload.json?page=2"')
    expect(html).toContain('rel="preload" as="fetch" crossorigin="anonymous" href="/_payload.json?page=2"')
  })

  it('renders a payload only for a `_payload.json` url', async () => {
    const getRouteRules = () => ({ ssr: true, isr: 60 })
    const payload = await render('/about/_payload.json', { getRouteRules, matchRouteRules: getRouteRules })
    expect(payload.response.headers.get('content-type')).toContain('application/json')

    for (const path of ['/about/_payload-json', '/about/_payload/json', '/about/_payloadxjson?page=2']) {
      const { response } = await render(path, { getRouteRules, matchRouteRules: getRouteRules })
      expect(response.headers.get('content-type')).toContain('text/html')
    }
  })

  it('renders a payload only when the route rules of its page route extract one', async () => {
    const matchRouteRules = vi.fn((path: string) => path === '/about' ? { ssr: true, isr: 60 } : { ssr: true })

    const payload = await render('/about/_payload.json?_b=1', { getRouteRules: () => ({ ssr: true }), matchRouteRules })
    expect(payload.response.headers.get('content-type')).toContain('application/json')
    expect(matchRouteRules).toHaveBeenCalledWith('/about', expect.anything())

    for (const pageRules of [{ ssr: true }, { ssr: false, isr: 60 }]) {
      const { response, html } = await render('/about/_payload.json', { getRouteRules: () => ({ ssr: true, isr: 60 }), matchRouteRules: () => pageRules })
      expect(response.headers.get('content-type')).toContain('text/html')
      expect(html).not.toContain('_payload.json/_payload.json')
      expect(html).toContain('id="__NUXT_DATA__"')
    }
  })

  it('serves the client-only shell for a route the rules opt out of ssr', async () => {
    const { html } = await render('/', { getRouteRules: () => ({ ssr: false }) })

    expect(html).toContain('<div id="__nuxt"></div>')
    expect(html).not.toContain('rendered without nitro')
    expect(html).toContain('data-ssr="false" id="__NUXT_DATA__"')
  })

  it('serves the client-only shell for a route carrying no ssr rule', async () => {
    const { html } = await render('/', { getRouteRules: () => ({}) })

    expect(html).toContain('<div id="__nuxt"></div>')
    expect(html).toContain('data-ssr="false" id="__NUXT_DATA__"')
  })

  it('calls the render hooks the runtime exposes', async () => {
    const calls: string[] = []
    const { html } = await render('/', {
      hooks: () => ({
        callHook: ((name: string, context: any) => {
          calls.push(name)
          if (name === 'render:html') {
            context.bodyAppend.push('<!-- appended by a module -->')
          }
        }) as never,
      }),
    })

    expect(calls).toContain('render:route')
    expect(calls).toContain('render:html')
    expect(html).toContain('<!-- appended by a module --></body>')
  })

  it('keeps the options of each renderer to itself', async () => {
    const ssr = createNuxtRenderer(options)
    const spa = createNuxtRenderer({ ...options, getRouteRules: () => ({ ssr: false }) })

    const [spaHtml, ssrHtml] = await Promise.all([
      spa.fetch(createEvent('/')).then(r => r.text()),
      ssr.fetch(createEvent('/')).then(r => r.text()),
    ])

    expect(ssrHtml).toContain('rendered without nitro')
    expect(spaHtml).not.toContain('rendered without nitro')
  })
})

describe('a streamed render in development', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it.each([
    ['reports a header set after the shell', true, 1],
    ['does not report a render that leaves the response alone', false, 0],
  ])('%s', async (_, setsLateHeader, reports) => {
    vi.stubGlobal('__TEST_DEV__', true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const event = createEvent('/', { headers: { 'user-agent': 'Mozilla/5.0' } })

    await render('/', {
      getRouteRules: () => ({ ssr: true, streaming: true }),
      hooks: () => ({
        callHook: ((name: string) => {
          if (setsLateHeader && name === 'render:html:close') {
            event.res.headers.set('x-late', 'dropped')
          }
        }) as never,
      }),
    }, event)

    expect(warn.mock.calls.filter(args => args.join(' ').includes('NUXT_E8002'))).toHaveLength(reports)
  })

  it('reports the status of an error the streamed response had no chance to carry', async () => {
    vi.stubGlobal('__TEST_DEV__', true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const event = createEvent('/late-throws', { headers: { 'user-agent': 'Mozilla/5.0' } })

    const { response, html } = await render('/late-throws', { getRouteRules: () => ({ ssr: true, streaming: true }) }, event)

    expect(response.status).toBe(200)
    expect(streamedPayload(html).error?.status).toBe(404)

    const warnings = warn.mock.calls.filter(args => args.join(' ').includes('NUXT_E8020'))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.join(' ')).toContain('`/late-throws`')
    expect(warnings[0]!.join(' ')).toContain('404')
    expect(warnings[0]!.join(' ')).toContain('200')
  })

  it('reports the error that aborts the stream after the shell is flushed', async () => {
    vi.stubGlobal('__TEST_DEV__', true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const event = createEvent('/', { headers: { 'user-agent': 'Mozilla/5.0' } })

    const { response } = await render('/', {
      getRouteRules: () => ({ ssr: true, streaming: true }),
      hooks: () => ({
        callHook: ((name: string) => {
          if (name === 'render:html:close') { throw new Error('closing the document failed') }
        }) as never,
      }),
    }, event)

    expect(response.status).toBe(200)
    const warnings = warn.mock.calls.filter(args => args.join(' ').includes('NUXT_E8020'))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]!.join(' ')).toContain('500')
    expect(warnings[0]!.join(' ')).toContain('200')
  })

  it('does not report an error the app raises before the shell is flushed', async () => {
    vi.stubGlobal('__TEST_DEV__', true)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const { response } = await render('/throws', { getRouteRules: () => ({ ssr: true, streaming: true }) })

    expect(response.status).toBe(503)
    expect(warn.mock.calls.filter(args => args.join(' ').includes('NUXT_E8020'))).toHaveLength(0)
  })
})

describe('cookies in a streamed render', () => {
  const streamed = async (path: string) => {
    const event = createEvent(path, { headers: { 'user-agent': 'Mozilla/5.0' } })
    return { event, ...await render(path, { getRouteRules: () => ({ ssr: true, streaming: true }) }, event) }
  }

  it('sends a cookie set before the headers are sent', async () => {
    const { response, html } = await streamed('/streamed-cookie')

    expect(html).toContain('window.__unhead__')
    expect(response.headers.getSetCookie()).toEqual(['streamed=set-before-headers; Path=/'])
    expect(html).toContain('__NUXT_DATA__')
  })

  it('leaves out a cookie set after the headers are sent and still completes the page', async () => {
    const { event, response, html, captureError } = await streamed('/late-cookie')

    expect(html).toContain('window.__unhead__')
    expect(response.headers.getSetCookie()).toEqual([])
    expect(event.res.headers.getSetCookie()).toEqual([])
    expect(html).toContain('__NUXT_DATA__')
    expect(captureError).not.toHaveBeenCalled()
  })

  it('sends a cookie set before a redirect', async () => {
    const { response } = await streamed('/redirected-cookie')

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/')
    expect(response.headers.getSetCookie()).toEqual(['redirected=set-before-redirect; Path=/'])
  })

  it('sends a cookie set before an error', async () => {
    const { response } = await streamed('/failed-cookie')

    expect(response.status).toBe(401)
    expect(response.headers.getSetCookie()).toEqual(['failed=set-before-error; Path=/'])
  })

  it('reports a cookie that cannot be serialized', async () => {
    const { response, captureError } = await streamed('/invalid-cookie')

    expect(response.status).toBe(500)
    expect(response.headers.getSetCookie()).toEqual([])
    expect(captureError.mock.calls[0]![0]).toMatchObject({ code: 'NUXT_E7011' })
  })
})

describe('renderer plugins', () => {
  const state = globalThis as { __rendererPluginCalls?: number, __rendererPluginDocument?: string }

  it('calls each plugin once for every renderer, with hooks of its own', async () => {
    const calls = state.__rendererPluginCalls || 0
    const first = createNuxtRenderer(options)
    const second = createNuxtRenderer(options)

    expect(state.__rendererPluginCalls).toBe(calls + 2)
    for (const renderer of [first, second]) {
      const html = await renderer.fetch(createEvent('/')).then(r => r.text())
      expect(html.match(/<meta name="renderer-plugin">/g)).toHaveLength(1)
    }
  })

  it('runs the hooks of renderer plugins before those of the runtime', async () => {
    const { html } = await render('/', {
      hooks: () => ({
        callHook: ((name: string, context: any) => {
          if (name === 'render:html') {
            context.head.push('<meta name="runtime">')
          }
        }) as never,
      }),
    })

    expect(html.indexOf('<meta name="renderer-plugin">')).toBeGreaterThan(-1)
    expect(html.indexOf('<meta name="renderer-plugin">')).toBeLessThan(html.indexOf('<meta name="runtime">'))
  })

  it('runs them for a streamed render', async () => {
    const event = createEvent('/', { headers: { 'user-agent': 'Mozilla/5.0' } })
    const { html } = await render('/', { getRouteRules: () => ({ ssr: true, streaming: true }) }, event)

    expect(html).toContain('window.__unhead__')
    expect(html).toContain('<meta name="renderer-plugin">')
    expect(html).toMatch(/<!--renderer-plugin-close-->[\s\S]*<\/body>/)
  })

  it('runs them for the client-only shell', async () => {
    const { html } = await render('/', { getRouteRules: () => ({ ssr: false }) })

    expect(html).toContain('<div id="__nuxt"></div>')
    expect(html).toContain('<meta name="renderer-plugin">')
  })

  it('calls `render:document` with the document once every `render:html` hook has run', async () => {
    let runtimeDocument: string | undefined
    let chunks: string[] | undefined
    const { html } = await render('/?render-document', {
      createDocumentResponse: (received, init) => {
        chunks = received
        return new Response(received.join(''), init)
      },
      hooks: () => ({
        callHook: ((name: string, context: any) => {
          if (name === 'render:html') {
            context.head.push('<meta name="runtime">')
          }
          if (name === 'render:document') {
            runtimeDocument = context.html
            context.html = context.html.replace('</html>', '<!-- runtime --></html>')
          }
        }) as never,
      }),
    })

    expect(state.__rendererPluginDocument).toMatch(/^<!DOCTYPE html><html[^>]*>.*<\/html>$/s)
    expect(state.__rendererPluginDocument).toContain('<meta name="renderer-plugin">')
    expect(state.__rendererPluginDocument).toContain('<meta name="runtime">')
    expect(runtimeDocument).toContain('<!-- renderer-plugin --></html>')
    expect(html).toContain('<!-- renderer-plugin --><!-- runtime --></html>')
    expect(chunks).toBeUndefined()
  })
})

describe('noScripts route rules', () => {
  it('renders non-script resource hints without any scripts', async () => {
    const { html } = await render('/', { getRouteRules: () => ({ ssr: true, noScripts: true }) })

    expect(html).toContain('rendered without nitro')
    expect(html).not.toContain('type="module"')
    expect(html).not.toContain('__NUXT_DATA__')
    expect(html).not.toContain('modulepreload')
    expect(html).not.toContain('as="script"')
    expect(html).toContain(`rel="preload" as="font" type="font/woff2" crossorigin href="${BUILD_ASSETS_DIR}fonts/standalone.woff2"`)
  })

  it('advertises the same hints over early hints as it renders in the document', async () => {
    const hints: string[] = []
    await render('/', {
      getRouteRules: () => ({ ssr: true, noScripts: true }),
      writeEarlyHints: (_event, hint) => { hints.push(hint.link) },
    })

    expect(hints).toHaveLength(1)
    expect(hints[0]).toContain(`<${BUILD_ASSETS_DIR}fonts/standalone.woff2>; rel="preload"; as="font"; type="font/woff2"; crossorigin`)
    expect(hints[0]).not.toContain('modulepreload')
    expect(hints[0]).not.toContain('as="script"')
  })

  it('keeps script hints in the early hints of a scripted route', async () => {
    const hints: string[] = []
    await render('/', {
      writeEarlyHints: (_event, hint) => { hints.push(hint.link) },
    })

    expect(hints[0]).toContain('rel="modulepreload"')
    expect(hints[0]).toContain(`<${BUILD_ASSETS_DIR}fonts/standalone.woff2>; rel="preload"; as="font"`)
  })

  it('does not let a noScripts request poison the hints of a scripted one', async () => {
    const hints: string[] = []
    const renderer = createNuxtRenderer({
      ...options,
      getRouteRules: event => ({ ssr: true, noScripts: event.url.search === '?no-scripts' }),
      writeEarlyHints: (_event, hint) => { hints.push(hint.link) },
    })

    await renderer.fetch(createEvent('/?no-scripts'))
    await renderer.fetch(createEvent('/'))
    await renderer.fetch(createEvent('/?no-scripts'))

    expect(hints[0]).not.toContain('modulepreload')
    expect(hints[1]).toContain('modulepreload')
    expect(hints[2]).not.toContain('modulepreload')
    for (const hint of hints) {
      expect(hint).toContain('fonts/standalone.woff2')
    }
  })
})
