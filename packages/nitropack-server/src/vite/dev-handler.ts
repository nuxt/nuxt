import type { IncomingMessage, ServerResponse } from 'node:http'
import { createEvent, defineEventHandler, handleCors } from 'h3'
import type { EventHandler } from 'h3'
import { addRoute, createRouter, findRoute } from 'rou3'
import type { RouterContext } from 'rou3'
import { parseURL, withBase, withoutBase } from 'ufo'
import type { Nitro } from 'nitropack/types'
import type { Nuxt } from '@nuxt/schema'
import type { ViteDevServer } from 'vite'

/** Hands requests to the Vite dev server's middleware, and on to Nitro when Vite does not serve them. */
export function createViteDevHandler (viteServer: ViteDevServer): EventHandler {
  return defineEventHandler(async (event) => {
    const { req, res } = event.node as { req: IncomingMessage, res: ServerResponse }

    // Vite's middleware rewrites `req.url`
    const originalUrl = req.url
    await new Promise((resolve, reject) => {
      viteServer.middlewares.handle(req, res, (err?: Error) => {
        req.url = originalUrl
        return err ? reject(err) : resolve(null)
      })
    })
  })
}

const CATCH_ALL_ROUTE_RE = /^\/(?:\*\*(?::|$)|:\w+\(\.\*\)$)/

/**
 * Applies `devServer.cors` to requests for Vite routes: the Vite base, routes mounted on
 * Vite's middleware stack, and `server.proxy` paths. Explicit Nitro routes are left to Nitro.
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
  let nitroRoutes: RouterContext<true> | undefined
  nitro.hooks.hook('compiled', () => { nitroRoutes = undefined })
  const isExplicitNitroRoute = (req: IncomingMessage, url: string) => {
    nitroRoutes ||= createNitroDevRouter(nitro, isOwnHandler)
    if (withoutBase(url, server.config.base).startsWith('/@')) { return false }
    const requestMethod = req.headers['access-control-request-method']
    const pathname = parseURL(withBase(url, nitro.options.baseURL)).pathname
    if (req.method === 'OPTIONS' && typeof requestMethod === 'string') {
      return matchesRoute(nitroRoutes, 'OPTIONS', pathname) || matchesRoute(nitroRoutes, requestMethod.toUpperCase(), pathname)
    }
    return matchesRoute(nitroRoutes, req.method || '', pathname)
  }

  server.middlewares.use((req, res, next) => {
    const url = req.originalUrl ?? req.url
    if (!url || (!isMountedRoute(url) && (!isViteRoute(url) || isExplicitNitroRoute(req, url)))) {
      return next()
    }
    const preflight = handleCors(createEvent(req, res), nuxt.options.devServer.cors)
    if (!preflight) {
      keepVary(res)
      return next()
    }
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

function createNitroDevRouter (nitro: Nitro, isOwnHandler: (handler: unknown) => boolean): RouterContext<true> {
  const router = createRouter<true>()
  const handlers: Array<{ route?: string, method?: string, middleware?: boolean, handler: unknown }> = [...nitro.scannedHandlers, ...nitro.options.handlers, ...nitro.options.devHandlers]
  for (const handler of handlers) {
    if (handler.middleware || !handler.route || isOwnHandler(handler.handler)) { continue }
    if (!CATCH_ALL_ROUTE_RE.test(withoutBase(handler.route, nitro.options.baseURL))) {
      addRoute(router, (handler.method || '').toUpperCase(), handler.route, true)
    }
  }
  for (const route of Object.keys(nitro.options.devProxy)) {
    if (!CATCH_ALL_ROUTE_RE.test(withoutBase(route, nitro.options.baseURL))) {
      addRoute(router, '', route, true)
    }
  }
  return router
}

function matchesRoute (router: RouterContext<true>, method: string, pathname: string): boolean {
  return !!findRoute(router, method, pathname) || (method === 'HEAD' && !!findRoute(router, 'GET', pathname))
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
