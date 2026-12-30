import { addRoute, createRouter, findRoute } from 'rou3'
import { normalize } from 'pathe'
import type { NitroInstance, Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'
import { decodeRoutePath, dynamicGeneratedPayloadKeys, foldRouteCase, mergeAllRouteRules, pageDiagnostics, routePathReadings, toPayloadPageRouteRuleKey } from '@nuxt/kit/internal'
import type { RouteRulesMatching, RouteRulesRoute } from '@nuxt/kit/internal'

import {
  createNormalizedRouteRulesRouter,
  createRouteRulesRouter,
  encodeRoutePattern,
  findCaseDependentRouteRuleKeyPart,
  isWildcardRedirect,
  normalizeRouteRulePath,
  replaceStarSegments,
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
    `const routePathReadings = ${routePathReadings.toString()}`,
    `const mergeAllRouteRules = ${mergeAllRouteRules.toString()}`,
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
 * the second, for the page of a `_payload.json` URL, through the same patterns and each key for a
 * payload URL that is not in `generatedPayloadKeys` keyed by {@link toPayloadPageRouteRuleKey},
 * after the page keys it shares a pattern with. The runtime config holds `routeRules` with their
 * dynamic segments unified by {@link unifyDynamicRouteRuleSegments}. Neither matches the
 * `dynamicPayloadKeys`, the `generatedPayloadKeys` derived only from keys with a dynamic segment.
 */
export function genServerRouteRulesCode (routeRules: Record<string, Record<string, any>>, fold: boolean, generatedPayloadKeys: string[] = [], dynamicPayloadKeys: string[] = []): string {
  const generated = dynamicGeneratedPayloadKeys(generatedPayloadKeys, dynamicPayloadKeys)
  const runtimeKeys = unifyDynamicRouteRuleSegments({ ...routeRules }, fold, generated)
  const matchedKeys = new Set<string>()
  const routes: RouteRulesRoute[] = []
  for (const route of Object.keys(routeRules)) {
    const key = runtimeKeys.get(route) ?? route
    if (generated.has(route)) { continue }
    routes.push({ route, method: '', data: { key, repeated: matchedKeys.has(key) } })
    matchedKeys.add(key)
  }
  const payloadPageRoutes: RouteRulesRoute[] = []
  for (const route of routes) {
    const page = generatedPayloadKeys.includes(route.route) ? undefined : toPayloadPageRouteRuleKey(route.route, fold, 'segment')
    if (page !== undefined) {
      payloadPageRoutes.push({ ...route, route: page })
    }
  }
  return [
    genServerNormalizePathCode(fold),
    `const routeRuleKeysMatcher = ${compileRouteRuleKeysMatcher(routes, fold)}`,
    `const matchRouteRuleKeys = path => routeRuleKeysMatcher('', path)`,
    ...payloadPageRoutes.length
      ? [
          `const payloadRouteRuleKeysMatcher = ${compileRouteRuleKeysMatcher([...routes, ...payloadPageRoutes], fold)}`,
          `const matchPayloadRouteRuleKeys = path => payloadRouteRuleKeysMatcher('', path)`,
        ]
      : [`const matchPayloadRouteRuleKeys = matchRouteRuleKeys`],
  ].join('\n')
}

function compileRouteRuleKeysMatcher (routes: RouteRulesRoute[], fold: boolean): string {
  return routes.length
    ? createNormalizedRouteRulesRouter(routes, '', fold).compileToString({ serialize: data => JSON.stringify(data.key), filter: data => !data.repeated })
    : '() => []'
}

export const ROUTE_RULES_ID = '#internal/nuxt/route-rules.mjs'

/**
 * The route, lower-case method (`all` for any) and whether it is the app renderer of each handler
 * that the h3 router of nitropack dispatches requests to, in the order it registers them.
 */
export function resolveServerHandlerRoutes (nitro: Nitro): Array<[route: string, method: string, renderer: boolean]> {
  const envs = new Set([nitro.options.dev ? 'dev' : 'prod', nitro.options.preset, nitro.options.preset === 'nitro-prerender' ? 'prerender' : undefined])
  const renderer = nitro.options.renderer && normalize(nitro.options.renderer)
  const matchesEnv = (env: string | string[] | undefined) => {
    const names = [env].flat().filter(Boolean)
    return names.length === 0 || names.some(name => envs.has(name))
  }
  const handlers = [...nitro.scannedHandlers, ...nitro.options.handlers]
    .filter(h => h.route && !h.middleware && matchesEnv(h.env))
    .map(h => [h.route!, h.method?.toLowerCase() || 'all', !!renderer && normalize(h.handler) === renderer] as [string, string, boolean])
  if (renderer) { handlers.push(['/**', 'all', true]) }
  return handlers
}

/** The module the server runtime matches the route rules in the runtime config of `nitro` with. */
export function getRouteRulesModule (nuxt: Nuxt, nitro: Nitro): string {
  return [
    `export const serverHandlerRoutes = ${JSON.stringify(resolveServerHandlerRoutes(nitro))}`,
    genServerRouteRulesCode(nitro.options.routeRules, !nuxt.options.router.options.sensitive, nuxt.options._payloadRouteRuleKeys, nuxt.options._dynamicPayloadRouteRuleKeys),
    `export const normalizeRouteRulePath = normalizePath`,
    `export const normalizeRouteRuleHandlerPath = normalizeHandlerPath`,
    `export { matchPayloadRouteRuleKeys, matchRouteRuleKeys, routePathReadings }`,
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
  createRawRouter: routes => createRouteRulesRouter(routes.map(route => ({ ...route, route: replaceStarSegments(route.route) })), ''),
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
