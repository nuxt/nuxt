import { createRouterMatcher } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { comparePathScore, compileStringPathMatcher } from 'vue-router/unplugin'
import { MatcherPatternPathDynamic, MatcherPatternPathStatic, normalizeRouteRecord } from 'vue-router/experimental'
import type { EXPERIMENTAL_RouteRecordNormalized_Matchable, MatcherPatternPath } from 'vue-router/experimental'

/**
 * Compiles classic route records into records of the experimental router, for tests that define
 * routes at runtime. Nuxt itself compiles the page routes at build time.
 */

type ClassicMatcher = ReturnType<ReturnType<typeof createRouterMatcher>['getRoutes']>[number]
type Record = EXPERIMENTAL_RouteRecordNormalized_Matchable

const matcherClasses = { MatcherPatternPathDynamic, MatcherPatternPathStatic }

function compile (path: string) {
  const { code, imports, score } = compileStringPathMatcher(path, { caseSensitive: true, trailingSlash: 'ignore' })
  const matcher = new Function(...imports, `return ${code}`)(...imports.map(name => matcherClasses[name as keyof typeof matcherClasses])) as MatcherPatternPath
  return { matcher, score }
}

/** Compiles classic records, ranked as Nuxt ranks the page routes. */
export function compileRoutes (routes: RouteRecordRaw[]): Record[] {
  // records of the same path share their matcher, as in the routes Nuxt generates
  const compiled = new Map<string, ReturnType<typeof compile>>()
  const compiledFor = (m: ClassicMatcher) => {
    let result = compiled.get(m.record.path)
    if (!result) { compiled.set(m.record.path, result = compile(m.record.path)) }
    return result
  }
  const pathMatcherFor = (m: ClassicMatcher) => compiledFor(m).matcher
  const depth = (m: ClassicMatcher) => m.record.path.split('/').filter(Boolean).length
  // the classic matcher expands aliases and puts index children first; the sort is stable
  const ranked = [...createRouterMatcher(routes, {}).getRoutes()]
    .sort((a, b) => comparePathScore(compiledFor(a).score, compiledFor(b).score) || depth(b) - depth(a))
  const records = new Map<ClassicMatcher, Record>()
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
