import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { addServerHandler, runWithNuxtContext } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'

import { meta } from '../src/index.ts'
import { compileServerHandlers, createDevServerHandlerMatcher, servedServerHandlers } from '../src/handlers.ts'
import { createRequestEvent } from '../src/runtime/event.ts'
import { callServerHandler } from '../src/runtime/handlers.ts'
import type { FindServerHandler } from '../src/runtime/handlers.ts'
import { createFetchHandler } from '../src/runtime/renderer.ts'
import type { MatchRouteRules, NuxtRenderer } from '../src/runtime/renderer.ts'
import { createServerHelpers } from '../src/runtime/server.ts'

const handlerFiles = {
  'hello.mjs': `export default event => ({ hello: 'world', params: event.context.params })`,
  'echo.post.mjs': `export default async event => new Response(await event.req.text(), { status: 201 })`,
  'params.mjs': `export default event => event.context.params`,
  'teapot.mjs': `export default event => event.url.pathname === '/teapot' ? new Response('short and stout', { status: 418 }) : undefined`,
  'missing.mjs': `export default () => new Response('not here', { status: 404 })`,
  'missing-stream.mjs': `export default () => new Response(new ReadableStream({ cancel () { globalThis.__cancelledBody = true } }), { status: 404 })`,
  'status.mjs': `export default event => { event.res.status = 202; event.res.headers.set('x-handler', 'from the handler'); return 'accepted' }`,
  'vary.mjs': `export default event => { event.res.headers.append('vary', 'cookie'); event.res.headers.set('cache-control', 'private'); if (event.url.search) { event[Symbol.for('nuxt:sessions')] = {} } return new Response('ok', { headers: { vary: 'origin', 'cache-control': 'no-cache' } }) }`,
  'throws.mjs': `export default () => { throw new Error('the handler failed') }`,
  'returns-error.mjs': `export default () => new Error('the handler failed')`,
  'lazy.mjs': `globalThis.__lazyHandlerLoads = (globalThis.__lazyHandlerLoads || 0) + 1\nexport default () => 'loaded'`,
  'capture.mjs': `export default event => { globalThis.__capturedEvent = event; return 'captured' }`,
  'aborts.mjs': `export default () => { globalThis.__abortRequest() }`,
}

let dir: string
let compiled = 0

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'vite-server-handlers-'))
  for (const [name, code] of Object.entries(handlerFiles)) {
    await writeFile(join(dir, name), code)
  }
})

afterAll(() => rm(dir, { recursive: true, force: true }))

const handler = (name: keyof typeof handlerFiles) => join(dir, name)

function createNuxt (options: Record<string, unknown> = {}): Nuxt {
  return {
    options: { dev: false, ssr: true, nitro: {}, serverHandlers: [], ...options },
    _serverBuilder: { name: 'vite', meta },
  } as unknown as Nuxt
}

function register (setup: () => void, options?: Record<string, unknown>): Nuxt {
  const nuxt = createNuxt(options)
  runWithNuxtContext(nuxt, setup)
  return nuxt
}

const renderPath: NuxtRenderer = { fetch: event => Promise.resolve(new Response(`rendered ${event.url.pathname}`)) }

async function serve (setup: () => void, { baseURL = '/', matchRouteRules = () => ({}), renderer = renderPath }: { baseURL?: string, matchRouteRules?: MatchRouteRules, renderer?: NuxtRenderer } = {}) {
  const file = join(dir, `server-handlers-${compiled++}.mjs`)
  await writeFile(file, compileServerHandlers(servedServerHandlers(register(setup))))
  const { default: findServerHandler } = await import(file) as { default: FindServerHandler }
  const fetch = createFetchHandler(renderer, matchRouteRules, baseURL, findServerHandler)
  return (path: string, init?: RequestInit) => fetch(new Request(new URL(path, 'http://localhost'), init))
}

