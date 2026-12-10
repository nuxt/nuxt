import { defu } from 'defu'
import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import type { NitroRouteRules } from 'nitropack/types'
import { createRouter, toRouteMatcher } from 'radix3'
import type { RouteMatcher } from 'radix3'
import { withoutBase } from 'ufo'
import { NUXT_NO_SSR } from 'nuxt/internal/renderer-config'
import { PAYLOAD_FILENAME, resolvePayloadRequest } from 'nuxt/internal/renderer/payload-request'

import { matchAllRouteRules, normalizeRouteRuleHandlerPath, normalizeRouteRulePath } from '#internal/nuxt/route-rules.mjs'

const PAYLOAD_SUFFIX = `/${PAYLOAD_FILENAME}`

let matchers: { all: RouteMatcher, payload: RouteMatcher } | undefined

function getMatchers (): { all: RouteMatcher, payload: RouteMatcher } {
  if (!matchers) {
    const routes: Record<string, NitroRouteRules> = {}
    const payloadRoutes: Record<string, NitroRouteRules> = {}
    for (const [route, rules] of Object.entries(useRuntimeConfig().nitro?.routeRules || {})) {
      const key = normalizeRouteRulePath(route)
      routes[key] = rules as NitroRouteRules
      if (key.endsWith(PAYLOAD_SUFFIX)) {
        payloadRoutes[key] = rules as NitroRouteRules
      }
    }
    matchers = { all: toRouteMatcher(createRouter({ routes })), payload: toRouteMatcher(createRouter({ routes: payloadRoutes })) }
  }
  return matchers
}

function matchWith (matcher: RouteMatcher, path: string): NitroRouteRules {
  const matches = matchAllRouteRules(path => matcher.matchAll(normalizeRouteRulePath(path)), path)
  for (const rules of matchAllRouteRules(path => matcher.matchAll(normalizeRouteRuleHandlerPath(path)), path)) {
    if (!matches.includes(rules)) { matches.push(rules) }
  }
  return defu({}, ...matches.reverse()) as NitroRouteRules
}

/**
 * Resolve the route rules for a path without the base URL. Keys and path are decoded,
 * and case-folded unless routing is `sensitive`. A path with dot segments matches the rules
 * for it both with them resolved and as written, which is how h3 routes it to a handler.
 */
export function matchRouteRules (path: string): NitroRouteRules {
  return matchWith(getMatchers().all, path)
}

/**
 * Resolve the route rules for a path without the base URL. The payload of a page route
 * resolves the rules of that route, with those of its payload rules over them.
 */
export function matchRequestRouteRules (path: string): NitroRouteRules {
  const payloadRequest = resolvePayloadRequest(path, matchRouteRules, NUXT_NO_SSR)
  return payloadRequest ? defu(matchWith(getMatchers().payload, path), payloadRequest.rules) as NitroRouteRules : matchRouteRules(path)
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
 * Resolve the route rules for a request, as {@link matchRequestRouteRules} does for its path. The
 * strip base of a wildcard `redirect` or `proxy` rule is taken from the request path.
 */
export function resolveRequestRouteRules (event: H3Event): NitroRouteRules {
  const path = event.path.split('?')[0]!
  const baseURL = useRuntimeConfig().app.baseURL
  return withRequestStripBases(matchRequestRouteRules(withoutBase(path, baseURL)), path, baseURL)
}

/** The route rules for a request, reusing those already resolved for it. */
export function getRouteRules (event: H3Event): NitroRouteRules {
  const context = event.context._nitro ||= {}
  return context.routeRules ||= resolveRequestRouteRules(event)
}
