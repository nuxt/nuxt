import { defu } from 'defu'
import type { H3Event } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import type { NitroRouteRules } from 'nitropack/types'
import { withoutBase } from 'ufo'
import { NUXT_NO_SSR } from 'nuxt/internal/renderer-config'
import { resolvePayloadRequest } from 'nuxt/internal/renderer/payload-request'

import { matchAllRouteRules, matchPayloadRouteRuleKeys, matchRouteRuleKeys, normalizeRouteRuleHandlerPath, normalizeRouteRulePath } from '#internal/nuxt/route-rules.mjs'
import { getServedBaseURL } from './base-url'

function matchWith (path: string, match: (path: string) => string[]): NitroRouteRules {
  const keys = matchAllRouteRules(path => match(normalizeRouteRulePath(path)), path)
  for (const key of matchAllRouteRules(path => match(normalizeRouteRuleHandlerPath(path)), path)) {
    if (!keys.includes(key)) { keys.push(key) }
  }
  const routeRules = (useRuntimeConfig().nitro?.routeRules || {}) as Record<string, NitroRouteRules | undefined>
  return defu({}, ...keys.reverse().map(key => routeRules[key] || {})) as NitroRouteRules
}

function matchPageRouteRules (path: string): NitroRouteRules {
  return matchWith(path, matchRouteRuleKeys)
}

/**
 * Resolve the route rules for a path without the base URL. Keys and path are decoded,
 * and case-folded unless routing is `sensitive`. A path with dot segments matches the rules
 * for it both with them resolved and as written, which is how h3 routes it to a handler.
 * The payload of a page route matches at the `_payload.json` path of that route: the rules
 * matching the route, and those of `_payload.json` rules.
 */
export function matchRouteRules (path: string): NitroRouteRules {
  const payloadRequest = resolvePayloadRequest(path, matchPageRouteRules, NUXT_NO_SSR)
  return payloadRequest ? matchWith(payloadRequest.path, matchPayloadRouteRuleKeys) : matchPageRouteRules(path)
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
