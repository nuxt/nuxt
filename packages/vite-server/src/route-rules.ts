import { addTemplate, logger } from '@nuxt/kit'
import { resolveModulePath } from 'exsolve'
import type { Nuxt } from '@nuxt/schema'

import { createNormalizedRouteRulesRouter, normalizePathCode, resolveRouteRules, resolveRouteRulesRoutes } from '../../nuxt/src/core/utils/route-rules.ts'

/**
 * Rules an HTTP layer handles, which this builder reports as unsupported. The matcher leaves
 * them out: the renderer reads `cache` when no page matches the request.
 */
export const SERVER_ONLY_RULES = new Set(['cache', 'swr', 'isr', 'proxy', 'cors'])

const defuPath = resolveModulePath('defu', { try: true, from: import.meta.url }) ?? 'defu'
const routeRuleReadingsPath = 'nuxt/internal/renderer/route-rule-readings'

const warnedRules = new WeakMap<Nuxt, Set<string>>()

const READING_HEADER_RE = /^(?:cache-control$|access-control-)/i

const isSetRule = (value: unknown) => value !== undefined && value !== false

/**
 * Whether any of `rules` sets a rule that the rules for a path whose readings match different
 * rules can drop or override: `cache`, `swr`, `isr` or `cors`, an `ssr` other than `true`, or a
 * `cache-control` or `access-control-*` header.
 */
export function needsRouteRuleReadings (rules: unknown[]): boolean {
  return rules.some((rule) => {
    if (rule === undefined || rule === null) { return false }
    if (typeof rule !== 'object') { return true }
    const { cache, swr, isr, cors, ssr, headers } = rule as Record<string, unknown>
    if (isSetRule(cache) || isSetRule(swr) || isSetRule(isr) || isSetRule(cors)) { return true }
    if (ssr !== undefined && ssr !== true) { return true }
    if (headers === undefined || headers === null) { return false }
    return typeof headers !== 'object' || Object.keys(headers).some(name => READING_HEADER_RE.test(name))
  })
}

/**
 * Build-time matcher over the resolved route rules, looked up by a path without the base URL:
 * the routes the build reasons about (page routes, prerender seeds) are written that way.
 */
export function createRouteRulesMatcher (nuxt: Nuxt): (path: string) => Record<string, any> {
  const fold = !nuxt.options.router.options.sensitive
  const router = createNormalizedRouteRulesRouter(resolveRouteRulesRoutes(nuxt).routes, '', fold)
  return path => resolveRouteRules(router, path, fold)
}

/**
 * Emit the matcher the server bundle resolves rules through, so that a render and the
 * handler in front of it read the same rules the build compiled.
 *
 * Every JSON-serialisable rule is emitted, not only the ones this builder acts on: a module
 * declares its own keys through `RouteRuleConfigExtensions`, and a renderer plugin reads them
 * back through `getRouteRules()`. Outside development, the rules for a path whose readings match
 * different rules are only adjusted when {@link needsRouteRuleReadings} holds for the rules.
 */
export function addRouteRulesTemplate (): string {
  const { dst } = addTemplate({
    filename: 'vite-server/route-rules.mjs',
    write: true,
    getContents: ({ nuxt }) => {
      const fold = !nuxt.options.router.options.sensitive
      const { routes, baseURL } = resolveRouteRulesRoutes(nuxt)
      const basePrefix = baseURL.endsWith('/') ? baseURL.slice(0, -1) : baseURL
      const matcher = createNormalizedRouteRulesRouter(routes, baseURL, fold).compileToString({
        serialize: rules => `{${Object.entries(rules)
          .flatMap(([name, value]) => {
            if (name === '__proto__' || SERVER_ONLY_RULES.has(name)) { return [] }
            const json = serializeRule(nuxt, name, name === 'redirect' ? withRedirectBase(value, basePrefix) : value)
            return json === undefined ? [] : [`${JSON.stringify(name)}: ${json}`]
          })
          .join(',')}}`,
      })
      const readings = nuxt.options.dev || needsRouteRuleReadings(routes.map(route => route.data))
      return [
        `import { defu } from ${JSON.stringify(defuPath)}`,
        ...readings ? [`import { matchesOtherRules, withoutSharedCaching } from ${JSON.stringify(routeRuleReadingsPath)}`] : [],
        `const matcher = ${matcher}`,
        normalizePathCode,
        `const merge = matched => defu({}, ...matched.map(r => r.data).reverse())`,
        `export default (path) => {`,
        ...readings
          ? [
              `  const readings = []`,
              `  const match = (reading) => {`,
              `    const matched = matcher('', normalizePath(reading, ${fold}))`,
              `    readings.push(matched)`,
              `    return matched`,
              `  }`,
              `  const rules = mergeAllRouteRules(match, path, merge)`,
              `  return matchesOtherRules(readings[0], readings) ? withoutSharedCaching(rules, readings.map(merge)) : rules`,
            ]
          : [`  return mergeAllRouteRules(reading => matcher('', normalizePath(reading, ${fold})), path, merge)`],
        `}`,
      ].join('\n')
    },
  })
  return dst
}

/**
 * Whether a rule value can be written into the compiled matcher as an object literal. A
 * function, a class instance, a non-finite number, or a container that holds itself cannot,
 * since JSON has no representation for it. `undefined` is tolerated: `JSON.stringify` writes
 * it as a missing property, or as `null` in an array.
 *
 * `ancestors` holds the containers on the path down to `value`, so a container met twice while
 * descending is a cycle rather than a value to walk again, while a value referenced twice side
 * by side is accepted.
 */
function isSerializable (value: unknown, ancestors: Set<unknown> = new Set()): boolean {
  if (value === undefined || value === null || typeof value === 'string' || typeof value === 'boolean') { return true }
  if (typeof value === 'number') { return Number.isFinite(value) }
  if (typeof value !== 'object') { return false }
  if (ancestors.has(value)) { return false }
  const proto = Object.getPrototypeOf(value)
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) { return false }

  ancestors.add(value)
  const serializable = Array.isArray(value)
    ? value.every(item => isSerializable(item, ancestors))
    : Object.entries(value).every(([key, item]) => key !== '__proto__' && isSerializable(item, ancestors))
  ancestors.delete(value)
  return serializable
}

function serializeRule (nuxt: Nuxt, name: string, value: unknown): string | undefined {
  if (value === undefined) { return undefined }

  try {
    if (isSerializable(value)) { return JSON.stringify(value) }
  } catch {
    // a getter or a `toJSON` that throws leaves nothing to write
  }

  const warned = warnedRules.get(nuxt) ?? warnedRules.set(nuxt, new Set()).get(nuxt)!
  if (!warned.has(name)) {
    warned.add(name)
    logger.warn(`[nuxt:vite-server] Route rule \`${name}\` is not JSON-serialisable, so it is left out of the rules a request is matched against.`)
  }
  return undefined
}

function withRedirectBase (redirect: unknown, prefix: string): unknown {
  if (!prefix || !redirect || typeof redirect !== 'object' || typeof (redirect as { base?: unknown }).base !== 'string') { return redirect }
  return { ...redirect, base: prefix + (redirect as { base: string }).base }
}
