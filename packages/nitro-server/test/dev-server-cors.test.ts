import { joinURL, withBase } from 'ufo'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { addRoute, createRouter, findAllRoutes, findRoute } from 'rou3'
import type { RouterContext } from 'rou3'
import type { Nitro } from 'nitro/types'
import type { Nuxt } from '@nuxt/schema'
import type { Connect, ViteDevServer, Plugin as VitePlugin } from 'vite'
import { describe, expect, it } from 'vitest'
import { ViteCorsPlugin } from '../src/vite.ts'

const origin = 'http://allowed.test'
const token = 'dev-assets-404-token'

interface SetupOptions {
  baseURL?: string
  runtimeBaseURL?: boolean
  /** `key` is the route as it is registered, which Nitro keeps percent-encoded. */
  routes?: Array<{ route: string, method?: string, key?: string }>
  routeRules?: Record<string, Record<string, unknown>>
  publicAssets?: Array<{ baseURL?: string, fallthrough?: boolean }>
  devProxy?: Record<string, string>
  /** Responses of the Nitro environment, by request path. Paths ending in `.js` reach Nitro after Vite. */
  nitroResponses?: Record<string, (res: ServerResponse) => Response>
  /** Headers a middleware ahead of the cors one sets. */
  responseHeaders?: Record<string, string>
  /** A middleware after the cors one, from a plugin with `configureServer` ordered `pre`. */
  laterMiddleware?: (res: ServerResponse) => void
  cors?: Record<string, unknown>
}

const CATCH_ALL_ROUTE_RE = /^\/(?:\*\*(?::|$)|:\w+\(\.\*\)$)/