describe('server handlers on the vite server', () => {
  it('responds with the handler registered for a route, and renders any other path', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/hello', handler: { nuxt: handler('hello.mjs') } })
    })

    const response = await fetch('/api/hello')
    expect(response.headers.get('content-type')).toBe('application/json;charset=UTF-8')
    expect(await response.json()).toEqual({ hello: 'world', params: {} })
    expect(await (await fetch('/api/hello/')).json()).toEqual({ hello: 'world', params: {} })
    expect(await (await fetch('/api/hello/world')).text()).toBe('rendered /api/hello/world')
    expect(await (await fetch('/api/hellos')).text()).toBe('rendered /api/hellos')
  })

  it('adds the `vary` and `cache-control` of a returned `Response` to those a session sets', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/vary', handler: { nuxt: handler('vary.mjs') } })
    })

    const response = await fetch('/api/vary?session')
    expect(response.status).toBe(200)
    expect(response.headers.get('vary')).toBe('origin, cookie')
    expect(response.headers.get('cache-control')).toBe('private, no-cache')
    expect((await fetch('/api/vary')).headers.get('cache-control')).toBe('private')
  })

  it('matches the method a handler is registered for, and every method for one registered without', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/echo', handler: { nuxt: handler('echo.post.mjs') } })
      addServerHandler({ route: '/api/put', method: 'put', handler: { nuxt: handler('hello.mjs') } })
      addServerHandler({ route: '/api/any', handler: { nuxt: handler('hello.mjs') } })
    })

    const echoed = await fetch('/api/echo', { method: 'POST', body: 'ping' })
    expect(echoed.status).toBe(201)
    expect(await echoed.text()).toBe('ping')
    expect(await (await fetch('/api/echo')).text()).toBe('rendered /api/echo')
    expect(await (await fetch('/api/put', { method: 'PUT' })).json()).toEqual({ hello: 'world', params: {} })
    expect(await (await fetch('/api/put')).text()).toBe('rendered /api/put')
    expect(await (await fetch('/api/any', { method: 'DELETE' })).json()).toEqual({ hello: 'world', params: {} })
  })

  it('reads a method suffix in a route as part of its path', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/thing.post', handler: { nuxt: handler('hello.mjs') } })
    })

    expect(await (await fetch('/api/thing.post')).json()).toEqual({ hello: 'world', params: {} })
    expect(await (await fetch('/api/thing', { method: 'POST' })).text()).toBe('rendered /api/thing')
  })

  it('responds to a HEAD request with the HEAD handler, or else the GET handler', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/hello', method: 'GET', handler: { nuxt: handler('hello.mjs') } })
      addServerHandler({ route: '/api/both', method: 'GET', handler: { nuxt: handler('hello.mjs') } })
      addServerHandler({ route: '/api/both', method: 'HEAD', handler: { nuxt: handler('status.mjs') } })
      addServerHandler({ route: '/**', handler: { nuxt: handler('missing.mjs') } })
    })

    const response = await fetch('/api/hello', { method: 'HEAD' })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json;charset=UTF-8')
    expect((await fetch('/api/both', { method: 'HEAD' })).status).toBe(202)
  })

  it('matches a route ending in `/**` at its base and below it, and passes the params on', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/files/**', handler: { nuxt: handler('params.mjs') } })
      addServerHandler({ route: '/api/items/:id', handler: { nuxt: handler('params.mjs') } })
    })

    expect(await (await fetch('/files')).json()).toEqual({})
    expect(await (await fetch('/files/')).json()).toEqual({})
    expect(await (await fetch('/files/a/b')).json()).toMatchObject({ _: 'a/b' })
    expect(await (await fetch('/filesystem')).text()).toBe('rendered /filesystem')
    expect(await (await fetch('/api/items/a%2Fb')).json()).toEqual({ id: 'a%2Fb' })
    expect(await (await fetch('/api/items')).text()).toBe('rendered /api/items')
  })

  it('renders a request the handlers registered for every path leave unanswered', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/**', handler: { nuxt: handler('teapot.mjs') } })
      addServerHandler({ route: '/**', handler: { nuxt: handler('missing.mjs') } })
    })

    const response = await fetch('/teapot')
    expect(response.status).toBe(418)
    expect(await response.text()).toBe('short and stout')
    expect(await (await fetch('/about')).text()).toBe('rendered /about')
  })

  it('cancels the body of a 404 response it passes on to the renderer', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/**', handler: { nuxt: handler('missing-stream.mjs') } })
    })

    expect(await (await fetch('/about')).text()).toBe('rendered /about')
    expect((globalThis as { __cancelledBody?: boolean }).__cancelledBody).toBe(true)
  })

  it('does not render a request aborted while a server handler runs', async () => {
    const controller = new AbortController()
    ;(globalThis as { __abortRequest?: () => void }).__abortRequest = () => controller.abort(new Error('timeout'))
    const renderer: NuxtRenderer = { fetch: vi.fn(() => Promise.resolve(new Response('rendered'))) }
    const fetch = await serve(() => {
      addServerHandler({ route: '/**', handler: { nuxt: handler('aborts.mjs') } })
    }, { renderer })

    await expect(fetch('/about', { signal: controller.signal })).rejects.toThrow('timeout')
    expect(renderer.fetch).not.toHaveBeenCalled()
  })

  it('serves the handlers under the base URL', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/hello', handler: { nuxt: handler('hello.mjs') } })
    }, { baseURL: '/app/' })

    expect(await (await fetch('/app/api/hello')).json()).toEqual({ hello: 'world', params: {} })
    expect(await (await fetch('/app/about')).text()).toBe('rendered /about')
    expect((await fetch('/api/hello')).headers.get('location')).toBe('/app/api/hello')
  })

  it('sends the status and headers a handler set, over the headers of its route rules', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/status', handler: { nuxt: handler('status.mjs') } })
      addServerHandler({ route: '/api/echo', handler: { nuxt: handler('echo.post.mjs') } })
    }, { matchRouteRules: () => ({ headers: { 'x-rule': 'from the rule', 'x-handler': 'from the rule' } }) })

    const response = await fetch('/api/status')
    expect(response.status).toBe(202)
    expect(response.headers.get('x-rule')).toBe('from the rule')
    expect(response.headers.get('x-handler')).toBe('from the handler')
    expect(await response.text()).toBe('accepted')

    const echoed = await fetch('/api/echo', { method: 'POST', body: 'ping' })
    expect(echoed.status).toBe(201)
    expect(echoed.headers.get('x-rule')).toBe('from the rule')
    expect(await echoed.text()).toBe('ping')
  })

  it('reads the route rules of the request a handler serves under the base URL', async () => {
    const rules: Record<string, Record<string, unknown>> = { '/app/api/capture': { label: 'from the rule' } }
    const matchRouteRules: MatchRouteRules = path => rules[path] || {}
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/capture', handler: { nuxt: handler('capture.mjs') } })
    }, { baseURL: '/app/', matchRouteRules })

    expect(await (await fetch('/app/api/capture')).text()).toBe('captured')
    const event = (globalThis as { __capturedEvent?: Parameters<ReturnType<typeof createServerHelpers>['getRouteRules']>[0] }).__capturedEvent!
    const { getRouteRules } = createServerHelpers(matchRouteRules, () => Promise.reject(new Error('unused')), '/app/')
    expect(event.url.pathname).toBe('/app/api/capture')
    expect(getRouteRules(event)).toEqual({ label: 'from the rule' })
  })

  it('imports a lazy handler on first use', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/lazy', lazy: true, handler: { nuxt: handler('lazy.mjs') } })
    })
    const loads = () => (globalThis as { __lazyHandlerLoads?: number }).__lazyHandlerLoads

    expect(loads()).toBeUndefined()
    expect(await (await fetch('/api/lazy')).text()).toBe('loaded')
    expect(await (await fetch('/api/lazy')).text()).toBe('loaded')
    expect(loads()).toBe(1)
  })

  it('responds with an error for a handler that throws or returns one', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/throws', handler: { nuxt: handler('throws.mjs') } })
      addServerHandler({ route: '/api/returns-error', handler: { nuxt: handler('returns-error.mjs') } })
    })

    for (const path of ['/api/throws', '/api/returns-error']) {
      const response = await fetch(path)
      expect(response.status).toBe(500)
      expect(await response.json()).toMatchObject({ error: true, status: 500 })
    }
  })

  it('serves neither handlers registered without a `nuxt` variant nor server middleware', async () => {
    const fetch = await serve(() => {
      addServerHandler({ route: '/api/plain', handler: handler('hello.mjs') })
      addServerHandler({ route: '/api/middleware', middleware: true, handler: { nuxt: handler('hello.mjs') } })
      addServerHandler({ handler: { nuxt: handler('teapot.mjs') } })
    })

    expect(await (await fetch('/api/plain')).text()).toBe('rendered /api/plain')
    expect(await (await fetch('/api/middleware')).text()).toBe('rendered /api/middleware')
    expect((await fetch('/teapot')).status).toBe(200)
  })

  it('serves the handlers registered for the environment it builds', () => {
    const setup = () => {
      addServerHandler({ route: '/dev', env: 'dev', handler: { nuxt: handler('hello.mjs') } })
      addServerHandler({ route: '/prod', env: ['prod'], handler: { nuxt: handler('hello.mjs') } })
      addServerHandler({ route: '/prerender', env: 'prerender', handler: { nuxt: handler('hello.mjs') } })
    }
    const routes = (options: Record<string, unknown>) => servedServerHandlers(register(setup, options)).map(entry => entry.route)

    expect(routes({ dev: true })).toEqual(['/dev'])
    expect(routes({ dev: false })).toEqual(['/prod'])
    expect(routes({ dev: false, nitro: { static: true } })).toEqual(['/prod', '/prerender'])
  })

  it('chains portable catch-all dev server handlers and falls through when all are unanswered', async () => {
    const seen: string[] = []
    const find = createDevServerHandlerMatcher([
      { route: '/**', handler: () => { seen.push('first') } },
      { route: '/**', handler: () => { seen.push('second'); return new Response(null, { status: 404 }) } },
      {
        route: '/**',
        handler: (event: { url: URL }) => {
          seen.push('third')
          if (event.url.pathname === '/handled') { return 'handled' }
        },
      },
    ])!

    const handled = createRequestEvent(new Request('http://localhost/handled'))
    const response = await callServerHandler(find, handled, handled.url.pathname, {})
    expect(response?.status).toBe(200)
    expect(await response?.text()).toBe('handled')
    expect(seen).toEqual(['first', 'second', 'third'])

    seen.length = 0
    const unanswered = createRequestEvent(new Request('http://localhost/page'))
    expect(await callServerHandler(find, unanswered, unanswered.url.pathname, {})).toBeUndefined()
    expect(seen).toEqual(['first', 'second', 'third'])
  })
})
