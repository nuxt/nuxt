import { defu } from 'defu'
import { normalize } from 'pathe'
import type { Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitropack/types'
import { dynamicGeneratedPayloadKeys, toPayloadPageRouteRuleKey } from '@nuxt/kit/internal'

import { createNormalizedRouteRulesRouter, normalizePathCode } from '../../nuxt/src/core/utils/route-rules.ts'
import type { RouteRulesRoute } from '../../nuxt/src/core/utils/route-rules.ts'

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
 * a rule whose `redirect` or `proxy` target is rewritten is replaced with a copy. Returns the key
 * each original key was renamed to.
 *
 * @internal
 */
export function unifyDynamicRouteRuleSegments (routeRules: Record<string, Record<string, any>>): Map<string, string> {
  const unifiedNames = new Map<string, string>()
  const unified: Array<[string, Record<string, any>]> = []
  const keys = new Map<string, string>()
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
    keys.set(route, key)
  }

  if (!renamed) { return keys }

  for (const route of Object.keys(routeRules)) {
    delete routeRules[route]
  }
  for (const [route, rules] of unified) {
    routeRules[route] = route in routeRules ? defu(rules, routeRules[route]) : rules
  }
  return keys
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
 * The code of {@link genServerNormalizePathCode}, plus `matchRouteRuleKeys` and
 * `matchPayloadRouteRuleKeys`. Each returns the keys of the route rules in the runtime config that
 * match a normalised path, least specific first: the first through the patterns of `routeRules`,
 * the second, for the page of a payload URL, through the same patterns and each key for a payload
 * URL that is not in `generatedPayloadKeys` keyed by {@link toPayloadPageRouteRuleKey}, after the
 * page keys it shares a pattern with. The runtime config holds `routeRules` with their dynamic
 * segments unified by {@link unifyDynamicRouteRuleSegments}. Neither matches the
 * `dynamicPayloadKeys`, the `generatedPayloadKeys` derived only from keys with a dynamic segment.
 * The keys are compiled by the same router as the app route rules.
 *
 * @internal
 */
export function genServerRouteRulesCode (routeRules: Record<string, Record<string, any>>, fold: boolean, generatedPayloadKeys: string[] = [], dynamicPayloadKeys: string[] = [], payloadFilename = '_payload.json'): string {
  const runtimeKeys = unifyDynamicRouteRuleSegments({ ...routeRules })
  const generated = dynamicGeneratedPayloadKeys(generatedPayloadKeys, dynamicPayloadKeys)
  const routes = Object.keys(routeRules)
    .filter(route => !generated.has(route))
    .map(route => ({ route, method: '', data: { key: runtimeKeys.get(route) ?? route } }))
  const payloadPageRoutes: RouteRulesRoute[] = []
  for (const route of routes) {
    const page = generatedPayloadKeys.includes(route.route) ? undefined : toPayloadPageRouteRuleKey(route.route, fold, 'segment', payloadFilename)
    if (page !== undefined) {
      payloadPageRoutes.push({ ...route, route: page })
    }
  }
  return [
    genServerNormalizePathCode(fold),
    `const routeRuleKeysMatcher = ${compileRouteRuleKeysMatcher(routes, fold)}`,
    `const matchRouteRuleKeys = path => routeRuleKeysMatcher('', path)`,
    ...payloadPageRoutes.length
      ? [
          `const payloadRouteRuleKeysMatcher = ${compileRouteRuleKeysMatcher([...routes, ...payloadPageRoutes], fold)}`,
          `const matchPayloadRouteRuleKeys = path => payloadRouteRuleKeysMatcher('', path)`,
        ]
      : [`const matchPayloadRouteRuleKeys = matchRouteRuleKeys`],
  ].join('\n')
}

function compileRouteRuleKeysMatcher (routes: RouteRulesRoute[], fold: boolean): string {
  return routes.length
    ? createNormalizedRouteRulesRouter(routes, '', fold).compileToString({ serialize: data => JSON.stringify(data.key) })
    : '() => []'
}

export const ROUTE_RULES_ID = '#internal/nuxt/route-rules.mjs'

/**
 * The route, lower-case method (`all` for any) and whether it is the app renderer of each handler
 * that the h3 router of nitropack dispatches requests to, in the order it registers them.
 *
 * @internal
 */
export function resolveServerHandlerRoutes (nitro: Nitro): Array<[route: string, method: string, renderer: boolean]> {
  const envs = new Set([nitro.options.dev ? 'dev' : 'prod', nitro.options.preset, nitro.options.preset === 'nitro-prerender' ? 'prerender' : undefined])
  const renderer = nitro.options.renderer && normalize(nitro.options.renderer)
  const matchesEnv = (env: string | string[] | undefined) => {
    const names = [env].flat().filter(Boolean)
    return names.length === 0 || names.some(name => envs.has(name))
  }
  const handlers = [...nitro.scannedHandlers, ...nitro.options.handlers]
    .filter(h => h.route && !h.middleware && matchesEnv(h.env))
    .map(h => [h.route!, h.method?.toLowerCase() || 'all', !!renderer && normalize(h.handler) === renderer] as [string, string, boolean])
  if (renderer) { handlers.push(['/**', 'all', true]) }
  return handlers
}

/**
 * The module the server runtime matches the route rules in the runtime config of `nitro` with.
 *
 * @internal
 */
export function getRouteRulesModule (nuxt: Nuxt, nitro: Nitro): string {
  const payloadFilename = nuxt.options.experimental.renderJsonPayloads ? '_payload.json' : '_payload.js'
  return [
    `export const serverHandlerRoutes = ${JSON.stringify(resolveServerHandlerRoutes(nitro))}`,
    genServerRouteRulesCode(nitro.options.routeRules as Record<string, Record<string, any>>, !nuxt.options.router.options.sensitive, nuxt.options._payloadRouteRuleKeys, nuxt.options._dynamicPayloadRouteRuleKeys, payloadFilename),
    `export const normalizeRouteRulePath = path => normalizePath(path, ${!nuxt.options.router.options.sensitive})`,
    `export const normalizeRouteRuleHandlerPath = normalizeHandlerPath`,
    `export { matchPayloadRouteRuleKeys, matchRouteRuleKeys, routePathReadings }`,
  ].join('\n')
}
