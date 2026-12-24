import { describe, expect, it } from 'vitest'
import { createEvent, options, payloadError, render } from './harness'
import { createNuxtRenderer } from '../../packages/nuxt/src/runtime/server/renderer/index.ts'

describe('inline error rendering', () => {
  it('renders the error page in process, with the status the render failed with', async () => {
    const { response, html } = await render('/throws')

    expect(response.status).toBe(503)
    expect(response.statusText).toBe('Service Unavailable')
    expect(response.headers.get('content-type')).toBe('text/html;charset=utf-8')
    expect(response.headers.has('vary')).toBe(false)

    expect(html).toContain('<div id="error-page">')
    expect(html).toContain('<h1>503</h1>')
    expect(html).toContain('the render threw')
    expect(html).toContain('http://localhost/throws')
  })

  it('answers a bare throw from the app with a 500 hiding its message', async () => {
    const { response, html } = await render('/unhandled')

    expect(response.status).toBe(500)
    expect(response.statusText).toBe('Internal Server Error')
    expect(html).toContain('<h1>500</h1>')
    expect(html).toContain('<p id="error-message">Internal Server Error</p>')
    expect(html).not.toContain('an unhandled failure')
  })

  // an `ofetch` failure against an internal service, and the same error once h3 has wrapped it
  it.each([
    ['a foreign error carrying a status', { name: 'FetchError' }],
    ['an error already marked unhandled', { name: 'HTTPError', unhandled: true }],
  ])('scrubs %s', async (_, shape) => {
    const upstream = Object.assign(new Error('[GET] "http://internal-api:8080/secrets": 502 Bad Gateway'), {
      status: 502,
      statusText: 'Bad Gateway',
      data: { token: 'super-secret' },
      headers: { 'set-cookie': 'upstream-session=1' },
    }, shape)
    let rules = 0
    const { response, html } = await render('/', {
      getRouteRules: () => {
        if (++rules === 1) { throw upstream }
        return { ssr: true }
      },
    })

    expect(response.status).toBe(502)
    expect(response.statusText).toBe('Bad Gateway')
    expect(response.headers.getSetCookie()).toEqual([])
    expect(html).not.toContain('internal-api:8080')
    expect(html).not.toContain('super-secret')
  })

  it('renders the error page for an error with a `__proto__` key in its data', async () => {
    let rules = 0
    const { response, html } = await render('/', {
      getRouteRules: () => {
        if (++rules === 1) {
          throw options.createError({ status: 404, statusText: 'Not Found', data: JSON.parse('{"__proto__":{"a":1},"nested":[{"__proto__":{"a":1},"id":1}]}') })
        }
        return { ssr: true }
      },
    })

    expect(response.status).toBe(404)
    expect(html).toContain('<div id="error-page">')
    expect(payloadError(html)?.data).toEqual({ nested: [{ id: 1 }] })
  })

  it('hides the message of an error raised outside the app', async () => {
    let rules = 0
    const { response, html } = await render('/', {
      getRouteRules: () => {
        if (++rules === 1) {
          throw new Error('the route rules blew up')
        }
        return { ssr: true }
      },
    })

    expect(response.status).toBe(500)
    expect(response.statusText).toBe('Internal Server Error')
    expect(html).toContain('<div id="error-page">')
    expect(html).not.toContain('the route rules blew up')
  })

  it('lets the error page redirect rather than answering with the error status', async () => {
    const { response } = await render('/throws/redirect-from-error-page')

    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/')
  })

  it('keeps error data the payload can carry, dropping what it cannot', async () => {
    const { response, html } = await render('/rich-data')

    expect(response.status).toBe(418)
    expect(html).toContain('<div id="error-page">')
    expect(html).toContain('"keep"')
    expect(html).toContain('yes')
  })

  it('carries the deprecated status names onto the error page and its payload', async () => {
    const { html } = await render('/rich-data')

    expect(html).toMatch(/<p id="error-status-code">\s*418\s*<\/p>/)
    expect(html).toMatch(/<p id="error-status-message">\s*I am a teapot\s*<\/p>/)
    expect(payloadError(html)).toMatchObject({
      status: 418,
      statusCode: 418,
      statusText: 'I am a teapot',
      statusMessage: 'I am a teapot',
    })
  })

  it('reports the error to the runtime exactly once', async () => {
    const { captureError } = await render('/throws')

    expect(captureError).toHaveBeenCalledTimes(1)
    expect(captureError.mock.calls[0]![0]).toMatchObject({ message: 'the render threw' })
    expect(captureError.mock.calls[0]![1].tags).toBeUndefined()
  })

  it('answers with the error status, not one the failed render had set', async () => {
    const event = createEvent('/throws')
    ;(event.res as { status?: number, statusText?: string }).status = 201
    ;(event.res as { status?: number, statusText?: string }).statusText = 'Created'

    const { response } = await render('/throws', undefined, event)

    expect(response.status).toBe(503)
    expect(response.statusText).toBe('Service Unavailable')
  })

  it('renders the error page as an SPA shell on a route that opted out of SSR', async () => {
    let rules = 0
    const { response, html } = await render('/', {
      getRouteRules: () => {
        if (++rules === 1) { throw Object.assign(new Error('gone'), { name: 'HTTPError', status: 410, statusText: 'Gone' }) }
        return { ssr: false }
      },
    })

    expect(response.status).toBe(410)
    expect(html).not.toContain('<div id="error-page">')
    expect(html).toContain('data-ssr="false"')
    expect(payloadError(html)).toMatchObject({
      status: 410,
      statusCode: 410,
      statusText: 'Gone',
    })
  })

  it('keeps the headers the failed render had already written', async () => {
    const event = createEvent('/throws')
    event.res.headers.append('set-cookie', 'session=1')
    event.res.headers.set('x-from-middleware', 'yes')

    const { response } = await render('/throws', undefined, event)

    expect(response.headers.getSetCookie()).toContain('session=1')
    expect(response.headers.get('x-from-middleware')).toBe('yes')
  })

  it('falls back to the static template when the error page render throws, without rendering again', async () => {
    let renders = 0
    const { response, html, captureError } = await render('/throws', {
      getRouteRules: () => {
        if (++renders > 1) {
          throw new Error('the error page render threw')
        }
        return { ssr: true }
      },
    })

    expect(renders).toBe(2)
    expect(response.status).toBe(503)
    expect(response.statusText).toBe('Service Unavailable')
    expect(html).not.toContain('<div id="error-page">')
    expect(html).toContain('<h1 class="font-medium leading-none mb-4 sm:text-[72px] tabular-nums text-[56px]">503</h1>')

    expect(captureError).toHaveBeenCalledTimes(2)
    expect(captureError.mock.calls[0]![1].tags).toBeUndefined()
    expect(captureError.mock.calls[1]![0]).toMatchObject({ message: 'the error page render threw' })
    expect(captureError.mock.calls[1]![1].tags).toEqual(['error-page'])
  })

  it('renders the error page for a request that accepts JSON', async () => {
    const event = createEvent('/throws', { headers: { 'accept': 'application/json', 'sec-fetch-mode': 'cors' } })

    const { response, html } = await render('/throws', undefined, event)

    expect(response.headers.get('content-type')).toBe('text/html;charset=utf-8')
    expect(html).toContain('<div id="error-page">')
  })

  it('never answers a payload request with an error page', async () => {
    const renderer = createNuxtRenderer(options)

    await expect(renderer.fetch(createEvent('/throws/_payload.json'))).rejects.toMatchObject({ message: 'the render threw' })
  })

  it('leaves an error the runtime is already rendering its own error page for to the runtime', async () => {
    const renderer = createNuxtRenderer(options)
    const event = createEvent('/throws')
    ;(event.context as { nuxt?: Record<string, unknown> }).nuxt = { '~rendering-error': true }

    await expect(renderer.fetch(event)).rejects.toMatchObject({ message: 'the render threw' })
  })

  it('answers a request for the retired error route with the app error page', async () => {
    const { response, html } = await render('/__nuxt_error')

    expect(response.status).toBe(404)
    expect(html).toContain('<div id="error-page">')
    expect(html).toContain('<h1>404</h1>')
  })

  it('survives an error sink that throws', async () => {
    const { response } = await render('/throws', {
      captureError: () => {
        throw new Error('the sink failed')
      },
    })

    expect(response.status).toBe(503)
  })

  it('answers a failing sub-request made while rendering an error page with the static template', async () => {
    const failedOnce = new WeakSet<object>()
    let subResponse: Response | undefined
    let subHtml: string | undefined
    let hookCalls = 0
    const renderer = createNuxtRenderer({
      ...options,
      getRouteRules: (event) => {
        if (!failedOnce.has(event)) {
          failedOnce.add(event)
          throw options.createError({ status: 404, statusText: `Page not found: ${event.url.pathname}` })
        }
        return { ssr: true }
      },
      hooks: () => ({
        callHook: async (name, ..._args) => {
          if (name === 'render:route' && ++hookCalls <= 10) {
            subResponse = await renderer.fetch(createEvent('/api/session'))
            subHtml = await subResponse.text()
          }
        },
      }),
    })

    const response = await renderer.fetch(createEvent('/does-not-exist'))
    const html = await response.text()

    expect(response.status).toBe(404)
    expect(html).toContain('<div id="error-page">')
    expect(subResponse?.status).toBe(404)
    expect(subHtml).not.toContain('<div id="error-page">')
    expect(hookCalls).toBe(1)
  })

  it('stops a self-referential sub-request loop with 508', async () => {
    let subStatus: number | undefined
    let hookCalls = 0
    const renderer = createNuxtRenderer({
      ...options,
      hooks: () => ({
        callHook: async (name, ..._args) => {
          if (name === 'render:route' && ++hookCalls <= 10) {
            const sub = await renderer.fetch(createEvent('/'))
            subStatus = sub.status
          }
        },
      }),
    })

    const response = await renderer.fetch(createEvent('/'))

    expect(response.status).toBe(200)
    expect(subStatus).toBe(508)
    expect(hookCalls).toBe(1)
  })

  it('stops a sub-request chain with distinct URLs at the maximum render depth', async () => {
    const statuses: number[] = []
    let n = 0
    const renderer = createNuxtRenderer({
      ...options,
      hooks: () => ({
        callHook: async (name, ..._args) => {
          if (name === 'render:route' && n < 50) {
            const sub = await renderer.fetch(createEvent(`/?step=${++n}`))
            statuses.push(sub.status)
          }
        },
      }),
    })

    const response = await renderer.fetch(createEvent('/'))

    expect(response.status).toBe(200)
    expect(statuses[0]).toBe(508)
    expect(n).toBe(10)
  })

  it('allows rendering the same path on a different origin', async () => {
    const downstream = createNuxtRenderer(options)
    let downstreamStatus: number | undefined
    const upstream = createNuxtRenderer({
      ...options,
      hooks: () => ({
        callHook: async (name, ..._args) => {
          if (name === 'render:route') {
            const response = await downstream.fetch(createEvent('http://app-b.test/'))
            downstreamStatus = response.status
            await response.text()
          }
        },
      }),
    })

    const response = await upstream.fetch(createEvent('http://app-a.test/'))
    await response.text()
    expect(response.status).toBe(200)
    expect(downstreamStatus).toBe(200)
  })

  it('allows a detached task to re-fetch the same URL after its originating render completes', async () => {
    let release!: () => void
    const afterInitial = new Promise<void>((r) => { release = r })
    let followUp: Promise<Response> | undefined
    const renderer = createNuxtRenderer({
      ...options,
      hooks: () => ({
        callHook: (name, ..._args) => {
          if (name === 'render:route' && !followUp) {
            followUp = afterInitial.then(() => renderer.fetch(createEvent('/')))
          }
        },
      }),
    })

    const initial = await renderer.fetch(createEvent('/'))
    await initial.text()
    expect(initial.status).toBe(200)

    release()
    const response = await followUp!
    await response.text()
    expect(response.status).toBe(200)
  })

  it('does not treat a detached task scheduled during an error render as nested after the error render completes', async () => {
    let release!: () => void
    const afterInitial = new Promise<void>((r) => { release = r })
    let followUp: Promise<Response> | undefined
    let routeHooks = 0
    const renderer = createNuxtRenderer({
      ...options,
      hooks: () => ({
        callHook: (name, ..._args) => {
          if (name === 'render:route' && ++routeHooks === 2) {
            followUp = afterInitial.then(() => renderer.fetch(createEvent('/throws')))
          }
        },
      }),
    })

    const initial = await renderer.fetch(createEvent('/throws'))
    await initial.text()
    expect(initial.status).toBe(503)

    release()
    const response = await followUp!
    const html = await response.text()
    expect(response.status).toBe(503)
    expect(html).toContain('<div id="error-page">')
  })

  it('refuses a nested `/__nuxt_error` sub-request even when `~rendering-error` is set', async () => {
    let nestedError: unknown
    const renderer = createNuxtRenderer({
      ...options,
      hooks: () => ({
        callHook: async (name, ..._args) => {
          if (name === 'render:route' && nestedError === undefined) {
            const sub = createEvent('/__nuxt_error?__nuxt_error_payload=%7B%22status%22%3A418%2C%22url%22%3A%22http%3A%2F%2Flocalhost%2Fforged%22%7D')
            ;(sub.context as { nuxt?: Record<string, unknown> }).nuxt = { '~rendering-error': true }
            nestedError = await renderer.fetch(sub).catch(error => error)
          }
        },
      }),
    })

    const outer = createEvent('/__nuxt_error?__nuxt_error_payload=%7B%22status%22%3A500%2C%22url%22%3A%22http%3A%2F%2Flocalhost%2F%22%7D')
    ;(outer.context as { nuxt?: Record<string, unknown> }).nuxt = { '~rendering-error': true }
    const response = await renderer.fetch(outer)
    await response.text()

    expect(response.status).toBe(200)
    expect(nestedError).toMatchObject({ status: 404, statusText: 'Page Not Found: /__nuxt_error' })
  })
})
