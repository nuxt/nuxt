// packages/nitropack-server/src/route-rules-matching.ts at c8b90672be, verbatim apart from this header and import specifiers.
import { addRoute, createRouter, findRoute } from 'rou3'
import type { NitroInstance } from '@nuxt/schema'
import { pageDiagnostics } from '@nuxt/kit/internal'
import { decodeRoutePath, foldRouteCase, matchAllRouteRules } from '../../../../test/route-rules-main-oracle/kit/route-path.ts'
import type { RouteRulesMatching } from '../../../../test/route-rules-main-oracle/kit/route-rules-matching.ts'
import type { RouteRulesRoute } from '../../../../test/route-rules-main-oracle/kit/route-rules.ts'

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
export function genServerNormalizePathCode (fold: boolean): string {
  return [
    genNormalizePathCode(fold),
    `const normalizeHandlerPath = (path) => typeof path === 'string' ? ${fold ? 'foldRouteCase(decodeRoutePath(path))' : 'decodeRoutePath(path)'} : path`,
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
