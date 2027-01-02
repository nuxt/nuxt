import { defu } from 'defu'
import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import type { NitroRouteRules } from 'nitropack/types'
import { createRouter, toRouteMatcher } from 'radix3'
import { withoutBase } from 'ufo'
import { NUXT_NO_SSR } from 'nuxt/internal/renderer-config'
import { PAYLOAD_REQUESTS, resolvePayloadRequest } from 'nuxt/internal/renderer/payload-request'
import { matchesOtherRules, withoutSharedCaching } from 'nuxt/internal/renderer/route-rule-readings'

import { matchPayloadRouteRuleKeys, matchRouteRuleKeys, normalizeRouteRuleHandlerPath, normalizeRouteRulePath, routePathReadings, serverHandlerRoutes } from '#internal/nuxt/route-rules.mjs'
import { getServedBaseURL } from './base-url'
import { decodeEventPath, encodeEventPath } from './event'

interface RouteRulesReadings {
  /** The rules of every reading of the path. */
  rules: NitroRouteRules
  readings: NitroRouteRules[]
  ambiguous: boolean
}

type RankedKey = ReturnType<typeof matchRouteRuleKeys>[number]

function readRouteRules (path: string, match: (path: string) => RankedKey[]): RouteRulesReadings {
  const routeRules = (useRuntimeConfig().nitro?.routeRules || {}) as Record<string, NitroRouteRules | undefined>
  const merge = (keys: RankedKey[]) => defu({}, ...keys.map(key => routeRules[key.data] || {}).reverse()) as NitroRouteRules
  const paths = routePathReadings(path)
  const resolved = paths.map(reading => match(normalizeRouteRulePath(reading)))
  const asWritten = paths.map(reading => match(normalizeRouteRuleHandlerPath(reading)))
  const readings = [...resolved, ...asWritten]
  const routed = asWritten[0]!
  return {
    rules: merge([...new Set(readings.flat())].sort((a, b) => a.rank - b.rank)),
    readings: readings.map(merge),
    ambiguous: matchesOtherRules(routed, readings),
  }
}

function matchWith (path: string, match: (path: string) => RankedKey[]): NitroRouteRules {
  const { rules, readings, ambiguous } = readRouteRules(path, match)
  return ambiguous ? withoutSharedCaching(rules, readings) : rules
}

function matchPageRouteRules (path: string): NitroRouteRules {
  return matchWith(path, matchRouteRuleKeys)
}

interface HandlerRoute {
  /** Whether each method, or `all`, is handled by the app renderer. */
  handlers: Record<string, boolean>
}

let handlerRouter: { router: ReturnType<typeof createRouter<HandlerRoute>>, matcher: ReturnType<typeof toRouteMatcher>, fallbacks: Set<boolean> } | undefined

/**
 * Whether the h3 router of nitropack dispatches a request for a path without the base URL to the
 * app renderer, or `undefined` when that depends on the requests it has already routed.
 */
function isRendererRequest (method: string, path: string): boolean | undefined {
  if (!handlerRouter) {
    const router = createRouter<HandlerRoute>()
    const routes: Record<string, HandlerRoute> = {}
    for (const [route, routeMethod, renderer] of serverHandlerRoutes) {
      if (!routes[route]) { router.insert(route, routes[route] = { handlers: {} }) }
      routes[route].handlers[routeMethod] = renderer
    }
    const fallbacks = new Set(Object.values(routes).map(route => route.handlers.all).filter(renderer => renderer !== undefined))
    handlerRouter = { router, matcher: toRouteMatcher(router), fallbacks }
  }
  const matched = handlerRouter.router.lookup(path)
  if (!matched?.handlers) { return false }
  const handledBy = (route: HandlerRoute) => route.handlers[method] ?? route.handlers.all
  const handled = handledBy(matched)
  if (handled !== undefined) { return handled }
  const fallbacks = (handlerRouter.matcher.matchAll(path) as HandlerRoute[]).reverse()
  const renderer = fallbacks.map(handledBy).find(renderer => renderer !== undefined)
  // h3 stores the first `all` fallback it finds for any path on the route that path looks up, so
  // a request may take the fallback of an earlier request for another path
  return [...handlerRouter.fallbacks].every(cached => cached === renderer) ? renderer === true : undefined
}

