import type { IncomingMessage, ServerResponse } from 'node:http'
import { createApp, createEvent, createRouter, defineEventHandler, handleCors } from 'h3'
import type { App, EventHandler, RouterMethod } from 'h3'
import { joinURL, withoutBase, withoutTrailingSlash } from 'ufo'
import { createRouter as createRadixRouter, toRouteMatcher } from 'radix3'
import type { Nitro, NitroRouteRules } from 'nitropack/types'
import type { Nuxt } from '@nuxt/schema'
import { decodeRoutePath, foldRouteCase, matchAllRouteRules } from '@nuxt/kit/internal'
import type { Connect, ViteDevServer } from 'vite'

import { normalizeRouteRulePath } from '../route-rules-utils.ts'

type HeaderValue = ReturnType<ServerResponse['getHeader']>

const devServerCorsHeaders = new WeakMap<ServerResponse, Array<[name: string, previous: HeaderValue, applied: NonNullable<HeaderValue>]>>()

const DEV_ASSETS_404_HEADER = 'x-nuxt-dev-assets-404'

/**
 * Hands requests to the Vite dev server's middleware, and on to Nitro when Vite does not serve them.
 * The CORS headers `applyDevServerCors` set, unless a later middleware changed them, are reverted on
 * a request Vite passes on, and restored on a response whose `x-nuxt-dev-assets-404` header equals `devAssets404Token`. That header is always removed.
 */
export function createViteDevHandler (viteServer: ViteDevServer, devAssets404Token: string): EventHandler {
  return defineEventHandler(async (event) => {
    const { req, res } = event.node as { req: IncomingMessage, res: ServerResponse }

    // Vite's middleware rewrites `req.url`
    const originalUrl = req.url
    await new Promise((resolve, reject) => {
      viteServer.middlewares.handle(req, res, (err?: Error) => {
        req.url = originalUrl
        if (!res.headersSent) {
          removeDevServerCorsHeaders(res, devAssets404Token)
        }
        devServerCorsHeaders.delete(res)
        return err ? reject(err) : resolve(null)
      })
    })
  })
}

function removeDevServerCorsHeaders (res: ServerResponse, devAssets404Token: string) {
  const headers = (devServerCorsHeaders.get(res) || []).filter(([name, , applied]) => res.getHeader(name) === applied)
  for (const [name, previous] of headers) {
    if (previous === undefined) {
      res.removeHeader(name)
    } else {
      res.setHeader(name, previous)
    }
  }
  const writeHead = res.writeHead
  res.writeHead = function (this: ServerResponse, ...args: Parameters<typeof writeHead>) {
    res.writeHead = writeHead
    const marker = res.getHeader(DEV_ASSETS_404_HEADER)
    res.removeHeader(DEV_ASSETS_404_HEADER)
    if (marker === devAssets404Token) {
      for (const [name, previous, applied] of headers) {
        if (res.getHeader(name) === previous) {
          res.setHeader(name, applied)
        }
      }
    }
    return writeHead.apply(this, args)
  } as typeof writeHead
}

const CATCH_ALL_ROUTE_RE = /^\/(?:\*\*(?::|$)|:\w+\(\.\*\)$)/

/**
 * Applies `devServer.cors` to requests for Vite routes: the Vite base, routes mounted on
 * Vite's middleware stack, and `server.proxy` paths. Preflights to explicit Nitro routes are left to Nitro.
 * `isOwnHandler` names the Nitro handlers registered for Vite dev, which are not explicit routes.
 */
export function applyDevServerCors (nuxt: Nuxt, nitro: Nitro, server: ViteDevServer, isOwnHandler: (handler: unknown) => boolean): void {
  const proxyPatterns = Object.keys(server.config.server.proxy || {}).flatMap((key): Array<string | RegExp> => {
    if (!key.startsWith('^')) { return [key] }
    try {
      return [new RegExp(key)]
    } catch {
      return []
    }
  })
  // the middleware stack can change, so it is checked on each request
  const isMountedRoute = (url: string) => server.middlewares.stack.some(mw => mw.route.length > 1 && matchesMiddlewareRoute(mw.route, url))
  const isViteRoute = (url: string) => url.startsWith(server.config.base)
    || proxyPatterns.some(pattern => typeof pattern === 'string' ? url.startsWith(pattern) : pattern.test(url))

  // the handlers Nitro scans change as it rebuilds
  let nitroApps: App[] | undefined
  nitro.hooks.hook('compiled', () => { nitroApps = undefined })
  const isPreflightToNitroRoute = async (req: IncomingMessage, url: string) => {
    if (withoutBase(url, server.config.base).startsWith('/@')) { return false }
    const apps = nitroApps ||= createNitroDevApps(nitro, isOwnHandler, !nuxt.options.router.options.caseSensitive)
    const requestMethod = req.headers['access-control-request-method']
    for (const method of ['OPTIONS', ...typeof requestMethod === 'string' ? [requestMethod] : []]) {
      for (const app of apps) {
        if (await routesToNitro(app, method, url)) { return true }
      }
    }
    return false
  }

  const applyCors = async (req: Connect.IncomingMessage, res: ServerResponse, next: Connect.NextFunction) => {
    const url = req.originalUrl ?? req.url
    if (!url || (!isMountedRoute(url) && (!isViteRoute(url) || (req.method === 'OPTIONS' && await isPreflightToNitroRoute(req, url))))) {
      return next()
    }
    const previous = new Map(res.getHeaderNames().map(name => [name, res.getHeader(name)]))
    const preflight = handleCors(createEvent(req, res), nuxt.options.devServer.cors)
    if (!preflight) {
      devServerCorsHeaders.set(res, res.getHeaderNames().filter(name => name.startsWith('access-control-') && res.getHeader(name) !== previous.get(name)).map(name => [name, previous.get(name), res.getHeader(name)!]))
      keepVary(res)
      return next()
    }
  }
  server.middlewares.use((req, res, next) => {
    applyCors(req, res, next).catch(next)
  })
}

