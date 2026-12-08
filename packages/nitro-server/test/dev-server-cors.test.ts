import { withBase } from 'ufo'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { addRoute, createRouter, findRoute } from 'rou3'
import type { RouterContext } from 'rou3'
import type { Nitro } from 'nitro/types'
import type { Nuxt } from '@nuxt/schema'
import type { Connect, ViteDevServer } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import { ViteCorsPlugin } from '../src/vite.ts'

const origin = 'http://allowed.test'

interface SetupOptions {
  baseURL?: string
  /** `key` is the route as it is registered, which Nitro keeps percent-encoded. */
  routes?: Array<{ route: string, method?: string, key?: string }>
}

function setup ({ baseURL = '/', routes = [] }: SetupOptions = {}) {
  let middleware: Connect.NextHandleFunction | undefined
  const server = {
    config: { base: `${baseURL}_nuxt/`, server: {} },
    middlewares: { stack: [], use: (fn: Connect.NextHandleFunction) => { middleware = fn } },
  } as unknown as ViteDevServer

  const router: RouterContext<{ route: string, handler: string }> = createRouter()
  for (const { route, method, key } of routes) {
    addRoute(router, method ?? 'GET', withBase(key ?? route, baseURL), { route, handler: 'route.ts' })
  }
  const nitro = {
    options: { baseURL, devHandlers: [], devProxy: {} },
    routing: { routes: { match: (method: string, path: string) => findRoute(router, method, path)?.data } },
  } as unknown as Nitro
  const nuxt = { options: { devServer: { cors: { origin: [origin] } } } } as unknown as Nuxt

  const plugin = ViteCorsPlugin(nuxt, nitro)
  ;(plugin.configureServer as { handler: (server: ViteDevServer) => void }).handler(server)

  return (url: string, method = 'OPTIONS') => {
    const req = new IncomingMessage(new Socket())
    const headers = method === 'OPTIONS' ? { origin, 'access-control-request-method': 'GET' } : { origin }
    Object.assign(req, { method, url, headers })
    const res = new ServerResponse(req)
    const next = vi.fn()
    middleware!(req, res, next)
    return { passedOn: next.mock.calls.length > 0, status: res.statusCode, allowOrigin: res.getHeader('access-control-allow-origin') }
  }
}

describe('dev server cors for vite routes', () => {
  it.each(['/', '/app/'])('responds to a preflight to the vite base under the %s base url', (baseURL) => {
    const preflight = setup({ baseURL })
    expect(preflight(`${baseURL}_nuxt/entry.js`)).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it.each(['/', '/app/'])('leaves a preflight to a nitro route under the vite base to nitro under the %s base url', (baseURL) => {
    const preflight = setup({ baseURL, routes: [{ route: '/_nuxt/nitro-route' }] })
    expect(preflight(`${baseURL}_nuxt/nitro-route`)).toMatchObject({ passedOn: true })
  })

  it.each(['/', '/app/'])('sets the cors headers on a percent-encoded path to a vite route under the %s base url', (baseURL) => {
    const request = setup({ baseURL, routes: [{ route: '/_nuxt/nitro-route' }] })
    expect(request(`${baseURL}_nuxt/%65ntry.js`)).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it.each(['OPTIONS', 'GET'])('leaves %s requests to a percent-encoded nitro route under the vite base to nitro', (method) => {
    const request = setup({ routes: [{ route: '/_nuxt/nitro-route' }] })
    expect(request('/_nuxt/%6Eitro-route', method)).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it('leaves a request to a nitro route with a non-ASCII name to nitro', () => {
    const request = setup({ routes: [{ route: '/_nuxt/café', key: '/_nuxt/caf%C3%A9' }] })
    expect(request('/_nuxt/caf%C3%A9')).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it('does not read an encoded slash as a segment of a nitro route', () => {
    const request = setup({ routes: [{ route: '/_nuxt/nitro/route' }] })
    expect(request('/_nuxt/nitro%2Froute')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })

  it('does not decode an encoded percent twice when matching nitro routes', () => {
    const request = setup({ routes: [{ route: '/_nuxt/a%25b' }] })
    expect(request('/_nuxt/a%25b')).toMatchObject({ passedOn: true, allowOrigin: undefined })
    expect(request('/_nuxt/a%2525b')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })
})
