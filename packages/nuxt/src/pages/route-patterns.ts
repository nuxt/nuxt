import { relative } from 'pathe'
import { joinURL } from 'ufo'
import { vueRouterToRou3 } from 'unrouting'

import { decodeRoutePath } from '@nuxt/kit/internal'
import { toArray } from '../utils.ts'
import type { NuxtPage } from 'nuxt/schema'

/**
 * Whether a route can be normalised to the same form as an incoming request path.
 * A path carrying a `%` that is not a valid escape sequence cannot be decoded, and is
 * matched in its raw form on both sides: the pattern keeps the authored characters while
 * the request keeps the encoding the client sent, so the two can never meet.
 */
function isDecodable (route: string): boolean {
  if (!route.includes('%')) { return true }
  try {
    decodeURI(route)
    return true
  } catch {
    return false
  }
}

/** The absolute paths of a page and its aliases (canonical path first), resolving relative ones against each parent path. */
export function resolvePageRoutes (page: NuxtPage, prefixes: string[]): Set<string> {
  const routes = new Set<string>()
  for (const route of [page.path, ...toArray(page.alias || [])]) {
    if (route.startsWith('/')) {
      routes.add(route)
    } else {
      for (const prefix of prefixes) {
        routes.add(joinURL(prefix, route))
      }
    }
  }
  return routes
}

const ROU3_SYNTAX_RE = /[*(){}\\:]/g

/** Whether `route` ends with the catch-all param `param`: `:param(.*)`, optional (`?`) or repeatable (`*`). */
function isTrailingCatchAll (route: string, param: string | undefined): boolean {
  return ['', '?', '*'].some(modifier => route.endsWith(`:${param}(.*)${modifier}`))
}

/**
 * Map the rou3 pattern of every page path to the source files (relative to `srcDir`)
 * of the route records it renders, parents first. Patterns shared by unrelated pages
 * map to `undefined`. Returns `undefined` when any path cannot be converted exactly
 * (a trailing catch-all aside), or decodes to rou3 syntax, as rou3 could then pick a
 * different page than vue-router.
 */
export function collectRou3PageSources (pages: NuxtPage[], srcDir: string): Map<string, string[] | undefined> | undefined {
  const sources = new Map<string, string[] | undefined>()
  const owners = new Map<string, NuxtPage>()
  const collect = (pages: NuxtPage[], prefixes: string[], parentSources: string[], ancestors: NuxtPage[]): boolean => {
    for (const page of pages) {
      const pageSources = [...parentSources]
      for (const file of [page.file, ...Object.values(page.components || {})]) {
        if (file) { pageSources.push(relative(srcDir, file)) }
      }
      const routes = resolvePageRoutes(page, prefixes)
      for (const route of routes) {
        if (!isDecodable(route)) { return false }
        const { patterns, issues } = vueRouterToRou3(route, { collapse: true })
        if (!patterns.length || issues.some(issue => issue.type !== 'collapsed' || !isTrailingCatchAll(route, issue.param))) { return false }
        for (const pattern of patterns) {
          if (decodeRoutePath(pattern).match(ROU3_SYNTAX_RE)?.length !== pattern.match(ROU3_SYNTAX_RE)?.length) { return false }
          const owner = owners.get(pattern)
          const extendsExisting = !owner || (sources.get(pattern) && (owner === page || ancestors.includes(owner)))
          sources.set(pattern, extendsExisting ? pageSources : undefined)
          owners.set(pattern, page)
        }
      }
      if (page.children?.length && !collect(page.children, [...routes], pageSources, [...ancestors, page])) { return false }
    }
    return true
  }
  return collect(pages, ['/'], [], []) ? sources : undefined
}

/**
 * Collect a rou3 pattern for every path a page can be reached by: its canonical
 * path, each alias, and the whole subtree below it. Returns `undefined` when any
 * path cannot be converted, so callers can fall back to matching everything;
 * the routes that could not be converted are reported via `onUnconvertible`.
 */
export function collectRou3PagePatterns (pages: NuxtPage[], prefixes: string[] = ['/'], onUnconvertible?: (route: string) => void): string[] | undefined {
  const patterns: string[] = []
  let failed = false
  for (const page of pages) {
    const routes = resolvePageRoutes(page, prefixes)
    for (const route of routes) {
      const converted = isDecodable(route) ? vueRouterToRou3(route, { collapse: true }).patterns : []
      if (!converted.length) {
        onUnconvertible?.(route)
        failed = true
        continue
      }
      patterns.push(...converted)
    }
    if (page.children?.length) {
      const childPatterns = collectRou3PagePatterns(page.children, [...routes], onUnconvertible)
      if (childPatterns) { patterns.push(...childPatterns) } else { failed = true }
    }
  }
  return failed ? undefined : patterns
}

const PARAM_REGEXP_RE = /(?<!\\)(:\w+)\(((?:\\.|[^\\)])*)\)(?![*+])/g

/**
 * The rou3 pattern of every path a page can be reached by (its path, each alias and the
 * subtree below it), keeping param names and dropping custom regexps on params other than
 * `(.*)` and those on repeatable params. Paths that can only be matched with a broader `**`
 * catch-all are left out with `skipCollapsed`.
 */
export function toRou3RoutePatterns (pages: NuxtPage[], options: { skipCollapsed?: boolean } = {}, prefixes: string[] = ['/']): string[] {
  const patterns: string[] = []
  for (const page of pages) {
    const routes = resolvePageRoutes(page, prefixes)
    for (const route of routes) {
      const path = route.replace(PARAM_REGEXP_RE, (match, param: string, regexp: string) => regexp === '.*' ? match : `${param}()`)
      const converted = vueRouterToRou3(path, { expand: false })
      if (!options.skipCollapsed || !converted.issues.some(issue => issue.type === 'collapsed')) {
        patterns.push(...converted.patterns)
      }
    }
    if (page.children) {
      patterns.push(...toRou3RoutePatterns(page.children, options, [...routes]))
    }
  }
  return patterns
}
