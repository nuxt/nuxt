import { existsSync } from 'node:fs'
import { resolve } from 'pathe'
import { addRoute, createRouter, findRoute } from 'rou3'
import { compileRouterToString } from 'rou3/compiler'
import { addTemplate, getLayerDirectories } from '@nuxt/kit'
import { kServerApi } from '@nuxt/kit/internal'
import type { DevServerHandler, Nuxt, ServerHandler } from '@nuxt/schema'

import { distDir } from './dirs.ts'
import { isPrerendering } from './prerender.ts'
import type { FindServerHandler, ServerHandlerFunction, ServerHandlerRoute } from './runtime/handlers.ts'

const ROUTE_ENCODE_RE = /[^\x21-\x7E]|["#<>`]/gu

function isNuxtHandler (entry: ServerHandler): boolean {
  return (entry as unknown as Record<symbol, unknown>)[kServerApi] === 'nuxt'
}

function isMiddleware (entry: ServerHandler): boolean {
  return !!entry.middleware || !entry.route
}

/**
 * The server handlers this builder serves: the route handlers `addServerHandler()` resolved
 * for the `nuxt` server API, for the environment being built.
 */
export function servedServerHandlers (nuxt: Nuxt): ServerHandler[] {
  const env = new Set([nuxt.options.dev ? 'dev' : 'prod', ...isPrerendering(nuxt) ? ['prerender'] : []])
  return nuxt.options.serverHandlers.filter((entry) => {
    const declared = [entry.env || []].flat()
    return isNuxtHandler(entry) && !isMiddleware(entry) && (!declared.length || declared.some(name => env.has(name)))
  })
}

/**
 * The dev server handlers this builder serves: route handlers `addDevServerHandler()`
 * resolved for the `nuxt` server API.
 */
export function servedDevServerHandlers (nuxt: Nuxt): DevServerHandler[] {
  return (nuxt.options.devServerHandlers || []).filter(entry =>
    (entry as unknown as Record<symbol, unknown>)[kServerApi] === 'nuxt'
    && typeof entry.handler === 'function'
    && !entry.middleware
    && !!entry.route,
  )
}

/** Build a runtime matcher for portable `nuxt` dev server handlers. */
export function createDevServerHandlerMatcher (handlers: DevServerHandler[]): FindServerHandler | undefined {
  if (!handlers.length) {
    return
  }
  const router = createRouter<ServerHandlerRoute>()
  const catchAll: ServerHandlerFunction[] = []
  for (const entry of handlers) {
    const route = (entry.route!.startsWith('/') ? entry.route! : `/${entry.route}`).replace(ROUTE_ENCODE_RE, encodeURIComponent)
    const method = entry.method?.toUpperCase() || ''
    const fn = entry.handler as ServerHandlerFunction
    if (route === '/**' && !method) {
      catchAll.push(fn)
      continue
    }
    addRoute(router, method, route, { method, handlers: [fn] })
  }
  if (catchAll.length) {
    addRoute(router, '', '/**', { method: '', handlers: catchAll, fallthrough: true })
  }
  return (method, path) => findRoute(router, method, path)
}

/** The server handler registrations a build with or without SSR does not serve. */
export function unservedServerHandlers (nuxt: Nuxt, ssr: boolean): string[] {
  const handlers = nuxt.options.serverHandlers
  const hasServerDir = getLayerDirectories(nuxt).some(dirs => existsSync(dirs.server))
  if (!ssr) {
    return handlers.length || hasServerDir ? ['server routes and server middleware'] : []
  }
  return [
    handlers.some(entry => !isNuxtHandler(entry)) && 'server handlers registered without a `nuxt` variant',
    handlers.some(entry => isNuxtHandler(entry) && isMiddleware(entry)) && 'server middleware',
    hasServerDir && 'the `server/` directory',
  ].filter((item): item is string => !!item)
}

/**
 * Emit the matcher the server bundle looks server handlers up with, by request method and a
 * path relative to the base URL.
 */
export function addServerHandlersTemplate (): string {
  const { dst } = addTemplate({
    filename: 'vite-server/server-handlers.mjs',
    write: true,
    getContents: ({ nuxt }) => compileServerHandlers(servedServerHandlers(nuxt)),
  })
  return dst
}

/**
 * The matcher module for `handlers`. A route matches exactly, and a route ending in `/**`
 * matches the paths below it as well as its base. A handler registered without a method
 * matches every method. Handlers registered for `/**` with any method run in turn ahead of
 * the renderer, each passing the request on by returning nothing or a 404 response.
 */
export function compileServerHandlers (handlers: ServerHandler[]): string {
  const imports: string[] = []
  const declarations: string[] = []
  const ids = new Map<string, string>()
  const idOf = (entry: ServerHandler): string => {
    const key = `${entry.lazy ? 'lazy' : 'eager'}:${entry.handler}`
    let id = ids.get(key)
    if (!id) {
      id = `handler${ids.size}`
      ids.set(key, id)
      if (entry.lazy) {
        declarations.push(`const ${id} = lazyServerHandler(() => import(${JSON.stringify(entry.handler)}))`)
      } else {
        imports.push(`import ${id} from ${JSON.stringify(entry.handler)}`)
      }
    }
    return id
  }

  const router = createRouter<string>()
  const catchAll: string[] = []
  for (const entry of handlers) {
    const route = (entry.route!.startsWith('/') ? entry.route! : `/${entry.route}`).replace(ROUTE_ENCODE_RE, encodeURIComponent)
    const method = entry.method?.toUpperCase() || ''
    if (route === '/**' && !method) {
      catchAll.push(idOf(entry))
      continue
    }
    addRoute(router, method, route, `{ method: ${JSON.stringify(method)}, handlers: [${idOf(entry)}] }`)
  }
  if (catchAll.length) {
    addRoute(router, '', '/**', `{ method: "", handlers: [${catchAll.join(', ')}], fallthrough: true }`)
  }

  return [
    ...declarations.length ? [`import { lazyServerHandler } from ${JSON.stringify(resolve(distDir, 'runtime/handlers'))}`] : [],
    ...imports,
    ...declarations,
    `export default ${compileRouterToString(router, { serialize: data => data })}`,
  ].join('\n')
}
