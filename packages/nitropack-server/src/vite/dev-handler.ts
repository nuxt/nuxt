import type { IncomingMessage, ServerResponse } from 'node:http'
import { createEvent, defineEventHandler, handleCors } from 'h3'
import type { EventHandler } from 'h3'
import { addRoute, createRouter, findRoute } from 'rou3'
import type { RouterContext } from 'rou3'
import { decodePath, parseURL, withBase, withoutBase, withoutTrailingSlash } from 'ufo'
import type { Nitro } from 'nitropack/types'
import type { Nuxt } from '@nuxt/schema'
import type { ViteDevServer } from 'vite'

const devServerCorsHeaders = new WeakMap<ServerResponse, string[]>()

const DEV_ASSETS_404_HEADER = 'x-nuxt-dev-assets-404'

/**
 * Hands requests to the Vite dev server's middleware, and on to Nitro when Vite does not serve them.
 * The CORS headers `applyDevServerCors` set are removed from a request Vite passes on, and restored
 * on the response of `runtime/handlers/dev-assets-404`.
 */
export function createViteDevHandler (viteServer: ViteDevServer): EventHandler {
  return defineEventHandler(async (event) => {
    const { req, res } = event.node as { req: IncomingMessage, res: ServerResponse }

    // Vite's middleware rewrites `req.url`
    const originalUrl = req.url
    await new Promise((resolve, reject) => {
      viteServer.middlewares.handle(req, res, (err?: Error) => {
        req.url = originalUrl
        if (!res.headersSent) {
          removeDevServerCorsHeaders(res)
        }
        devServerCorsHeaders.delete(res)
        return err ? reject(err) : resolve(null)
      })
    })
  })
}

function removeDevServerCorsHeaders (res: ServerResponse) {
  const headers = (devServerCorsHeaders.get(res) || []).map(name => [name, res.getHeader(name)!] as const)
  for (const [name] of headers) {
    res.removeHeader(name)
  }
  const writeHead = res.writeHead
  res.writeHead = function (this: ServerResponse, ...args: Parameters<typeof writeHead>) {
    res.writeHead = writeHead
    if (res.hasHeader(DEV_ASSETS_404_HEADER)) {
      res.removeHeader(DEV_ASSETS_404_HEADER)
      for (const [name, value] of headers) {
        res.setHeader(name, value)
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
  let nitroRoutes: NitroDevRoutes | undefined
  nitro.hooks.hook('compiled', () => { nitroRoutes = undefined })
  const isExplicitNitroRoute = (req: IncomingMessage, url: string) => {
    const routes = nitroRoutes ||= createNitroDevRoutes(nitro, isOwnHandler)
    if (withoutBase(url, server.config.base).startsWith('/@')) { return false }
    const requestMethod = req.headers['access-control-request-method']
    const pathname = decodeRequestPath(parseURL(withBase(url, nitro.options.baseURL)).pathname)
    const queryIndex = pathname.indexOf('?')
    const workerPathname = withoutBase(queryIndex === -1 ? pathname : pathname.slice(0, queryIndex), nitro.options.baseURL)
    const methods = req.method === 'OPTIONS' && typeof requestMethod === 'string'
      ? ['OPTIONS', requestMethod.toUpperCase()]
      : [req.method || '']
    return routes.devPrefixes.some(prefix => pathname.startsWith(prefix))
      || methods.some(method => matchesRoute(routes.worker, method, workerPathname))
  }

  server.middlewares.use((req, res, next) => {
    const url = req.originalUrl ?? req.url
    if (!url || (!isMountedRoute(url) && (!isViteRoute(url) || (req.method === 'OPTIONS' && isExplicitNitroRoute(req, url))))) {
      return next()
    }
    const headers = new Set(res.getHeaderNames())
    const preflight = handleCors(createEvent(req, res), nuxt.options.devServer.cors)
    if (!preflight) {
      devServerCorsHeaders.set(res, res.getHeaderNames().filter(name => name.startsWith('access-control-') && !headers.has(name)))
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

interface NitroDevRoutes {
  /** Routes the worker serves, relative to `baseURL`. */
  worker: RouterContext<true>
  /** Path prefixes of dev handlers and dev proxies, which the dev server mounts at their full path. */
  devPrefixes: string[]
}

function createNitroDevRoutes (nitro: Nitro, isOwnHandler: (handler: unknown) => boolean): NitroDevRoutes {
  const worker = createRouter<true>()
  for (const handler of [...nitro.scannedHandlers, ...nitro.options.handlers]) {
    if (handler.middleware || !handler.route || isOwnHandler(handler.handler)) { continue }
    if (!CATCH_ALL_ROUTE_RE.test(withoutBase(handler.route, nitro.options.baseURL))) {
      addRoute(worker, (handler.method || '').toUpperCase(), handler.route, true)
    }
  }
  const devMounts = [
    ...nitro.options.devHandlers.filter(handler => !isOwnHandler(handler.handler)).map(handler => handler.route),
    ...Object.keys(nitro.options.devProxy),
  ]
  const devPrefixes = devMounts
    .map(route => withoutTrailingSlash(route || '/'))
    .filter(route => withoutTrailingSlash(withoutBase(route, nitro.options.baseURL)).length > 1)
  return { worker, devPrefixes }
}

/** Decodes a path as h3 does before it routes a request, leaving `%2F` and `%25` encoded. */
function decodeRequestPath (path: string): string {
  return decodePath(path.replace(/%25/g, '%2525'))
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
