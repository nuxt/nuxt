import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import type { H3Event } from 'h3'

import { markRenderedErrorPage } from '../src/runtime/utils/error-page.ts'

vi.mock('../src/runtime/utils/route-rules', () => ({
  getRouteRules: (event: H3Event) => event.context.rules,
}))

const { setErrorPageCacheControl } = await import('../src/runtime/utils/cache-control.ts')

function respond (status: number, cacheControl: string | null, ruleHeaders: Record<string, string> | undefined, errorPage: boolean, mark = markRenderedErrorPage) {
  const req = new IncomingMessage(new Socket())
  const res = new ServerResponse(req)
  if (cacheControl) {
    res.setHeader('cache-control', cacheControl)
  }
  const event = createEvent(req, res)
  event.context.rules = { headers: ruleHeaders }
  if (errorPage) {
    mark(event.context)
  }
  setErrorPageCacheControl(event, status)
  return res.getHeader('cache-control') ?? null
}

describe('error page cache-control', () => {
  it('replaces the cache-control of a route rule on an error page the renderer rendered', () => {
    expect(respond(404, 'public, max-age=60', { 'cache-control': 'public, max-age=60' }, true)).toBe('no-cache')
    expect(respond(500, 'public, max-age=60', { 'Cache-Control': 'public, max-age=60' }, true)).toBe('no-cache')
    expect(respond(404, 'public, max-age=60', { 'cache-control': ' public, max-age=60 ' }, true)).toBe('no-cache')
  })

  it('sends an error page the renderer rendered outside a route rule with no-cache', () => {
    expect(respond(404, null, undefined, true)).toBe('no-cache')
  })

  it('recognises an error page marked through another copy of the module', async () => {
    vi.resetModules()
    const copy = await import('../src/runtime/utils/error-page.ts')

    expect(copy.markRenderedErrorPage).not.toBe(markRenderedErrorPage)
    expect(respond(404, 'public, max-age=60', { 'cache-control': 'public, max-age=60' }, true, copy.markRenderedErrorPage)).toBe('no-cache')
  })

  it('keeps the cache-control of a route rule on an error response a handler returns', () => {
    expect(respond(404, 'public, max-age=60', { 'cache-control': 'public, max-age=60' }, false)).toBe('public, max-age=60')
  })

  it('keeps the cache-control of a response that is not an error', () => {
    expect(respond(200, 'public, max-age=60', { 'cache-control': 'public, max-age=60' }, true)).toBe('public, max-age=60')
  })

  it('keeps a cache-control that does not come from a route rule', () => {
    expect(respond(404, 'no-store', { 'cache-control': 'public, max-age=60' }, true)).toBe('no-store')
    expect(respond(404, 'public, max-age=60', { 'x-other': '1' }, true)).toBe('public, max-age=60')
    expect(respond(404, 'public, max-age=60', undefined, true)).toBe('public, max-age=60')
  })

  it.each(['no-store', 'private, max-age=60', 'no-cache', 'public, no-cache', 'max-age=0, must-revalidate', 'max-age=0, proxy-revalidate', 'public, s-maxage=0', 'no-store, must-understand, private', 'no-store,,', ',no-store', 'no-store, ,private', 'no-store, no-cache="set-cookie,authorization"'])('keeps the route rule cache-control %s on an error page the renderer rendered', (rule) => {
    expect(respond(404, rule, { 'cache-control': rule }, true)).toBe(rule)
  })

  it.each(['public, max-age=60', 'max-age=0', 'max-age=0, s-maxage=60, must-revalidate', 'no-cache, stale-if-error=60', 's-maxage=0, stale-while-revalidate=60', 'no-cache="set-cookie", max-age=60', 'private="set-cookie", max-age=60', 'private="set-cookie,,authorization", max-age=60', 'no-store, must-understand, public, max-age=60', 'no-store,, must-understand', 'no-store private', 'no-store, =private', 'no-store, "private"', ',,'])('replaces the route rule cache-control %s on an error page the renderer rendered', (rule) => {
    expect(respond(404, rule, { 'cache-control': rule }, true)).toBe('no-cache')
  })
})
