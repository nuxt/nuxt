import { defu } from 'defu'
import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import type { NitroRouteRules } from 'nitropack/types'
import { withoutBase } from 'ufo'
import { NUXT_NO_SSR } from 'nuxt/internal/renderer-config'
import { resolvePayloadRequest } from 'nuxt/internal/renderer/payload-request'

import { matchAllRouteRules, matchPayloadRouteRuleKeys, matchRouteRuleKeys, normalizeRouteRuleHandlerPath, normalizeRouteRulePath } from '#internal/nuxt/route-rules.mjs'
import { getServedBaseURL } from './base-url'

const CACHE_RULE_NAMES = ['cache', 'swr', 'isr'] as const
const UNCACHED_RULES: NitroRouteRules = { headers: { 'cache-control': 'private, no-store' } }

interface RouteRulesReadings {
  /** The rules of every reading of the path. */
  rules: NitroRouteRules
  /** The rules of the path as written, the reading h3 routes by. */
  rendered: NitroRouteRules
  readings: NitroRouteRules[]
  ambiguous: boolean
}

function readRouteRules (path: string, match: (path: string) => string[]): RouteRulesReadings {
  const routeRules = (useRuntimeConfig().nitro?.routeRules || {}) as Record<string, NitroRouteRules | undefined>
  const merge = (keys: string[]) => defu({}, ...[...keys].reverse().map(key => routeRules[key] || {})) as NitroRouteRules
  const resolved = matchAllRouteRules(path => [match(normalizeRouteRulePath(path))], path)
  const asWritten = matchAllRouteRules(path => [match(normalizeRouteRuleHandlerPath(path))], path)
  const readings = [...resolved, ...asWritten]
  const routed = asWritten[0]!
  return {
    rules: merge([...new Set(readings.flat())]),
    rendered: merge(routed),
    readings: readings.map(merge),
    ambiguous: readings.some(keys => keys.length !== routed.length || keys.some(key => !routed.includes(key))),
  }
}

function matchWith (path: string, match: (path: string) => string[]): NitroRouteRules {
  const { rules, rendered, readings, ambiguous } = readRouteRules(path, match)
  return ambiguous ? withoutSharedCaching(rules, rendered, readings) : rules
}

/**
 * The rules for a path whose readings match different rules: never cached, `ssr` off when any
 * reading turns it off, and a `cache-control` header only from the rules of the page it renders.
 */
function withoutSharedCaching (rules: NitroRouteRules, rendered: NitroRouteRules, readings: NitroRouteRules[]): NitroRouteRules {
  const result: Record<string, any> = { ...rules }
  for (const name of CACHE_RULE_NAMES) {
    if (result[name]) { delete result[name] }
  }
  if (readings.some(reading => reading.ssr === false)) { result.ssr = false }
  const headers = Object.entries((result.headers || {}) as Record<string, string>).filter(([name]) => name.toLowerCase() !== 'cache-control')
  headers.push(...Object.entries(rendered.headers || {}).filter(([name]) => name.toLowerCase() === 'cache-control'))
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

/**
 * Resolve the route rules for a path without the base URL. Keys and path are decoded,
 * and case-folded unless routing is `sensitive`. A path with dot segments matches the rules
 * for it both with them resolved and as written, which is how h3 routes it to a handler.
 * The payload of a page route matches at the `_payload.json` path of that route: the rules
 * matching the route, and those of `_payload.json` rules. A payload URL spelled otherwise also
 * matches the rules for it as a page, without caching and with a `private, no-store`
 * `cache-control` header.
 */
export function matchRouteRules (path: string): NitroRouteRules {
  const payloadRequest = resolvePayloadRequest(path, matchPageRouteRules, NUXT_NO_SSR)
  if (!payloadRequest) { return matchPageRouteRules(path) }
  const payloadRules = matchWith(payloadRequest.path, matchPayloadRouteRuleKeys)
  if (normalizeRouteRuleHandlerPath(path.split('?')[0]!) === normalizeRouteRuleHandlerPath(payloadRequest.path)) { return payloadRules }
  const page = readRouteRules(path, matchRouteRuleKeys)
  return withoutSharedCaching(defu({}, page.rules, payloadRules) as NitroRouteRules, UNCACHED_RULES, [...page.readings, payloadRules])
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
  return withRequestStripBases(matchRouteRules(withoutBase(path, baseURL)), path, baseURL)
}

/** The route rules for a request, reusing those already resolved for it. */
export function getRouteRules (event: H3Event): NitroRouteRules {
  const context = event.context._nitro ||= {}
  return context.routeRules ||= resolveRequestRouteRules(event)
}
