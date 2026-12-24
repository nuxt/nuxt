import type { EXPERIMENTAL_RouteLocationNormalized, EXPERIMENTAL_RouteRecordNormalized } from 'vue-router/experimental'

// the characters the router never percent-encodes in a path
const PLAIN_PATH_RE = /^\/[\w\-.~!$&'()*+,;=:@/]*$/

/** An absolute path with no query, hash or character to encode: its `href` is the history base plus the path. */
export function isPlainAbsolutePath (to: string): boolean {
  return PLAIN_PATH_RE.test(to)
}

const aliasedRoutes = new WeakMap<readonly EXPERIMENTAL_RouteRecordNormalized[], boolean>()

/**
 * Whether `path` might resolve to a record in `currentRoute.matched`, the precondition for a
 * link being active. The router stores a matcher as `path`, shared by the records of the same path.
 */
export function mayMatchCurrentRoute (currentRoute: EXPERIMENTAL_RouteLocationNormalized, path: string, routes: readonly EXPERIMENTAL_RouteRecordNormalized[]): boolean {
  // an alias is a record of its own, which the records it is an alias of do not list
  let hasAliases = aliasedRoutes.get(routes)
  if (hasAliases === undefined) {
    aliasedRoutes.set(routes, hasAliases = routes.some(record => record.aliasOf))
  }
  return hasAliases || currentRoute.matched.some((record) => {
    try {
      return record.path?.match(path) != null
    } catch {
      // a param parser rejects the value
      return false
    }
  })
}