function setup ({ baseURL = '/', runtimeBaseURL = false, routes = [], routeRules = {}, publicAssets = [], devProxy = {}, nitroResponses = {}, responseHeaders = {}, laterMiddleware, cors = { origin: [origin] } }: SetupOptions = {}) {
  const nitroBaseURL = runtimeBaseURL ? '/' : baseURL
  const stack: Connect.NextHandleFunction[] = [(_req, res, next) => {
    for (const [name, value] of Object.entries(responseHeaders)) {
      res.setHeader(name, value)
    }
    next()
  }]
  const environments = {
    nitro: {
      dispatchFetch: (request: Request & { runtime: { node: { res: ServerResponse } } }) => Promise.resolve(nitroResponses[new URL(request.url).pathname]?.(request.runtime.node.res) ?? new Response('renderer')),
    },
  }
  const server = {
    config: { base: `${baseURL}_nuxt/`, server: {} },
    environments,
    middlewares: { stack: [], use: (fn: Connect.NextHandleFunction) => { stack.push(fn) } },
  } as unknown as ViteDevServer

  const router: RouterContext<{ route: string, handler: string }> = createRouter()
  for (const { route, method, key } of routes) {
    addRoute(router, method ?? 'GET', withBase(key ?? route, nitroBaseURL), { route, handler: 'route.ts' })
  }
  const rulesRouter: RouterContext<Record<string, unknown>> = createRouter()
  for (const [route, rule] of Object.entries(routeRules)) {
    addRoute(rulesRouter, '', withBase(route, nitroBaseURL), rule)
  }
  // the routes `NitroDevApp` registers for itself, alongside the ones above
  const addDevAppRoute = (method: string, route: string) => {
    if (route !== '/**' && !route.startsWith('/**:')) {
      addRoute(router, method.toUpperCase(), withBase(route, nitroBaseURL), { route, handler: 'dev-app.ts' })
    }
  }
  for (const asset of publicAssets) {
    if (!asset.fallthrough && asset.baseURL && asset.baseURL !== '/') {
      addDevAppRoute('', joinURL(nitroBaseURL, asset.baseURL, ':path+'))
    }
  }
  for (const route of Object.keys(devProxy)) {
    addDevAppRoute('', route)
  }
  const nitro = {
    options: { baseURL: nitroBaseURL },
    routing: {
      hasRoute: (method: string, url: string) => {
        const pathname = new URL(withBase(url, nitroBaseURL), 'http://localhost').pathname
        const match = findRoute(router, method, pathname)?.data ?? (method.toUpperCase() === 'HEAD' ? findRoute(router, 'GET', pathname)?.data : undefined)
        return [match ?? []].flat().some(handler => !CATCH_ALL_ROUTE_RE.test(handler!.route))
      },
      routeRules: { matchAll: (method: string, path: string) => findAllRoutes(rulesRouter, method, path).map(route => route.data) },
    },
  } as unknown as Nitro
  const nuxt = {
    options: {
      app: { baseURL },
      experimental: { runtimeBaseURL },
      devServer: { cors },
    },
  } as unknown as Nuxt

  const nitroMiddleware = (stage: 'pre' | 'post'): Connect.NextHandleFunction => async (req, res, next) => {
    const pathname = new URL(req.url!, 'http://localhost').pathname
    if (!(pathname in nitroResponses) || (stage === 'pre' && pathname.endsWith('.js'))) {
      return next()
    }
    const request = Object.assign(new Request(new URL(req.url!, 'http://localhost')), { runtime: { name: 'node', node: { req, res } } })
    const response = await environments.nitro.dispatchFetch(request)
    res.statusCode = response.status
    for (const [name, value] of response.headers) {
      res.setHeader(name, value)
    }
    res.end(await response.text())
  }
  const nitroPlugin: VitePlugin = {
    name: 'nitro:main',
    configureServer (server) {
      server.middlewares.use(nitroMiddleware('pre'))
      return () => { server.middlewares.use(nitroMiddleware('post')) }
    },
  }

  const laterPlugin: VitePlugin = {
    name: 'later',
    configureServer: {
      order: 'pre',
      handler (server) {
        server.middlewares.use((_req, res, next) => {
          laterMiddleware?.(res)
          next()
        })
      },
    },
  }
  const plugins = [...ViteCorsPlugin(nuxt, nitro, [nitroPlugin], token), laterPlugin]
  const hooks = plugins.flatMap(plugin => plugin.configureServer ? [plugin.configureServer] : [])
  const sorted = [...hooks.filter(hook => typeof hook === 'object' && hook.order === 'pre'), ...hooks.filter(hook => typeof hook !== 'object' || hook.order !== 'pre')]
  const postHooks = sorted.map(hook => (typeof hook === 'function' ? hook : hook.handler).call({} as never, server))
  stack.push((req, res, next) => new URL(req.url!, 'http://localhost').pathname in nitroResponses ? next() : res.end('vite'))
  for (const hook of postHooks) {
    if (typeof hook === 'function') { hook() }
  }

  return async (url: string, method = 'OPTIONS') => {
    const req = new IncomingMessage(new Socket())
    const headers = method === 'OPTIONS' ? { origin, 'access-control-request-method': 'GET' } : { origin }
    Object.assign(req, { method, url, headers })
    const res = new ServerResponse(req)
    let body: string | undefined
    let passedOn = false
    let error: unknown
    let resolveEnded!: () => void
    const ended = new Promise<void>((resolve) => {
      resolveEnded = resolve
      const end = res.end.bind(res)
      res.end = ((chunk?: unknown) => {
        body = typeof chunk === 'string' ? chunk : undefined
        resolve()
        return end()
      }) as typeof res.end
    })
    const run = (index: number) => {
      if (index > 1) { passedOn = true }
      stack[index]!(req as Connect.IncomingMessage, res, (err?: unknown) => {
        if (err) {
          error = err
          resolveEnded()
          return
        }
        run(index + 1)
      })
    }
    run(0)
    await ended
    return { passedOn, body, error, status: res.statusCode, allowOrigin: res.getHeader('access-control-allow-origin'), marker: res.getHeader('x-nuxt-dev-assets-404') }
  }
}

