import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { join } from 'pathe'
import { resolveModulePath } from 'exsolve'
import type { createMatcherFromFind } from 'h3/rules'
import { compileRouteRules } from 'h3/rules/compiler'
import { addRoute, createRouter } from 'rou3'
import { compileRouterToString } from 'rou3/compiler'
import type { Nitro, NitroConfig } from 'nitro/types'

import { routeRulesRoutingPlugin } from '../src/route-rules.ts'
import type { RouteRulesRoutingOptions } from '../src/route-rules.ts'

const nitroPackage = resolveModulePath('nitro/package.json', { from: import.meta.url })

const ROUTE_RULE_HANDLERS = `data:text/javascript,${encodeURIComponent('export const cache = { handler: () => (event, next) => next() }')}`

export interface RoutingModule {
  findRouteRules: Parameters<typeof createMatcherFromFind>[0]
  setPayloadPathResolver: (resolver: (method: string, path: string) => string | undefined) => void
  getServedRouteRules: (method: string, path: string) => Record<string, any>
  getServedReadingRouteRules: (method: string, path: string, serve?: (method: string, reading: string) => Record<string, any>) => Record<string, any>[]
}

/** A server handler route, as nitro registers it. */
export interface HandlerRoute {
  route: string
  method?: string
  /** With `false`, a `GET` route does not answer `HEAD`. */
  head?: boolean
}

const RENDERER = '/nuxt/runtime/handlers/renderer'

/** Compile `findRoute` as nitro does for `handlers` and the app renderer at `/**`, with a `HEAD` route for each `GET` route. */
function compileFindRoute (handlers: HandlerRoute[], baseURL: string) {
  const routes: Array<HandlerRoute & { handler: string }> = [...handlers.map(h => ({ ...h, handler: `/server/${h.route}` })), { route: '/**', handler: RENDERER }]
  const router = createRouter<HandlerRoute>()
  const base = baseURL.replace(/\/$/, '')
  for (const { route, method } of routes) {
    addRoute(router, method || '', base + route, { route, method })
  }
  const headRoutes = new Set(routes.filter(({ method }) => method?.toUpperCase() === 'HEAD').map(({ route }) => route))
  for (const { route, method, head } of routes) {
    if (method?.toUpperCase() !== 'GET' || headRoutes.has(route)) { continue }
    headRoutes.add(route)
    if (head !== false) {
      addRoute(router, 'HEAD', base + route, { route, method })
    }
  }
  return {
    routes: routes.map(({ route, method, handler }) => ({ route, method: method || '', data: { route, method, handler } })),
    code: `export const findRoute = ${compileRouterToString(router)}`,
  }
}

/**
 * Generate `#nitro/virtual/routing` for `routeRules` and the server handlers in `options.handlers`,
 * rewritten by `routeRulesRoutingPlugin`, and import it.
 */
export async function loadRouting (routeRules: NonNullable<NitroConfig['routeRules']>, baseURL = '/', options: Partial<RouteRulesRoutingOptions> & { handlers?: HandlerRoute[] } = {}): Promise<RoutingModule> {
  const compileOptions = { runtimeRules: { cache: '#nitro/runtime/route-rule-handlers' }, baseURL, preMerge: true }
  const findRoute = compileFindRoute(options.handlers ?? [], baseURL)
  const nitro = { options: { routeRules, baseURL, renderer: { handler: RENDERER } }, routing: { routes: { routes: findRoute.routes } } }
  const plugin = routeRulesRoutingPlugin(() => nitro as unknown as Nitro, { fold: true, generatedPayloadKeys: () => [], ...options })
  const { code } = (await plugin.transform.handler(`${compileRouteRules(routeRules, compileOptions).toString()}\n${findRoute.code}`, '#nitro/virtual/routing'))!
  const file = join(await mkdtemp(join(tmpdir(), 'nuxt-route-rules-')), 'routing.mjs')
  await writeFile(file, code
    .replace(/from "(h3[^"]*)"/g, (_, id) => `from ${JSON.stringify(pathToFileURL(resolveModulePath(id, { from: nitroPackage })).href)}`)
    .replace(/from "#nitro\/runtime\/route-rule-handlers"/g, `from ${JSON.stringify(ROUTE_RULE_HANDLERS)}`))
  return import(pathToFileURL(file).href)
}
