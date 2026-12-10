import { defu } from 'defu'
import type { Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'

import { createNormalizedRouteRulesRouter, normalizePathCode } from '../../nuxt/src/core/utils/route-rules.ts'

// bare placeholders only: renaming `:id(\d+)` or `:slug?` would change what they match
const DYNAMIC_SEGMENT_RE = /^(?::[$\w]+|\*)$/

// a name conflicts if another segment carries it and cannot itself be renamed away
function conflictsWithin (segments: string[], name: string, index: number): boolean {
  return segments.some((segment, i) =>
    i !== index &&
    segment.match(/^:([$\w]+)/)?.[1] === name &&
    (i < index || !DYNAMIC_SEGMENT_RE.test(segment)),
  )
}

/**
 * Rename dynamic segments in route rule keys, in place, so sibling segments share a single name.
 * `radix3` keys dynamic segments without their placeholder name, so `/:slug/about` and
 * `/:locale/:slug/about` collide and one silently loses its rules. Rule objects are not mutated:
 * a rule whose `redirect` or `proxy` target is rewritten is replaced with a copy.
 *
 * @internal
 */
export function unifyDynamicRouteRuleSegments (routeRules: Record<string, Record<string, any>>): void {
  const unifiedNames = new Map<string, string>()
  const unified: Array<[string, Record<string, any>]> = []
  let renamed = false

  for (const [route, original] of Object.entries(routeRules)) {
    let rules = original
    const segments = route.split('/')
    const renames = new Map<string, string>()
    for (let index = 1; index < segments.length; index++) {
      const segment = segments[index]!
      if (!DYNAMIC_SEGMENT_RE.test(segment)) { continue }
      const group = segments.slice(0, index).join('/')
      let name = unifiedNames.get(group)
      if (!name) {
        name = segment === '*' ? `_${index}` : segment.slice(1)
        while (conflictsWithin(segments, name, index)) {
          name += '_'
        }
        unifiedNames.set(group, name)
      }
      if (segment === `:${name}` || conflictsWithin(segments, name, index)) { continue }
      segments[index] = `:${name}`
      if (segment !== '*') {
        renames.set(segment.slice(1), name)
      }
    }
    if (renames.size) {
      // redirect/proxy targets reference placeholders by name
      for (const key of ['redirect', 'proxy']) {
        const target = rules[key]
        if (target?.to) {
          rules = { ...rules, [key]: { ...target, to: target.to.replace(/\/:([$\w]+)/g, (match: string, name: string) => renames.has(name) ? `/:${renames.get(name)}` : match) } }
        }
      }
    }
    const key = segments.join('/')
    renamed ||= key !== route
    unified.push([key, rules])
  }

  if (!renamed) { return }

  for (const route of Object.keys(routeRules)) {
    delete routeRules[route]
  }
  for (const [route, rules] of unified) {
    routeRules[route] = route in routeRules ? defu(rules, routeRules[route]) : rules
  }
}

/**
 * The code of `normalizePathCode`, plus `normalizeHandlerPath`, which normalises a path the same
 * way but keeps its dot segments, as h3 does when it routes a request to a handler.
 */
function genServerNormalizePathCode (fold: boolean): string {
  return [
    normalizePathCode,
    `const normalizeHandlerPath = (path) => typeof path === 'string' ? ${fold ? 'foldRouteCase(decodeRoutePath(path))' : 'decodeRoutePath(path)'} : path`,
  ].join('\n')
}

/**
 * The code of {@link genServerNormalizePathCode}, plus `matchRouteRuleKeys`, which returns the keys
 * of `routeRules` whose pattern matches a normalised path, least specific first. The keys are
 * compiled by the same router as the app route rules.
 *
 * @internal
 */
export function genServerRouteRulesCode (routeRules: Record<string, unknown>, fold: boolean): string {
  const routes = Object.keys(routeRules).map(route => ({ route, method: '', data: { key: route } }))
  const matcher = routes.length
    ? createNormalizedRouteRulesRouter(routes, '', fold).compileToString({ matchAll: true, serialize: data => JSON.stringify(data.key) })
    : '() => []'
  return [
    genServerNormalizePathCode(fold),
    `const routeRuleKeysMatcher = ${matcher}`,
    `const matchRouteRuleKeys = path => routeRuleKeysMatcher('', path).map(r => r.data)`,
  ].join('\n')
}

export const ROUTE_RULES_ID = '#internal/nuxt/route-rules.mjs'

/**
 * The module the server runtime matches the route rules in the runtime config of `nitro` with.
 *
 * @internal
 */
export function getRouteRulesModule (nuxt: Nuxt, nitro: Nitro): string {
  return [
    genServerRouteRulesCode(nitro.options.runtimeConfig.nitro?.routeRules ?? nitro.options.routeRules, !nuxt.options.router.options.sensitive),
    `export const normalizeRouteRulePath = path => normalizePath(path, ${!nuxt.options.router.options.sensitive})`,
    `export const normalizeRouteRuleHandlerPath = normalizeHandlerPath`,
    `export { matchAllRouteRules, matchRouteRuleKeys }`,
  ].join('\n')
}