/**
 * Resolve the route rules for a path without the base URL, ignoring any query. Keys and path are decoded,
 * and case-folded unless routing is `sensitive`. A path with dot segments matches the rules
 * for it both with them resolved and as written, which is how h3 routes it to a handler.
 * The payload of a page route matches the rules of that route, with those of `_payload.json` rules
 * for it merged over the rules of the same pattern. A payload URL spelled otherwise also
 * matches the rules for it as a page, without caching and with a `private, no-store`
 * `cache-control` header. With a `method`, a payload URL that h3 dispatches to a handler other than
 * the app renderer matches as a page, and one that h3 may dispatch to either matches both, without
 * caching. The page of a payload URL is the one the renderer resolves from the same path.
 */
export function matchRouteRules (url: string, method?: string): NitroRouteRules {
  const path = url.split('?')[0]!
  const renderedPath = encodeEventPath(path)
  const payloadRequest = PAYLOAD_REQUESTS ? resolvePayloadRequest(renderedPath, route => matchPageRouteRules(decodeEventPath(route)), NUXT_NO_SSR) : undefined
  const renderer = payloadRequest && method ? isRendererRequest(method.toLowerCase(), path) : true
  if (!payloadRequest || renderer === false) { return matchPageRouteRules(path) }
  const payloadRules = matchWith(decodeEventPath(payloadRequest.route), matchPayloadRouteRuleKeys)
  if (renderer && normalizeRouteRuleHandlerPath(renderedPath) === normalizeRouteRuleHandlerPath(payloadRequest.path)) { return payloadRules }
  const page = readRouteRules(path, matchRouteRuleKeys)
  return withoutSharedCaching(defu({}, page.rules, payloadRules) as NitroRouteRules, [...page.readings, payloadRules], true)
}

const STRIP_BASE_KEYS = { redirect: '_redirectStripBase', proxy: '_proxyStripBase' } as const

function withRequestStripBases (rules: NitroRouteRules, path: string, baseURL: string): NitroRouteRules {
  for (const [name, key] of Object.entries(STRIP_BASE_KEYS) as [keyof typeof STRIP_BASE_KEYS, string][]) {
    const options = rules[name] as Record<string, unknown> | undefined
    const stripBase = options?.[key]
    if (typeof stripBase !== 'string') { continue }
    const base = baseURL.replace(/\/$/, '') + stripBase
    const rest = base.split('/').slice(1).reduce(remaining => remaining.replace(/^(?:\/|%2f)+(?:(?!%2f)[^/])*/i, ''), path)
    const prefix = path.slice(0, path.length - rest.length)
    if (prefix !== stripBase && normalizeRouteRulePath(prefix.replace(/%2f/gi, '/').replace(/\/{2,}/g, '/')) === normalizeRouteRulePath(base)) {
      (rules as Record<string, unknown>)[name] = { ...options, [key]: prefix }
    }
  }
  return rules
}

/**
 * Resolve the route rules for a request, as {@link matchRouteRules} does for its path. The
 * strip base of a wildcard `redirect` or `proxy` rule is taken from the request path.
 */
export function resolveRequestRouteRules (event: H3Event): NitroRouteRules {
  const path = event.path.split('?')[0]!
  const baseURL = getServedBaseURL(useRuntimeConfig())
  return withRequestStripBases(matchRouteRules(withoutBase(path, baseURL), event.method), path, baseURL)
}

/** The route rules for a request, reusing those already resolved for it. */
export function getRouteRules (event: H3Event): NitroRouteRules {
  const context = event.context._nitro ||= {}
  return context.routeRules ||= resolveRequestRouteRules(event)
}
