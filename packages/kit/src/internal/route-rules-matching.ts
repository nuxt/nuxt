import { addRoute, createRouter, findRoute } from 'rou3'
import { defu } from 'defu'
import type { NitroInstance, Nuxt } from '@nuxt/schema'
import {
  assertCaseIndependentRouteRuleKey,
  assertEncodingIndependentRouteRuleKey,
  createNormalizedRouteRulesRouter,
  createRouteRulesRouter,
  encodeRoutePattern,
  genNormalizePathCode,
  isWildcardRedirect,
  mergeMethodRouteRulesRoutes,
  normalizeRouteRuleKey,
  normalizeRouteRuleLookupPath,
  normalizeRouteRulePath,
  parseRouteRulesRoute,
  resolveRouteRulesRoutes,
  resolveWildcardRedirect,
} from './route-rules.ts'
import type { RouteRulesRoute, RouteRulesRouter } from './route-rules.ts'
import { mergeAllRouteRules } from './route-path.ts'

/**
 * Route-rule matching in the pattern syntax of the server a Nuxt instance builds with. A server
 * builder supplies its own as a `routeRulesMatching` export beside `bundle`.
 *
 * @internal
 */
export interface RouteRulesMatching {
  /** The route rules the build has resolved, preferring the server's resolved set, as router entries. */
  resolveRoutes (nuxt: Nuxt): RouteRulesRoute[]
  /** The route rules a server instance has resolved, or `undefined` when it exposes none. */
  resolveServerRoutes (nitro: NitroInstance): RouteRulesRoute[] | undefined
  /** The method and path of a route-rules entry. */
  parseRoute (route: RouteRulesRoute): { method: string, path: string }
  /** The entries that apply to a page request, merged into one per path. */
  resolvePageRoutes (routes: RouteRulesRoute[]): RouteRulesRoute[]
  /**
   * A router over the entries that apply to a page request, keyed the way
   * {@link RouteRulesMatching.resolveRouteRules} normalises a lookup. `onDuplicate` is called
   * when two distinct keys normalise onto the same path.
   */
  createRouter (routes: RouteRulesRoute[], fold: boolean, onDuplicate?: (existing: string, route: string, key: string) => void): RouteRulesRouter
  /** A router over the entries that apply to a page request, keyed as written and looked up by the path as given. */
  createRawRouter (routes: RouteRulesRoute[]): RouteRulesRouter
  /** The rules a router built with {@link RouteRulesMatching.createRouter} resolves for `path`, merged most-specific-last. */
  resolveRouteRules<T extends Record<string, any>> (router: RouteRulesRouter, path: string, fold: boolean): T
  /** Whether a path matches any of `patterns`. */
  createPatternMatcher (patterns: string[], fold: boolean): (path: string) => boolean
  /** Normalise a route pattern or path the way the server normalises the keys it looks paths up in. */
  normalizeRouteRulePath (path: string, fold: boolean): string
  /** Put a rule or page pattern in the form matched by the raw router. */
  encodeRoutePattern (pattern: string, fold: boolean): string
  /** The name of a param at the start of a pattern. */
  paramRE: RegExp
  /** Throw if a regex constraint in a route-rule key depends on percent-encoding. */
  assertEncodingIndependentRouteRuleKey (key: string): void
  /** Throw if a regex constraint in a route-rule key depends on letter case. */
  assertCaseIndependentRouteRuleKey (key: string): void
  /** Whether a `redirect` rule moves the tail of the path it matches onto its target. */
  isWildcardRedirect (redirect: unknown): boolean
  /** Source of `normalizePath(path)` and `mergeAllRouteRules(match, path, merge)` for a compiled matcher. */
  genNormalizePathCode (fold: boolean): string
  /** Source of `resolveWildcardRedirect(rules, path)` for a compiled matcher. */
  genResolveWildcardRedirectCode (): string
}

const defaultRouteRulesMatching: RouteRulesMatching = {
  resolveRoutes: nuxt => resolveRouteRulesRoutes(nuxt).routes,
  resolveServerRoutes: nitro => (nitro as { routing?: { routeRules: { routes: RouteRulesRoute[] } } }).routing?.routeRules.routes,
  parseRoute: parseRouteRulesRoute,
  resolvePageRoutes: routes => mergeMethodRouteRulesRoutes(routes),
  createRouter: (routes, fold, onDuplicate) => createNormalizedRouteRulesRouter(routes, '', fold, onDuplicate),
  createRawRouter: routes => createRouteRulesRouter(routes, ''),
  resolveRouteRules: <T extends Record<string, any>> (router: RouteRulesRouter, path: string, fold: boolean): T =>
    mergeAllRouteRules(path => router.matchAllRanked('', normalizeRouteRuleLookupPath(path, fold)), path, rules => defu({} as T, ...rules.map(r => r.data).reverse())),
  createPatternMatcher (patterns, fold) {
    const router = createRouter<true>()
    for (const pattern of patterns) {
      addRoute(router, '', normalizeRouteRulePath(pattern, fold), true)
    }
    return path => !!findRoute(router, '', normalizeRouteRulePath(path, fold))
  },
  normalizeRouteRulePath,
  encodeRoutePattern: (pattern, fold) => encodeRoutePattern(normalizeRouteRuleKey(pattern, fold)),
  paramRE: /^:[A-Z_]\w*/i,
  assertEncodingIndependentRouteRuleKey,
  assertCaseIndependentRouteRuleKey,
  isWildcardRedirect,
  genNormalizePathCode,
  genResolveWildcardRedirectCode: () => `const resolveWildcardRedirect = ${resolveWildcardRedirect.toString()}`,
}

/**
 * The route-rule matching the server builder of `nuxt` supplies, or the matching for rou3 1.0
 * patterns when it supplies none.
 *
 * @internal
 */
export function getRouteRulesMatching (nuxt: Nuxt | undefined): RouteRulesMatching {
  const builder = (nuxt as { _serverBuilder?: { routeRulesMatching?: RouteRulesMatching } } | undefined)?._serverBuilder
  return builder?.routeRulesMatching ?? defaultRouteRulesMatching
}
