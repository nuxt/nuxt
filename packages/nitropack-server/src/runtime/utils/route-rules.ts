import { defu } from 'defu'
import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import type { NitroRouteRules } from 'nitropack/types'
import { createRouter, toRouteMatcher } from 'radix3'
import { withoutBase } from 'ufo'
import { NUXT_NO_SSR } from 'nuxt/internal/renderer-config'
import { PAYLOAD_REQUESTS, resolvePayloadRequest } from 'nuxt/internal/renderer/payload-request'

import { matchPayloadRouteRuleKeys, matchRouteRuleKeys, normalizeRouteRuleHandlerPath, normalizeRouteRulePath, routePathReadings, serverHandlerRoutes } from '#internal/nuxt/route-rules.mjs'
import { getServedBaseURL } from './base-url'

const CACHE_RULE_NAMES = ['cache', 'swr', 'isr'] as const
const UNCACHED = 'private, no-store'
const AGREED_HEADER_RE = /^(?:cache-control$|access-control-)/i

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
    ambiguous: readings.some(keys => keys.length !== routed.length || keys.some(key => !routed.includes(key))),
  }
}

function matchWith (path: string, match: (path: string) => RankedKey[]): NitroRouteRules {
  const { rules, readings, ambiguous } = readRouteRules(path, match)
  return ambiguous ? withoutSharedCaching(rules, readings) : rules
}

/**
 * The rules for a path whose readings match different rules: never cached, `ssr` off when any
 * reading turns it off, and `cache-control` and `access-control-*` headers only where every
 * reading agrees, with `cache-control: private, no-store` otherwise or when `uncached` is set.
 * Of several spellings of a header, the last is the value a response gets.
 */
function withoutSharedCaching (rules: NitroRouteRules, readings: NitroRouteRules[], uncached = false): NitroRouteRules {
  const result: Record<string, any> = { ...rules }
  for (const name of CACHE_RULE_NAMES) {
    if (result[name]) { delete result[name] }
  }
  if (readings.some(reading => reading.ssr === false)) { result.ssr = false }
  const readingHeader = (reading: NitroRouteRules, name: string) => Object.entries(reading.headers || {}).reverse().find(([header]) => header.toLowerCase() === name)?.[1]
  const agreed = (name: string) => readings.every(reading => readingHeader(reading, name) === readingHeader(result, name))
  const headers = Object.entries((result.headers || {}) as Record<string, string>).filter(([name]) => {
    const header = name.toLowerCase()
    return !AGREED_HEADER_RE.test(header) || (agreed(header) && !(uncached && header === 'cache-control'))
  })
  if (uncached || !agreed('cache-control')) { headers.push(['cache-control', UNCACHED]) }
  if (headers.length) {
    result.headers = Object.fromEntries(headers)
  } else {
    delete result.headers
  }
  return result
}

function matchPageRouteRules (path: string): NitroRouteRules {
  return matchWith(path, matchRouteRuleKeys)
}

interface HandlerRoute {
  /** Whether each method, or `all`, is handled by the app renderer. */
  handlers: Record<string, boolean>
}

let handlerRouter: { router: ReturnType<typeof createRouter<HandlerRoute>>, matcher: ReturnType<typeof toRouteMatcher> } | undefined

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
    handlerRouter = { router, matcher: toRouteMatcher(router) }
  }
  const matched = handlerRouter.router.lookup(path)
  if (!matched) { return false }
  const handledBy = (route: HandlerRoute) => route.handlers[method] ?? route.handlers.all
  const handled = handledBy(matched)
  if (handled !== undefined) { return handled }
  const fallbacks = (handlerRouter.matcher.matchAll(path) as HandlerRoute[]).reverse()
  const renderer = fallbacks.map(handledBy).find(renderer => renderer !== undefined)
  // h3 stores the first `all` fallback on the matched route, so requests of any method may take it once one method has
  const cached = fallbacks.map(route => route.handlers.all).find(renderer => renderer !== undefined)
  return cached === undefined || cached === renderer ? renderer === true : undefined
}

/**
 * Resolve the route rules for a path without the base URL, ignoring any query. Keys and path are decoded,
 * and case-folded unless routing is `sensitive`. A path with dot segments matches the rules
 * for it both with them resolved and as written, which is how h3 routes it to a handler.
 * The payload of a page route matches at the `_payload.json` path of that route: the rules
 * matching the route, and those of `_payload.json` rules. A payload URL spelled otherwise also
 * matches the rules for it as a page, without caching and with a `private, no-store`
 * `cache-control` header. With a `method`, a payload URL that h3 dispatches to a handler other than
 * the app renderer matches as a page, and one that h3 may dispatch to either matches both, without
 * caching.
 */
export function matchRouteRules (url: string, method?: string): NitroRouteRules {
  const path = url.split('?')[0]!
  const payloadRequest = PAYLOAD_REQUESTS ? resolvePayloadRequest(path, matchPageRouteRules, NUXT_NO_SSR) : undefined
  const renderer = payloadRequest && method ? isRendererRequest(method.toLowerCase(), path) : true
  if (!payloadRequest || renderer === false) { return matchPageRouteRules(path) }
  const payloadRules = matchWith(payloadRequest.path, matchPayloadRouteRuleKeys)
  if (renderer && normalizeRouteRuleHandlerPath(path) === normalizeRouteRuleHandlerPath(payloadRequest.path)) { return payloadRules }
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
