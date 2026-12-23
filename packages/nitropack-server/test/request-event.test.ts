import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { describe, expect, it } from 'vitest'
import { createEvent, getHeader, setResponseHeader } from 'h3'
import type { H3Event } from 'h3'
import { appEvent } from 'nuxt/internal/renderer/runtime'

import { toRequestEvent } from '../src/runtime/utils/event.ts'

function createH3Event (path = '/page?q=1') {
  const req = new IncomingMessage(new Socket())
  req.method = 'GET'
  req.url = path
  req.headers = { 'host': 'localhost', 'x-test': 'yes' }
  const res = new ServerResponse(req)
  return { event: createEvent(req, res), req, res }
}

describe('toRequestEvent', () => {
  it('does not share the prerender hints of the fetching request', () => {
    const event = {
      path: '/',
      context: {},
      node: { req: { __unenv__: { nuxt: { prerenderRoutes: ['/__nuxt_island/Island_abc.json'] } } } },
    } as unknown as H3Event
    toRequestEvent(event)
    expect(event.context.nuxt?.prerenderRoutes).toBeUndefined()
  })

  it('carries the error rendering flag and the error cause over from the fetching request', () => {
    const cause = { message: 'root cause' }
    const event = {
      path: '/__nuxt_error',
      context: {},
      node: { req: { __unenv__: { nuxt: { '~rendering-error': true, '~error-cause': cause } } } },
    } as unknown as H3Event
    toRequestEvent(event)
    expect(event.context.nuxt).toEqual({ '~rendering-error': true, '~error-cause': cause })
  })

  it('passes the application a web-shaped event that h3 v1 helpers accept', () => {
    const { event, req, res } = createH3Event()
    const app = appEvent(toRequestEvent(event))

    expect(app).not.toBe(event)
    expect(appEvent(toRequestEvent(event))).toBe(app)

    expect(app.req).toBeInstanceOf(Request)
    expect(app.req.headers.get('x-test')).toBe('yes')
    expect(app.url.pathname).toBe('/page')
    app.res.headers.set('x-web', '1')
    expect(res.getHeader('x-web')).toBe('1')

    expect(app.node.req).toBe(req)
    expect(app.node.res).toBe(res)
    expect(getHeader(app, 'x-test')).toBe('yes')
    setResponseHeader(app, 'x-h3', '2')
    expect(app.res.headers.get('x-h3')).toBe('2')
    expect(app.context).toBe(event.context)
  })

  it('does not expose node response methods on `res`', () => {
    const { event, res } = createH3Event()
    const app = appEvent(toRequestEvent(event)) as unknown as { res: Record<string, any> }

    expect(() => app.res.setHeader('x', '1')).toThrow(TypeError)
    app.res.statusCode = 404
    expect(res.statusCode).toBe(200)
  })

  it('forwards node response members on `res` with `nodeResponse`', () => {
    const { event, req, res } = createH3Event()
    const requestEvent = toRequestEvent(event, { nodeResponse: true })
    const app = appEvent(requestEvent) as unknown as { res: Record<string, any>, node: H3Event['node'] }

    ;(requestEvent.res as unknown as Record<string, any>).setHeader('x-renderer', '1')
    expect(res.getHeader('x-renderer')).toBe('1')

    app.res.setHeader('x', '1')
    expect(res.getHeader('x')).toBe('1')
    app.res.statusCode = 418
    expect(res.statusCode).toBe(418)
    expect(app.res.statusCode).toBe(418)
    expect(app.res.status).toBe(418)
    app.res.status = 201
    expect(res.statusCode).toBe(201)
    expect('writeHead' in app.res).toBe(true)

    app.res.headers.set('x-web', '2')
    expect(res.getHeader('x-web')).toBe('2')
    expect(app.res.headers.get('x')).toBe('1')
    expect((app as unknown as { req: unknown }).req).toBeInstanceOf(Request)
    expect(app.node.req).toBe(req)
    expect(app.node.res).toBe(res)
  })

  it('follows the path the renderer rewrites the request to', () => {
    const { event } = createH3Event('/page/_payload.json')
    const rendererEvent = toRequestEvent(event)
    const app = appEvent(rendererEvent)
    expect(app.url.pathname).toBe('/page/_payload.json')
    rendererEvent.url = new URL('http://localhost/page')
    expect(app.url.pathname).toBe('/page')
    expect(event.path).toBe('/page')
  })
})