describe('dev server cors for vite routes', () => {
  it.each(['/', '/app/'])('responds to a preflight to the vite base under the %s base url', async (baseURL) => {
    const preflight = setup({ baseURL })
    expect(await preflight(`${baseURL}_nuxt/entry.js`)).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it.each(['/', '/app/'])('leaves a preflight to a nitro route under the vite base to nitro under the %s base url', async (baseURL) => {
    const preflight = setup({ baseURL, routes: [{ route: '/_nuxt/nitro-route' }] })
    expect(await preflight(`${baseURL}_nuxt/nitro-route`)).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it('leaves a preflight to a nitro route under a runtime base url to nitro', async () => {
    const preflight = setup({ baseURL: '/app/', runtimeBaseURL: true, routes: [{ route: '/_nuxt/nitro-route' }] })
    expect(await preflight('/app/_nuxt/nitro-route')).toMatchObject({ passedOn: true, allowOrigin: undefined })
    expect(await preflight('/app/_nuxt/entry.js')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it.each(['/', '/app/'])('sets the cors headers on a percent-encoded path to a vite route under the %s base url', async (baseURL) => {
    const request = setup({ baseURL, routes: [{ route: '/_nuxt/nitro-route' }] })
    expect(await request(`${baseURL}_nuxt/%65ntry.js`)).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it('leaves a preflight to a percent-encoded nitro route under the vite base to nitro', async () => {
    const request = setup({ routes: [{ route: '/_nuxt/nitro-route' }] })
    expect(await request('/_nuxt/%6Eitro-route')).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it('leaves a request to a nitro route with a non-ASCII name to nitro', async () => {
    const request = setup({ routes: [{ route: '/_nuxt/café', key: '/_nuxt/caf%C3%A9' }] })
    expect(await request('/_nuxt/caf%C3%A9')).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it('does not read an encoded slash as a segment of a nitro route', async () => {
    const request = setup({ routes: [{ route: '/_nuxt/nitro/route' }] })
    expect(await request('/_nuxt/nitro%2Froute')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it('does not decode an encoded percent twice when matching nitro routes', async () => {
    const request = setup({ routes: [{ route: '/_nuxt/a%25b' }] })
    expect(await request('/_nuxt/a%25b')).toMatchObject({ passedOn: true, allowOrigin: undefined })
    expect(await request('/_nuxt/a%2525b')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it.each(['/_nuxt/x/../nitro-route', '/_nuxt/%2e%2e/_nuxt/nitro-route', '/_nuxt/./nitro-route'])('leaves a preflight to a nitro route with dot segments in %s to nitro', async (url) => {
    const preflight = setup({ routes: [{ route: '/_nuxt/nitro-route' }] })
    expect(await preflight(url)).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it.each([
    ['/_nuxt/redirected', { redirect: { to: '/api/hello' } }],
    ['/_nuxt/proxied', { proxy: { to: '/api/hello' } }],
  ])('leaves a preflight to the route rule on %s to nitro', async (route, rule) => {
    const preflight = setup({ routeRules: { [route]: rule, '/_nuxt/**': { headers: { 'x-rule': '1' } } } })
    expect(await preflight(route)).toMatchObject({ passedOn: true, allowOrigin: undefined })
    expect(await preflight('/_nuxt/entry.js')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it('leaves a preflight to public assets nitro serves under the vite base to nitro', async () => {
    const preflight = setup({ publicAssets: [{ baseURL: '/_nuxt/public-assets' }, { baseURL: '/_nuxt/fallthrough', fallthrough: true }] })
    expect(await preflight('/_nuxt/public-assets/public.svg')).toMatchObject({ passedOn: true, allowOrigin: undefined })
    expect(await preflight('/_nuxt/fallthrough/public.svg')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it.each(['/', '/app/'])('removes the cors headers from a response of nitro under the %s base url', async (baseURL) => {
    const request = setup({ baseURL, nitroResponses: { [`${baseURL}_nuxt/nitro-route`]: () => new Response('nitro') } })
    expect(await request(`${baseURL}_nuxt/nitro-route`, 'GET')).toMatchObject({ body: 'nitro', allowOrigin: undefined })
    expect(await request(`${baseURL}_nuxt/entry.js`, 'GET')).toMatchObject({ body: 'vite', allowOrigin: origin })
  })

  it('removes the cors headers from a response of nitro after vite passes the request on', async () => {
    const request = setup({ nitroResponses: { '/_nuxt/server-asset.js': () => new Response('nitro') } })
    expect(await request('/_nuxt/server-asset.js', 'GET')).toMatchObject({ body: 'nitro', allowOrigin: undefined })
  })

  it('restores the CORS headers an earlier middleware set on a request vite passes on', async () => {
    const request = setup({
      responseHeaders: { 'access-control-allow-origin': '*' },
      nitroResponses: {
        '/_nuxt/nitro-route': () => new Response('nitro'),
        '/_nuxt/server-asset.js': () => new Response('nitro'),
        '/_nuxt/missing.js': () => new Response('Not Found', { status: 404, headers: { 'x-nuxt-dev-assets-404': token } }),
      },
    })
    expect(await request('/_nuxt/nitro-route', 'GET')).toMatchObject({ passedOn: true, body: 'nitro', allowOrigin: '*' })
    expect(await request('/_nuxt/server-asset.js', 'GET')).toMatchObject({ passedOn: true, body: 'nitro', allowOrigin: '*' })
    expect(await request('/_nuxt/missing.js', 'GET')).toMatchObject({ status: 404, allowOrigin: origin })
    expect(await request('/_nuxt/entry.js', 'GET')).toMatchObject({ body: 'vite', allowOrigin: origin })
  })

  it.each([
    ['replaced', (res: ServerResponse) => res.setHeader('access-control-allow-origin', 'http://later.test'), 'http://later.test'],
    ['removed', (res: ServerResponse) => res.removeHeader('access-control-allow-origin'), undefined],
  ] as const)('keeps a CORS header a later middleware %s on a request vite passes on', async (_, laterMiddleware, allowOrigin) => {
    const request = setup({
      responseHeaders: { 'access-control-allow-origin': '*' },
      laterMiddleware,
      nitroResponses: {
        '/_nuxt/nitro-route': () => new Response('nitro'),
        '/_nuxt/server-asset.js': () => new Response('nitro'),
      },
    })
    expect(await request('/_nuxt/nitro-route', 'GET')).toMatchObject({ body: 'nitro', allowOrigin })
    expect(await request('/_nuxt/server-asset.js', 'GET')).toMatchObject({ body: 'nitro', allowOrigin })
  })

  it('does not put back a CORS header a later middleware removed on the marked missing asset response', async () => {
    const request = setup({
      laterMiddleware: res => res.removeHeader('access-control-allow-origin'),
      nitroResponses: { '/_nuxt/missing.js': () => new Response('Not Found', { status: 404, headers: { 'x-nuxt-dev-assets-404': token } }) },
    })
    expect(await request('/_nuxt/missing.js', 'GET')).toMatchObject({ status: 404, allowOrigin: undefined })
  })

  it('keeps a CORS header the nitro environment replaced on the marked missing asset response', async () => {
    const request = setup({
      nitroResponses: {
        '/_nuxt/missing.js': (res) => {
          res.setHeader('access-control-allow-origin', 'http://later.test')
          return new Response('Not Found', { status: 404, headers: { 'x-nuxt-dev-assets-404': token } })
        },
      },
    })
    expect(await request('/_nuxt/missing.js', 'GET')).toMatchObject({ status: 404, allowOrigin: 'http://later.test' })
  })

  it('keeps the cors headers on the missing asset response', async () => {
    const request = setup({
      nitroResponses: {
        '/_nuxt/missing.js': () => new Response('Not Found', { status: 404, headers: { 'x-nuxt-dev-assets-404': token } }),
        '/_nuxt/marked.js': () => new Response('marked', { headers: { 'x-nuxt-dev-assets-404': '1' } }),
      },
    })
    expect(await request('/_nuxt/missing.js', 'GET')).toMatchObject({ status: 404, allowOrigin: origin, marker: undefined })
    expect(await request('/_nuxt/marked.js', 'GET')).toMatchObject({ body: 'marked', allowOrigin: undefined, marker: undefined })
  })

  it('forwards errors thrown by the CORS origin callback to next', async () => {
    const failure = new Error('invalid origin')
    const request = setup({
      cors: { origin: () => { throw failure } },
    })
    expect(await request('/_nuxt/entry.js', 'GET')).toMatchObject({ error: failure })
  })
})
