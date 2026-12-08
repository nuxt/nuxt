import { addRoute, createRouter, findRoute } from 'rou3'
import type { NitroInstance, Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'
import { decodeRoutePath, dynamicGeneratedPayloadKeys, foldRouteCase, matchAllRouteRules, pageDiagnostics, toPayloadRouteRuleKey } from '@nuxt/kit/internal'
import type { RouteRulesMatching, RouteRulesRoute } from '@nuxt/kit/internal'

import {
  createNormalizedRouteRulesRouter,
  createRouteRulesRouter,
  encodeRoutePattern,
  findCaseDependentRouteRuleKeyPart,
  isWildcardRedirect,
  normalizeRouteRulePath,
  resolveRoutePathDotSegments,
  resolveRouteRules,
  resolveRouteRulesRoutes,
  resolveWildcardRedirect,
} from './route-rules-utils.ts'
import { unifyDynamicRouteRuleSegments } from './route-rules.ts'

const NITROPACK_PARAM_RE = /^:[\w-]+/

/**
 * Give a wildcard redirect that nitropack has normalised the `base` the app-side matcher reads,
 * from the prefix nitropack strips.
 */
function toAppRouteRulesRoute (route: RouteRulesRoute): RouteRulesRoute {
  const redirect = route.data.redirect as { base?: string, _redirectStripBase?: string } | undefined
  if (!redirect || typeof redirect !== 'object' || redirect.base !== undefined || redirect._redirectStripBase === undefined) {
    return route
  }
  return { ...route, data: { ...route.data, redirect: { ...redirect, base: redirect._redirectStripBase } } }
}

function genNormalizePathCode (fold: boolean): string {
  return [
    `const decodeRoutePath = ${decodeRoutePath.toString()}`,
    `const resolveRoutePathDotSegments = ${resolveRoutePathDotSegments.toString()}`,
    fold ? `const foldRouteCase = ${foldRouteCase.toString()}` : ``,
    `const matchAllRouteRules = ${matchAllRouteRules.toString()}`,
    `const normalizePath = (path) => {`,
    `  if (typeof path !== 'string') { return path }`,
    `  return ${fold ? 'foldRouteCase(decodeRoutePath(resolveRoutePathDotSegments(path)))' : 'decodeRoutePath(resolveRoutePathDotSegments(path))'}`,
    `}`,
  ].filter(Boolean).join('\n')
}

/**
 * The code of {@link genNormalizePathCode}, plus `normalizeHandlerPath`, which normalises a path
 * the same way but keeps its dot segments, as h3 does when it routes a request to a handler.
 */
function genServerNormalizePathCode (fold: boolean): string {
  return [
    genNormalizePathCode(fold),
    `const normalizeHandlerPath = (path) => typeof path === 'string' ? ${fold ? 'foldRouteCase(decodeRoutePath(path))' : 'decodeRoutePath(path)'} : path`,
  ].join('\n')
}

/**
 * The code of {@link genServerNormalizePathCode}, plus `matchRouteRuleKeys` and
 * `matchPayloadRouteRuleKeys`. Each returns the keys of the route rules in the runtime config that
 * match a normalised path, least specific first: the first through the patterns of `routeRules`,
 * the second, for the `_payload.json` URL of a page, through {@link toPayloadRouteRuleKey}. The
 * runtime config holds `routeRules` with their dynamic segments unified by
 * {@link unifyDynamicRouteRuleSegments}. Neither matches the `generatedPayloadKeys` with a dynamic segment.
 */
export function genServerRouteRulesCode (routeRules: Record<string, Record<string, any>>, fold: boolean, generatedPayloadKeys: string[] = []): string {
  const runtimeKeys = unifyDynamicRouteRuleSegments({ ...routeRules })
  const generated = dynamicGeneratedPayloadKeys(generatedPayloadKeys)
  const routes = Object.keys(routeRules)
    .filter(route => !generated.has(route))
    .map(route => ({ route, method: '', data: { key: runtimeKeys.get(route) ?? route } }))
  const payloadRoutes = routes.map(route => ({ ...route, route: toPayloadRouteRuleKey(route.route, fold, 'segment') }))
  // a rule authored for a payload URL takes precedence over the page rule of the same key
  const kept = payloadRoutes.filter((route, i) => route.route === routes[i]!.route)
  const lifted = payloadRoutes.filter((route, i) => route.route !== routes[i]!.route)
  return [
    genServerNormalizePathCode(fold),
    `const routeRuleKeysMatcher = ${compileRouteRuleKeysMatcher(routes, fold)}`,
    `const payloadRouteRuleKeysMatcher = ${compileRouteRuleKeysMatcher([...lifted, ...kept], fold)}`,
    `const matchRouteRuleKeys = path => routeRuleKeysMatcher('', path).map(r => r.data)`,
    `const matchPayloadRouteRuleKeys = path => payloadRouteRuleKeysMatcher('', path).map(r => r.data)`,
  ].join('\n')
}

function compileRouteRuleKeysMatcher (routes: RouteRulesRoute[], fold: boolean): string {
  return routes.length
    ? createNormalizedRouteRulesRouter(routes, '', fold).compileToString({ matchAll: true, serialize: data => JSON.stringify(data.key) })
    : '() => []'
}

export const ROUTE_RULES_ID = '#internal/nuxt/route-rules.mjs'

/** The module the server runtime matches the route rules in the runtime config of `nitro` with. */
export function getRouteRulesModule (nuxt: Nuxt, nitro: Nitro): string {
  return [
    genServerRouteRulesCode(nitro.options.routeRules as Record<string, Record<string, any>>, !nuxt.options.router.options.sensitive, nuxt.options._payloadRouteRuleKeys),
    `export const normalizeRouteRulePath = normalizePath`,
    `export const normalizeRouteRuleHandlerPath = normalizeHandlerPath`,
    `export { matchAllRouteRules, matchPayloadRouteRuleKeys, matchRouteRuleKeys }`,
  ].join('\n')
}

/**
 * Route-rule matching in the pattern syntax of nitropack: keys carry no method, and a lookup
 * matches the decoded path.
 */
export const routeRulesMatching: RouteRulesMatching = {
  resolveRoutes: nuxt => resolveRouteRulesRoutes(nuxt).map(toAppRouteRulesRoute),
  resolveServerRoutes: (nitro: NitroInstance) => Object.entries((nitro.options as { routeRules?: Record<string, Record<string, any>> }).routeRules ?? {})
    .map(([route, data]) => toAppRouteRulesRoute({ route, method: '', data })),
  parseRoute: route => ({ method: '', path: route.route }),
  resolvePageRoutes: routes => routes,
  createRouter: (routes, fold, onDuplicate) => createNormalizedRouteRulesRouter(routes, '', fold, onDuplicate),
  createRawRouter: routes => createRouteRulesRouter(routes, ''),
  resolveRouteRules,
  createPatternMatcher (patterns, fold) {
    const router = createRouter<true>()
    for (const pattern of patterns) {
      addRoute(router, '', normalizeRouteRulePath(pattern, fold), true)
    }
    return path => !!findRoute(router, '', normalizeRouteRulePath(path, fold))
  },
  normalizeRouteRulePath,
  encodeRoutePattern,
  paramRE: NITROPACK_PARAM_RE,
  // lookups match the decoded path, so a constraint cannot depend on percent-encoding
  assertEncodingIndependentRouteRuleKey: () => {},
  assertCaseIndependentRouteRuleKey (key) {
    const part = findCaseDependentRouteRuleKeyPart(key)
    if (part !== undefined) {
      throw pageDiagnostics.NUXT_B4022({ route: key, part }, { method: 'error' })
    }
  },
  isWildcardRedirect,
  genNormalizePathCode,
  genResolveWildcardRedirectCode: () => `const resolveWildcardRedirect = ${resolveWildcardRedirect.toString()}`,
}
