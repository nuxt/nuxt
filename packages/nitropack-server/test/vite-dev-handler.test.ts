import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import type { Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'
import type { Connect, ViteDevServer } from 'vite'
import { describe, expect, it, vi } from 'vitest'
import { applyDevServerCors } from '../src/vite/dev-handler.ts'

const origin = 'http://allowed.test'

function setup ({ baseURL, handlers = [], devHandlers = [], devProxy = {} }: { baseURL: string, handlers?: Array<{ route: string, handler: string }>, devHandlers?: Array<{ route?: string, handler: string }>, devProxy?: Record<string, string> }) {
  let middleware: Connect.NextHandleFunction | undefined
  const server = {
    config: { base: `${baseURL}_nuxt/`, server: {} },
    middlewares: { stack: [], use: (fn: Connect.NextHandleFunction) => { middleware = fn } },
  } as unknown as ViteDevServer
  const nitro = {
    hooks: { hook: () => {} },
    scannedHandlers: [],
    options: { baseURL, handlers, devHandlers, devProxy },
  } as unknown as Nitro
  const nuxt = { options: { devServer: { cors: { origin: [origin] } } } } as unknown as Nuxt
  applyDevServerCors(nuxt, nitro, server, () => false)

  return (url: string, method = 'OPTIONS') => {
    const req = new IncomingMessage(new Socket())
    const headers = method === 'OPTIONS' ? { origin, 'access-control-request-method': 'GET' } : { origin }
    Object.assign(req, { method, url, originalUrl: url, headers })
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
    const preflight = setup({ baseURL, handlers: [{ route: '/_nuxt/nitro-route', handler: 'route.ts' }] })
    expect(preflight(`${baseURL}_nuxt/nitro-route`)).toMatchObject({ passedOn: true })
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
  ])('leaves %s requests to the percent-encoded nitro route path %s to nitro', (method, path) => {
    const request = setup({ baseURL: '/', handlers: [{ route: '/_nuxt/nitro-route', handler: 'route.ts' }] })
    expect(request(path, method)).toMatchObject({ passedOn: true, allowOrigin: undefined })
  })

  it('leaves a preflight to a dev handler mounted under the vite base to nitro', () => {
    const preflight = setup({ baseURL: '/app/', devHandlers: [{ route: '/app/_nuxt/dev-route', handler: 'dev.ts' }] })
    expect(preflight('/app/_nuxt/dev-route')).toMatchObject({ passedOn: true })
  })

  it.each(['/_nuxt/dev-route/child', '/_nuxt/dev-proxy/child'])('leaves a preflight to %s, under a dev mount, to nitro', (path) => {
    const preflight = setup({ baseURL: '/', devHandlers: [{ route: '/_nuxt/dev-route', handler: 'dev.ts' }], devProxy: { '/_nuxt/dev-proxy/': 'http://127.0.0.1:9' } })
    expect(preflight(path)).toMatchObject({ passedOn: true })
  })

  it.each([undefined, '/', '/app/'])('responds to a preflight to the vite base with a dev handler mounted at %s', (route) => {
    const preflight = setup({ baseURL: '/app/', devHandlers: [{ route, handler: 'dev.ts' }], devProxy: { '/app': 'http://127.0.0.1:9' } })
    expect(preflight('/app/_nuxt/entry.js')).toMatchObject({ passedOn: false, status: 204, allowOrigin: origin })
  })
})
