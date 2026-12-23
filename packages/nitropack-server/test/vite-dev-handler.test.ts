import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import type { Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'
import type { Connect, ViteDevServer } from 'vite'
import { createEvent } from 'h3'
import { describe, expect, it } from 'vitest'
import { captureConsole } from '../../../test/capture-console.ts'
import { applyDevServerCors, createViteDevHandler } from '../src/vite/dev-handler.ts'

const origin = 'http://allowed.test'
const devAssets404Token = 'dev-assets-404-token'

function setup ({ baseURL, handlers = [], devHandlers = [], devProxy = {}, publicAssets = [], serves = () => false, responseHeaders = {}, laterMiddleware, routeRules = {} }: { baseURL: string, handlers?: Array<{ route: string, handler: string, method?: string }>, devHandlers?: Array<{ route?: string, handler: string }>, devProxy?: Record<string, string>, publicAssets?: Array<{ baseURL: string, fallthrough: boolean }>, serves?: (url: string) => boolean, responseHeaders?: Record<string, string>, laterMiddleware?: (res: ServerResponse) => void, routeRules?: Record<string, Record<string, unknown>> }) {
  let middleware: Connect.NextHandleFunction | undefined
  const server = {
    config: { base: `${baseURL}_nuxt/`, server: {} },
    middlewares: {
      stack: [],
      use: (fn: Connect.NextHandleFunction) => { middleware = fn },
      handle: (req: Connect.IncomingMessage, res: ServerResponse, out: Connect.NextFunction) => {
        for (const [name, value] of Object.entries(responseHeaders)) {
          res.setHeader(name, value)
        }
        return middleware!(req, res, () => {
          laterMiddleware?.(res)
          return serves(req.url!) ? res.end() : out()
        })
      },
    },
  } as unknown as ViteDevServer
  const viteDevHandler = createViteDevHandler(server, devAssets404Token)
  const nitro = {
    hooks: { hook: () => {} },
    scannedHandlers: [],
    options: { baseURL, handlers, devHandlers, devProxy, publicAssets, routeRules, runtimeConfig: {} },
  } as unknown as Nitro
  const nuxt = { options: { devServer: { cors: { origin: [origin] } }, router: { options: {} } } } as unknown as Nuxt
  applyDevServerCors(nuxt, nitro, server, () => false)

  return async (url: string, method = 'OPTIONS') => {
    const logs = captureConsole()
    try {
      const req = new IncomingMessage(new Socket())
      const headers = method === 'OPTIONS' ? { origin, 'access-control-request-method': 'GET' } : { origin }
      Object.assign(req, { method, url, originalUrl: url, headers })
      const res = new ServerResponse(req)
      const ended = new Promise<false>((resolve) => {
        const end = res.end.bind(res)
        res.end = ((...args: Parameters<typeof end>) => {
          resolve(false)
          return end(...args)
        }) as typeof res.end
      })
      const passedOn = await Promise.race([Promise.resolve(viteDevHandler(createEvent(req, res))).then(() => true), ended])
      logs.expectOnly([/^\[h3\] Please prefer using `message`/])
      return { passedOn, status: res.statusCode, allowOrigin: res.getHeader('access-control-allow-origin'), res }
    } finally {
      logs.restore()
    }
  }
}

describe('dev server cors for vite routes', () => {
  it.each(['/', '/app/'])('responds to a preflight to the vite base under the %s base url', async (baseURL) => {
    const preflight = setup({ baseURL })
    expect(await preflight(`${baseURL}_nuxt/entry.js`)).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it.each(['/', '/app/'])('leaves a preflight to a nitro route under the vite base to nitro under the %s base url', async (baseURL) => {
    const preflight = setup({ baseURL, handlers: [{ route: '/_nuxt/nitro-route', handler: 'route.ts' }] })
    expect(await preflight(`${baseURL}_nuxt/nitro-route`)).toMatchObject({ passedOn: true })
  })

  it.each([
    ['GET', true],
    ['OPTIONS', true],
    ['POST', false],
  ])('leaves a preflight for a GET request to a %s nitro route to nitro only when nitro routes either method (%s)', async (method, passedOn) => {
    const preflight = setup({ baseURL: '/', handlers: [{ route: '/_nuxt/nitro-route', method, handler: 'route.ts' }] })
    expect(await preflight('/_nuxt/nitro-route')).toMatchObject({ passedOn, allowOrigin: passedOn ? undefined : origin })
  })

  it.each([
    ['OPTIONS', '/_nuxt/%6Eitro-route'],
    ['GET', '/_nuxt/%6Eitro-route'],
    ['OPTIONS', '/_nuxt/nitro-route%3Fignored'],
    ['GET', '/_nuxt/nitro-route%3Fignored'],
    ...['%0A', '%0D', '%E2%80%A8', '%E2%80%A9'].flatMap(terminator => [
      ['OPTIONS', `/_nuxt/nitro-route%3F${terminator}ignored`],
      ['GET', `/_nuxt/nitro-route%3F${terminator}ignored`],
    ]),
  ])('leaves %s requests to the percent-encoded nitro route path %s to nitro', async (method, path) => {
    const request = setup({ baseURL: '/', handlers: [{ route: '/_nuxt/nitro-route', handler: 'route.ts' }] })
    expect(await request(path, method)).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it.each(['/app/_nuxt/%6Eitro-route', '/app/_nuxt/nitro-route%3Fignored', '/app/_nuxt/nitro-route%3F%0Aignored', '/app/_nuxt/nitro%2Droute'])('leaves a preflight to the percent-encoded nitro route path %s under the /app/ base url to nitro', async (path) => {
    const preflight = setup({ baseURL: '/app/', handlers: [{ route: '/_nuxt/nitro-route', handler: 'route.ts' }] })
    expect(await preflight(path)).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it.each([
    ['/_nuxt/files/:name.json', '/_nuxt/files/anything'],
    ['/_nuxt/digits/:id(\\d+)', '/_nuxt/digits/ab'],
  ])('leaves a preflight to %s, matched as h3 matches it, to nitro for %s', async (route, path) => {
    const preflight = setup({ baseURL: '/', handlers: [{ route, handler: 'route.ts' }] })
    expect(await preflight(path)).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it.each(['/', '/app/'].flatMap(baseURL => ['_nuxt/redirected', '_nuxt/%72edirected', '_nuxt/proxied', '_nuxt/%70roxied', '_nuxt/PROXIED', '_nuxt/proxied%3Fignored'].map(path => [baseURL, path])))('leaves a preflight to a proxy or redirect route rule to nitro under the %s base url for %s', async (baseURL, path) => {
    const preflight = setup({ baseURL, routeRules: { '/_nuxt/redirected': { redirect: { to: '/api/hello' } }, '/_nuxt/proxied': { proxy: { to: '/api/hello' } } } })
    expect(await preflight(`${baseURL}${path}`)).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it.each(['/_nuxt/forwarded/../other', '/_nuxt/forwarded%2Fother', '/_nuxt/other/../forwarded/x'])('leaves a preflight to a wildcard proxy route rule to nitro for %s', async (path) => {
    const preflight = setup({ baseURL: '/', routeRules: { '/_nuxt/forwarded/**': { proxy: { to: '/api/**' } } } })
    expect(await preflight(path)).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it('responds to a preflight to a path with only other route rules', async () => {
    const preflight = setup({ baseURL: '/', routeRules: { '/_nuxt/headers': { headers: { 'x-test': '1' } } } })
    expect(await preflight('/_nuxt/headers')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it.each([[false, true], [true, false]])('leaves a preflight to a public asset under the vite base to nitro unless it falls through (fallthrough: %s)', async (fallthrough, passedOn) => {
    const preflight = setup({ baseURL: '/app/', publicAssets: [{ baseURL: '/_nuxt/public-assets', fallthrough }] })
    expect(await preflight('/app/_nuxt/public-assets/file.svg')).toMatchObject({ passedOn })
  })

  it('leaves a preflight to a dev handler mounted under the vite base to nitro', async () => {
    const preflight = setup({ baseURL: '/app/', devHandlers: [{ route: '/app/_nuxt/dev-route', handler: 'dev.ts' }] })
    expect(await preflight('/app/_nuxt/dev-route')).toMatchObject({ passedOn: true })
  })

  it.each(['/_nuxt/dev-route/child', '/_nuxt/dev-proxy/child'])('leaves a preflight to %s, under a dev mount, to nitro', async (path) => {
    const preflight = setup({ baseURL: '/', devHandlers: [{ route: '/_nuxt/dev-route', handler: 'dev.ts' }], devProxy: { '/_nuxt/dev-proxy/': 'http://127.0.0.1:9' } })
    expect(await preflight(path)).toMatchObject({ passedOn: true })
  })

  it.each([undefined, '/', '/app/'])('responds to a preflight to the vite base with a dev handler mounted at %s', async (route) => {
    const preflight = setup({ baseURL: '/app/', devHandlers: [{ route, handler: 'dev.ts' }], devProxy: { '/app': 'http://127.0.0.1:9' } })
    expect(await preflight('/app/_nuxt/entry.js')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it.each(['/', '/app/'])('sets the CORS headers on a request to the vite base that vite serves under the %s base url', async (baseURL) => {
    const request = setup({ baseURL, serves: () => true })
    expect(await request(`${baseURL}_nuxt/entry.js`, 'GET')).toMatchObject({ passedOn: false, allowOrigin: origin })
  })

  it('restores the CORS headers an earlier middleware set on a request vite passes on', async () => {
    const request = setup({ baseURL: '/', handlers: [{ route: '/_nuxt/nitro-route', handler: 'route.ts' }], responseHeaders: { 'access-control-allow-origin': '*' } })
    expect(await request('/_nuxt/nitro-route', 'GET')).toMatchObject({ passedOn: true, allowOrigin: '*' })
  })

  it.each([
    ['replaced', (res: ServerResponse) => res.setHeader('access-control-allow-origin', 'http://later.test'), 'http://later.test'],
    ['removed', (res: ServerResponse) => res.removeHeader('access-control-allow-origin'), undefined],
  ] as const)('keeps a CORS header a later middleware %s on a request vite passes on', async (_, laterMiddleware, allowOrigin) => {
    const request = setup({ baseURL: '/', handlers: [{ route: '/_nuxt/nitro-route', handler: 'route.ts' }], responseHeaders: { 'access-control-allow-origin': '*' }, laterMiddleware })
    expect(await request('/_nuxt/nitro-route', 'GET')).toMatchObject({ passedOn: true, allowOrigin })
  })

  it('does not throw on a marked missing asset response whose CORS header a later middleware removed', async () => {
    const request = setup({ baseURL: '/', laterMiddleware: res => res.removeHeader('access-control-allow-origin') })
    const { res } = await request('/_nuxt/missing.js', 'GET')
    res.setHeader('x-nuxt-dev-assets-404', devAssets404Token)
    res.statusCode = 404
    expect(() => res.end()).not.toThrow()
    expect(res.getHeader('access-control-allow-origin')).toBeUndefined()
  })

  it('keeps a CORS header nitro set on a marked missing asset response', async () => {
    const request = setup({ baseURL: '/' })
    const { res } = await request('/_nuxt/missing.js', 'GET')
    res.setHeader('access-control-allow-origin', 'http://later.test')
    res.setHeader('x-nuxt-dev-assets-404', devAssets404Token)
    res.statusCode = 404
    res.end()
    expect(res.getHeader('access-control-allow-origin')).toBe('http://later.test')
  })

  it.each(['/', '/app/'])('removes the CORS headers from a request to the vite base that vite passes on under the %s base url', async (baseURL) => {
    const request = setup({ baseURL })
    expect(await request(`${baseURL}_nuxt/entry.js`, 'GET')).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it.each([[devAssets404Token, origin], ['1', undefined], [undefined, undefined]])('restores the CORS headers on a passed-on response only when the missing asset marker is the token (%s)', async (marker, allowOrigin) => {
    const request = setup({ baseURL: '/' })
    const { res } = await request('/_nuxt/missing.js', 'GET')
    if (marker) {
      res.setHeader('x-nuxt-dev-assets-404', marker)
    }
    res.statusCode = 404
    res.end()
    expect(res.getHeader('access-control-allow-origin')).toBe(allowOrigin)
    expect(res.hasHeader('x-nuxt-dev-assets-404')).toBe(false)
  })
})