function keepVary (res: ServerResponse) {
  const vary = res.getHeader('vary')
  if (!vary) { return }
  const setHeader = res.setHeader.bind(res)
  res.setHeader = (name, value) => {
    if (name.toLowerCase() !== 'vary') {
      return setHeader(name, value)
    }
    const fields = [vary, value].flat().join(',').split(',').map(field => field.trim()).filter(Boolean)
    return setHeader(name, [...new Map(fields.map(field => [field.toLowerCase(), field])).values()].join(', '))
  }
}

const NITRO_ROUTE = Symbol('nitro route')
const nitroRoute = defineEventHandler(() => { throw NITRO_ROUTE })

/**
 * h3 apps with the dev server's route mounts and the worker's routes and `proxy` and `redirect`
 * route rules, each handled by `nitroRoute`. The dev server forwards the raw request URL to the
 * worker, so the two are separate apps.
 */
function createNitroDevApps (nitro: Nitro, isOwnHandler: (handler: unknown) => boolean, fold: boolean): App[] {
  const isRouteMount = (route: string) => withoutTrailingSlash(withoutBase(route, nitro.options.baseURL)).length > 1
  const devServer = createApp()
  const mounts = [
    ...nitro.options.devHandlers.filter(handler => !isOwnHandler(handler.handler)).map(handler => handler.route || '/'),
    ...nitro.options.publicAssets.filter(asset => !asset.fallthrough).map(asset => joinURL(nitro.options.baseURL, asset.baseURL || '/')),
    ...Object.keys(nitro.options.devProxy),
  ]
  for (const route of mounts) {
    if (isRouteMount(route)) {
      devServer.use(route, nitroRoute)
    }
  }
  const router = createRouter({ preemptive: true })
  for (const handler of [...nitro.scannedHandlers, ...nitro.options.handlers]) {
    if (handler.middleware || !handler.route || isOwnHandler(handler.handler) || CATCH_ALL_ROUTE_RE.test(withoutBase(handler.route, nitro.options.baseURL))) { continue }
    router.use(handler.route, nitroRoute, handler.method?.toLowerCase() as RouterMethod | undefined)
  }
  const hasForwardingRule = createForwardingRuleMatcher(nitro, fold)
  const worker = createApp()
    .use(defineEventHandler((event) => {
      if ([event.node.req.url!, event.path].some(path => hasForwardingRule(withoutBase(path.split('?')[0]!, nitro.options.baseURL)))) {
        throw NITRO_ROUTE
      }
    }))
    .use(nitro.options.baseURL, router.handler)
  return [devServer, worker]
}

/**
 * Whether a `proxy` or `redirect` route rule applies to a received path without the base URL.
 * Keys and path are decoded, and case-folded when `fold` is set. The path matches both with its
 * dot segments resolved and as written.
 */
function createForwardingRuleMatcher (nitro: Nitro, fold: boolean): (path: string) => boolean {
  const routes: Record<string, NitroRouteRules> = {}
  for (const [route, rules] of Object.entries(nitro.options.runtimeConfig.nitro?.routeRules ?? nitro.options.routeRules)) {
    routes[normalizeRouteRulePath(route, fold)] = rules
  }
  const matcher = toRouteMatcher(createRadixRouter({ routes }))
  const readings = [
    (path: string) => normalizeRouteRulePath(path, fold),
    (path: string) => fold ? foldRouteCase(decodeRoutePath(path)) : decodeRoutePath(path),
  ]
  return path => readings.some(read => matchAllRouteRules(reading => matcher.matchAll(read(reading)), path)
    .some(rules => rules.proxy || rules.redirect))
}

async function routesToNitro (app: App, method: string, url: string): Promise<boolean> {
  try {
    await app.handler(createEvent({ method, url, headers: {} } as IncomingMessage, {} as ServerResponse))
  } catch (error) {
    return error === NITRO_ROUTE
  }
  return false
}

function matchesMiddlewareRoute (route: string, url: string): boolean {
  const base = route.replace(/\/$/, '').toLowerCase()
  const path = url.replace(/[?#].*$/, '').toLowerCase()
  if (!base || !path.startsWith(base)) {
    return false
  }
  const boundary = path[base.length]
  return !boundary || boundary === '/' || boundary === '.'
}
