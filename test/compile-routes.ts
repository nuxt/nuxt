import { createRouterMatcher } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { MatcherPatternPathDynamic, MatcherPatternPathStatic, normalizeRouteRecord } from 'vue-router/experimental'
import type { EXPERIMENTAL_RouteRecordNormalized_Matchable, MatcherPatternPath } from 'vue-router/experimental'

/**
 * Compiles classic route records into records of the experimental router, for tests that define
 * routes at runtime. Nuxt itself compiles the page routes at build time.
 */

type ClassicMatcher = ReturnType<ReturnType<typeof createRouterMatcher>['getRoutes']>[number]
type Record = EXPERIMENTAL_RouteRecordNormalized_Matchable

const PARAM_RE = /:(\w+)(?:\(((?:\\.|[^\\)])*)\))?([*+?])?/g

function pathParts (path: string) {
  return path.replace(/^\//, '').split('/').map((segment) => {
    const parts: Array<string | 0 | 1> = []
    let last = 0
    for (const match of segment.matchAll(PARAM_RE)) {
      if (match.index > last) { parts.push(segment.slice(last, match.index)) }
      // 0 keeps the slashes of a param with a custom regexp
      parts.push(match[2] ? 0 : 1)
      last = match.index + match[0].length
    }
    if (last < segment.length || !parts.length) { parts.push(segment.slice(last)) }
    return parts.length === 1 ? parts[0]! : parts
  })
}

function pathMatcher (m: ClassicMatcher) {
  const path = m.record.path
  if (!m.keys.length) { return new MatcherPatternPathStatic(path) }
  const isSplat = path.endsWith('(.*)*') || path.endsWith('(.*)')
  const params = Object.fromEntries(m.keys.map(key => [key.name, key.repeatable || key.optional ? [undefined, key.repeatable, key.optional] : []]))
  // `null` keeps the trailing slash a catch-all matched
  return new MatcherPatternPathDynamic(m.re, params as any, pathParts(path), isSplat ? null : false)
}

/** Compiles classic records, ranked as the classic router would rank them. */
export function compileRoutes (routes: RouteRecordRaw[]): Record[] {
  const ranked = createRouterMatcher(routes, { strict: false, sensitive: true }).getRoutes()
  const records = new Map<ClassicMatcher, Record>()
  // records of the same path share their matcher, as in the routes Nuxt generates
  const matchers = new Map<string, MatcherPatternPath>()
  const pathMatcherFor = (m: ClassicMatcher) => {
    let matcher = matchers.get(m.record.path)
    if (!matcher) { matchers.set(m.record.path, matcher = pathMatcher(m)) }
    return matcher
  }
  const toRecord = (m: ClassicMatcher): Record => {
    let record = records.get(m)
    if (record) { return record }
    const { name, meta, redirect, components, props, aliasOf } = m.record
    const parent = m.parent ? toRecord(m.parent) : undefined
    const original = aliasOf && toRecord(ranked.find(other => other.record === aliasOf)!)
    record = normalizeRouteRecord((original
      // an alias shares everything but its path and position in the tree with the original
      ? { ...original, path: pathMatcherFor(m), parent, aliasOf: original }
      : {
          name,
          meta,
          ...redirect !== undefined ? { redirect } : {},
          ...components ? { components, props } : {},
          path: pathMatcherFor(m),
          parent,
        }) as any) as unknown as Record
    records.set(m, record)
    return record
  }
  return ranked.map(toRecord)
}
