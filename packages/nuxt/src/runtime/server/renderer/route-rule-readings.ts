import { NUXT_CSP } from 'nuxt/internal/renderer-config'

const CACHE_RULE_NAMES = ['cache', 'swr', 'isr'] as const
const UNCACHED = 'private, no-store'
const AGREED_HEADER_RE = /^(?:cache-control$|access-control-)/i

type RouteRules = Record<string, any>

/** Whether any of `readings` matches a different set of rules than `served`. */
export function matchesOtherRules<T> (served: T[], readings: T[][]): boolean {
  return readings.some(keys => keys.length !== served.length || keys.some(key => !served.includes(key)))
}

/**
 * The rules for a path whose readings match different rules: never cached, `ssr` off when any
 * reading turns it off, a `cors` rule and `cache-control` and `access-control-*` headers only
 * where every reading agrees, with `cache-control: private, no-store` otherwise or when `uncached` is set.
 * Of several spellings of a header, the last is the value a response gets. When the readings match
 * different CSP rules, `~cspReadings` keeps the CSP rules of each reading, so that the renderer
 * enforces the policy of every reading rather than one merged from all of them.
 */
export function withoutSharedCaching<T extends RouteRules> (rules: T, readings: RouteRules[], uncached = false): T {
  const result: RouteRules = { ...rules }
  for (const name of CACHE_RULE_NAMES) {
    if (result[name]) { delete result[name] }
  }
  if (readings.some(reading => reading.ssr === false)) { result.ssr = false }
  if (NUXT_CSP) {
    const cspReadings = readings.map(reading => JSON.stringify(reading['~cspRules'] ?? {}))
    if (cspReadings.some(reading => reading !== cspReadings[0])) {
      result['~cspReadings'] = [...new Set(cspReadings)].map(reading => JSON.parse(reading))
    }
  }
  if (result.cors && readings.some(reading => JSON.stringify(reading.cors) !== JSON.stringify(result.cors))) { delete result.cors }
  const agreed = (name: string) => readings.every(reading => readRuleHeader(reading, name) === readRuleHeader(result, name))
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
  return result as T
}

/** The value a response gets for the header `name` (lower-case) of a `headers` rule. */
export function readRuleHeader (rules: RouteRules, name: string): string | undefined {
  return Object.entries((rules.headers || {}) as Record<string, string>).reverse().find(([header]) => header.toLowerCase() === name)?.[1]
}
