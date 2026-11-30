import type { Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitro/types'
import { createNormalizedRouteRulesRouter, foldRouteCase, isWithinDir, normalizeRouteRuleLookupPath } from '@nuxt/kit/internal'
import { defu } from 'defu'
import { withoutTrailingSlash } from 'ufo'

const PAGE_ONLY_ROUTE_RULES = new Set(['ssr', 'streaming', 'appLayout', 'appMiddleware', 'noScripts', 'prerender'])

/**
 * Whether a page can render its islands without a request to the island endpoint.
 *
 * It cannot when a route rule, handler, middleware or Nitro plugin of the project could apply to that request.
 * `builtInDirs` are the directories of the server files Nuxt registers itself, with a trailing slash.
 */
export function canRenderIslandsInProcess (nuxt: Nuxt, nitro: Nitro, builtInDirs: string[]): boolean {
  const isBuiltInServerPath = (path: string | undefined) => !!path && (builtInDirs.some(dir => isWithinDir(path, dir)) || path === '#internal/nuxt/dev-assets-404')
  const fold = !nuxt.options.router.options.caseSensitive
  const baseURL = nuxt.options.app.baseURL || '/'
  const matchedIslandRules = createNormalizedRouteRulesRouter(nitro.routing.routeRules.routes, '', fold)
    .matchAll('', normalizeRouteRuleLookupPath('/__nuxt_island/_.json', fold))
  const islandRules = defu({}, ...matchedIslandRules.reverse()) as Record<string, unknown>
  const hasIslandRouteRules = hasServerIslandRules(islandRules)
    || nitro.routing.routeRules.routes.some(r => routeCouldMatchIsland(r.route, baseURL, fold) && hasServerIslandRules(r.data as Record<string, unknown>))
  const hasIslandHandlerOrMiddleware = [...nitro.options.handlers, ...nitro.scannedHandlers].some(h =>
    !isBuiltInServerPath(h.handler)
    && routeCouldMatchIsland(h.route, baseURL, fold),
  ) || nuxt.options.devServerHandlers.some(h => routeCouldMatchIsland(h.route, baseURL, fold))
  const hasUserNitroPlugins = nitro.options.plugins.some(p => !isBuiltInServerPath(p))
  return !hasIslandRouteRules && !hasIslandHandlerOrMiddleware && !hasUserNitroPlugins
}

function hasServerIslandRules (rules: Record<string, unknown>): boolean {
  return Object.entries(rules).some(([key, value]) => !key.startsWith('_') && !PAGE_ONLY_ROUTE_RULES.has(key) && value !== undefined && value !== false)
}

function routeCouldMatchIsland (route: string | undefined, baseURL: string, fold: boolean): boolean {
  if (!route || route === '/' || route === '/**' || route === '/*') { return true }
  const folded = fold ? foldRouteCase(route) : route
  const base = baseURL && baseURL !== '/' ? withoutTrailingSlash(fold ? foldRouteCase(baseURL) : baseURL) : ''
  const stripped = base && (folded === base || folded.startsWith(base + '/')) ? (folded.slice(base.length) || '/') : folded
  // A key that starts with the base may also name an island path whose first segment is the base.
  return pathCouldMatchIsland(stripped) || pathCouldMatchIsland(folded)
}

function pathCouldMatchIsland (path: string): boolean {
  if (path === '/' || path === '/**' || path === '/*' || path.startsWith('/__nuxt_island')) { return true }
  const firstSegment = path.slice(1).split('/', 1)[0] ?? ''
  return firstSegment.includes('*') || firstSegment.includes(':')
}
