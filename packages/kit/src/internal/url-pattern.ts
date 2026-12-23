import { rou3PatternToURLPattern } from 'unrouting'
import type { Rou3PatternToURLPatternOptions } from 'unrouting'

/**
 * An `href_matches` pattern for a route, matching every path rou3 routes to it: with or
 * without a trailing slash, and at the prefix a catch-all hangs off.
 *
 * @internal
 */
export function routeToHrefMatches (route: string, options?: Rou3PatternToURLPatternOptions): string {
  const { pattern } = rou3PatternToURLPattern(route, options)
  // already matches a bare path and one ending in `/`, and `/{/}?` would also match `//`
  if (pattern === '/' || pattern === '/*') { return pattern }
  // a rest wildcard also matches its own prefix, which the pattern does not
  if (pattern.endsWith('/*')) { return `${pattern.slice(0, -2)}{/*}?` }
  // likewise a catch-all parameter (`/docs/:slug(.*)`), which rou3 matches with no segment
  if (/\/:[^/()]+\(\.\*\)$/.test(pattern)) { return `${pattern}?` }
  return `${pattern.endsWith('/') ? pattern.slice(0, -1) : pattern}{/}?`
}
