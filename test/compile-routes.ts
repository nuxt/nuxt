import { createRouterMatcher } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { createDynamicResolver } from 'vue-router/experimental'
import type { EXPERIMENTAL_ResolverDynamic, EXPERIMENTAL_RouteRecordNormalized_Matchable } from 'vue-router/experimental'

/**
 * Resolvers of classic route records, for tests that define routes at runtime. Nuxt itself
 * compiles the page routes at build time.
 */

type ClassicMatcher = ReturnType<ReturnType<typeof createRouterMatcher>['getRoutes']>[number]
type Record = EXPERIMENTAL_RouteRecordNormalized_Matchable

/** Creates a resolver with the classic records. */
export function createTestResolver (routes: RouteRecordRaw[] = []): EXPERIMENTAL_ResolverDynamic {
  const resolver = createDynamicResolver([], { caseSensitive: true, trailingSlash: 'ignore' })
  addClassicRoutes(resolver, routes)
  return resolver
}

/** Adds classic records to a resolver. The classic matcher joins the paths of nested records and expands aliases. */
export function addClassicRoutes (resolver: EXPERIMENTAL_ResolverDynamic, routes: RouteRecordRaw[]): void {
  const matchers = createRouterMatcher(routes, {}).getRoutes()
  const records = new Map<ClassicMatcher, Record>()
  const add = (m: ClassicMatcher): Record => {
    let record = records.get(m)
    if (record) { return record }
    // a parent goes first: its children reference it
    const parent = m.parent ? add(m.parent) : undefined
    const original = m.record.aliasOf && matchers.find(other => other.record === m.record.aliasOf)!
    const aliasOf = original ? add(original) : undefined
    const { name, meta, redirect, components, props } = (original ?? m).record
    record = resolver.addRoute({
      // the resolver replaces a record of the same name
      name: name ?? Symbol(m.record.path),
      meta,
      ...redirect !== undefined ? { redirect } : {},
      ...components ? { components, props } : {},
      path: m.record.path,
      parent,
      aliasOf,
    } as any) as Record
    records.set(m, record)
    return record
  }
  matchers.forEach(add)
}
