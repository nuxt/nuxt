import type { RouteLocationGeneric } from 'vue-router'
import type { MatcherPatternPath } from 'vue-router/experimental'
import { experimentalRouter } from '#build/nuxt.config.mjs'

/** An absolute path with no query, hash or percent-encoding: its `href` is the history base plus the path. */
export function isPlainAbsolutePath (to: string): boolean {
  return to[0] === '/' && !to.includes('?') && !to.includes('#') && !to.includes('%')
}

const PARAM_SEGMENT_RE = /^:\w+\(\)$/
const NON_ASCII_RE = /[^\x20-\x7E]/
const routePatternCache = new WeakMap<RouteLocationGeneric['matched'], string[][] | null>()

/**
 * Whether `path` might resolve to a record in `currentRoute.matched`, the precondition for a
 * link being active. Conservative: `true` unless every record's path is a plain mix of static
 * and required param segments and none can match.
 */
export function mayMatchCurrentRoute (currentRoute: RouteLocationGeneric, path: string): boolean {
  const matched = currentRoute.matched
  // the experimental router stores a matcher as `path`, shared by the records of the same path
  if (experimentalRouter) {
    // matchers compare percent-encoded paths
    if (NON_ASCII_RE.test(path)) { return true }
    const matches = (record: RouteLocationGeneric['matched'][number]) => (record.path as unknown as MatcherPatternPath).match(path) !== null
    return matched.some(record => matches(record) || (!!record.aliasOf && matches(record.aliasOf)))
  }
  let patterns = routePatternCache.get(matched)
  if (patterns === undefined) {
    patterns = []
    for (const record of matched) {
      if (record.aliasOf || (record as { alias?: unknown }).alias) { patterns = null; break }
      const segments = splitSegments(record.path)
      for (const segment of segments) {
        if (segment.includes(':') ? !PARAM_SEGMENT_RE.test(segment) : /[?*+()]/.test(segment)) { patterns = null; break }
      }
      if (!patterns) { break }
      patterns.push(segments)
    }
    routePatternCache.set(matched, patterns)
  }
  if (!patterns) { return true }
  const count = countSegments(path)
  let target: string[] | undefined
  outer: for (const pattern of patterns) {
    if (pattern.length !== count) { continue }
    target ??= splitSegments(path)
    for (let i = 0; i < pattern.length; i++) {
      const p = pattern[i]!
      const t = target[i]!
      if (p[0] === ':') {
        if (!t) { continue outer }
      } else if (p.toLowerCase() !== t.toLowerCase()) {
        continue outer
      }
    }
    return true
  }
  return false
}

/** The number of segments `splitSegments` returns for `path`. */
function countSegments (path: string): number {
  let count = 1
  for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) { count++ }
  return count > 1 && path.endsWith('/') ? count - 1 : count
}

function splitSegments (path: string): string[] {
  const segments = path.split('/')
  if (segments.length > 1 && segments[segments.length - 1] === '') { segments.pop() }
  return segments
}
