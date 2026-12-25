import { defu } from 'defu'
import { compareRoutes } from 'rou3'
import { rankRouteRulePatterns } from '@nuxt/kit/internal'
import { normalizeRouteRuleKey } from './route-rules-utils.ts'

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

function isSamePattern (a: string, b: string, fold: boolean): boolean {
  try {
    return compareRoutes(normalizeRouteRuleKey(a, fold), normalizeRouteRuleKey(b, fold)) === 'equal'
  } catch {
    return false
  }
}

/** Whether only their order decides which of two keys that match different paths takes precedence. */
function isSameRank (a: string, b: string, fold: boolean): boolean {
  const patterns = [normalizeRouteRuleKey(a, fold), normalizeRouteRuleKey(b, fold)]
  const ranks = rankRouteRulePatterns(patterns, compareRoutes, 'segment')
  return ranks.get(patterns[0]!) === ranks.get(patterns[1]!)
}

/**
 * Rename dynamic segments in route rule keys, in place, so sibling segments share a single name.
 * `radix3` keys dynamic segments without their placeholder name, so `/:slug/about` and
 * `/:locale/:slug/about` collide and one silently loses its rules. Rule objects are not mutated:
 * a rule whose `redirect` or `proxy` target is rewritten is replaced with a copy.
 *
 * Rules renamed to the same key are merged, with those of a later key taking precedence. If a key
 * of another spelling matches the same paths once normalised (case-folded when `fold` is set), the
 * last of these keys holds the rules of all of them, unless a key between them that matches other
 * paths has the same rank. The `unmatchedKeys`, which the server does not match, are left out of
 * that.
 *
 * Returns the key that holds the rules of each original key.
 *
 * @internal
 */
export function unifyDynamicRouteRuleSegments (routeRules: Record<string, Record<string, any>>, fold: boolean, unmatchedKeys?: Set<string>): Map<string, string> {
  const unifiedNames = new Map<string, string>()
  const unified: Array<[key: string, rules: Record<string, any>, route: string]> = []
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
    unified.push([key, rules, route])
    keys.set(route, key)
  }

  if (!renamed) { return keys }

  for (const route of Object.keys(routeRules)) {
    delete routeRules[route]
  }
  const mergeEntries = (entries: typeof unified) => defu({}, ...entries.map(([, rules]) => rules).reverse())
  const sharedKeys = new Set<string>()
  for (const [key, rules] of unified) {
    if (key in routeRules) { sharedKeys.add(key) }
    routeRules[key] = rules
  }
  for (const sharedKey of sharedKeys) {
    routeRules[sharedKey] = mergeEntries(unified.filter(([key]) => key === sharedKey))
  }

  const matched = unified.filter(([, , route]) => !unmatchedKeys?.has(route))
  for (const sharedKey of sharedKeys) {
    const group = matched.filter(([key]) => key === sharedKey || isSamePattern(key, sharedKey, fold))
    if (group.every(([key]) => key === sharedKey)) { continue }
    const between = matched.slice(matched.indexOf(group[0]!), matched.indexOf(group.at(-1)!))
    if (between.some(entry => !group.includes(entry) && isSameRank(entry[0], sharedKey, fold))) { continue }
    const lastKey = group.at(-1)![0]
    routeRules[lastKey] = mergeEntries(group)
    for (const [, , route] of group) { keys.set(route, lastKey) }
  }
  return keys
}
