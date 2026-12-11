import { definePlugin } from 'nitro'
import { getRouteRules } from 'nitro/app'
import type { H3Event } from 'nitro/h3'
import { getServedReadingRouteRules, getServedRouteRules } from '#nitro/virtual/routing'
import { readRuleHeader, withoutSharedCaching } from 'nuxt/internal/renderer/route-rule-readings'

import { getReadingRouteRules, setReadingRouteRules, setServedRouteRules } from '../utils/route-rule-readings'

type RouteRules = Record<string, any>

const AGREED_HEADER_RE = /^(?:cache-control$|access-control-)/
const readingRules = new WeakMap<RouteRules, RouteRules | null>()
const directReadingRules = new WeakMap<RouteRules, RouteRules | null>()

/**
 * h3 matches rules for several readings of a request path. When the rules a request for a reading
 * is served with differ from those h3 applies, the request gets the rules {@link withoutSharedCaching} resolves,
 * with `cache-control: private, no-store` when a `cache` rule applies, and its response is sent
 * with their `cache-control` and `access-control-*` headers, and without the `access-control-*`
 * headers of a `cors` rule they leave out.
 */
export default definePlugin((nitroApp) => {
  setServedRouteRules(nitroApp, getServedRouteRules)
  nitroApp.hooks?.hook('request', (event) => {
    const { req, url, context } = event as H3Event
    const rules = resolveReadingRouteRules(req.method, url.pathname)
    if (rules) {
      setReadingRouteRules(context, rules)
    }
  })
  nitroApp.hooks?.hook('response', (response, event) => {
    const { context } = event as H3Event
    const rules = getReadingRouteRules(context)
    if (!rules) { return }
    const applied = { headers: context.routeRules?.headers }
    const names = new Set([...Object.keys(applied.headers || {}), ...Object.keys(rules.headers || {})].map(name => name.toLowerCase()))
    for (const name of names) {
      const value = readRuleHeader(rules, name)
      const appliedValue = readRuleHeader(applied, name)
      if (!AGREED_HEADER_RE.test(name) || value === appliedValue) { continue }
      if (value !== undefined) {
        response.headers.set(name, value)
      } else if (response.headers.get(name) === appliedValue) {
        response.headers.delete(name)
      }
    }
    if (context.routeRules?.cors && !rules.cors) {
      for (const name of [...response.headers.keys()]) {
        if (name.startsWith('access-control-') && readRuleHeader(rules, name) === undefined) {
          response.headers.delete(name)
        }
      }
    }
  })
})

/**
 * A reading spelled as the path is, up to the case and decoding of escapes other than those of
 * reserved characters, resolves to the rules h3 applies to a request for it. Any other reading
 * resolves to the rules a request for it is served with.
 */
function resolveReadingRouteRules (method: string, path: string): RouteRules | undefined {
  const spelling = readSpelling(path)
  return resolveRules(method, path, readingRules, (method, reading) => readSpelling(reading) === spelling ? getRouteRules(method, reading).routeRules as RouteRules : servedRouteRules(method, reading))
}

function servedRouteRules (method: string, path: string): RouteRules {
  return resolveRules(method, path, directReadingRules) ?? getRouteRules(method, path).routeRules as RouteRules
}

const ESCAPE_RE = /%[\da-f]{2}/gi

function readSpelling (path: string): string {
  try {
    return decodeURI(path.replace(ESCAPE_RE, escape => escape.toUpperCase()))
  } catch {
    return path
  }
}

function resolveRules (method: string, path: string, cache: WeakMap<RouteRules, RouteRules | null>, serve?: (method: string, reading: string) => RouteRules): RouteRules | undefined {
  const applied = getRouteRules(method, path).routeRules as RouteRules
  let rules = cache.get(applied)
  if (rules === undefined) {
    const readings = getServedReadingRouteRules(method, path, serve) as RouteRules[]
    rules = readings.every(reading => isSameRules(reading, applied)) ? null : withoutSharedCaching(applied, [...readings, applied], !!applied.cache)
    cache.set(applied, rules)
  }
  return rules ?? undefined
}

function isSameRules (a: RouteRules, b: RouteRules): boolean {
  const names = Object.keys(a)
  return names.length === Object.keys(b).length && names.every(name => JSON.stringify(a[name]) === JSON.stringify(b[name]))
}
