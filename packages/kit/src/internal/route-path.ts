/**
 * Decode a route path for route-rule matching, as `decodeURIComponent` decodes a page route
 * param. Each run of escapes that forms well-formed UTF-8 (RFC 3629) is decoded; other escapes,
 * and a `%` not followed by two hex digits, are left as written. `%2F` (`/`), `%3F` (`?`),
 * `%23` (`#`) and `%5C` (`\`) are left encoded, so decoding cannot introduce additional path
 * segments. Only the path portion is decoded; a query string, if present, is left untouched to
 * avoid double-decoding it.
 */
export function decodeRoutePath (path: string) {
  if (!path.includes('%')) { return path }
  const queryIndex = path.indexOf('?')
  const pathname = queryIndex === -1 ? path : path.slice(0, queryIndex)
  const decoded = pathname.replace(/(?:%(?!2f|3f|23|5c)[0-7][\da-f]|%(?:c[2-9a-f]|d[\da-f])%[89ab][\da-f]|%e0%[ab][\da-f]%[89ab][\da-f]|%e[1-9a-cef](?:%[89ab][\da-f]){2}|%ed%[89][\da-f]%[89ab][\da-f]|%f0%[9ab][\da-f](?:%[89ab][\da-f]){2}|%f[1-3](?:%[89ab][\da-f]){3}|%f4%8[\da-f](?:%[89ab][\da-f]){2})+/gi, run => decodeURIComponent(run))
  return queryIndex === -1 ? decoded : decoded + path.slice(queryIndex)
}

/**
 * The readings of a route path that route rules apply to: the path itself and, if its path
 * portion contains an encoded slash (`%2F`) or a run of slashes, the path with each encoded
 * slash as a separator and both paths with each run of slashes collapsed to one, since a page
 * route param spanning several segments decodes to the same value either way.
 *
 * Inlined by source into compiled matchers, so it must not reference anything outside itself.
 *
 * @internal
 */
export function routePathReadings (path: string): string[] {
  if (typeof path !== 'string') { return [path] }
  const collapse = (reading: string) => reading.replace(/^[^?]*/, pathname => pathname.replace(/\/{2,}/g, '/'))
  const split = path.replace(/^[^?]*/, pathname => pathname.replace(/%2f/gi, '/'))
  return [...new Set([path, collapse(path), split, collapse(split)])]
}

/**
 * Collect the route rules `match` returns for each of the {@link routePathReadings} of a route
 * path, once each, ordered by rank.
 *
 * @internal
 */
export function matchAllRouteRules<T extends { rank: number }> (match: (path: string) => T[], path: string): T[] {
  return [...new Set(routePathReadings(path).flatMap(reading => match(reading)))].sort((a, b) => a.rank - b.rank)
}

/**
 * Merge the route rules {@link matchAllRouteRules} collects for a route path with `merge`,
 * keeping every named `appMiddleware` that the rules `merge` resolves for any one of the
 * {@link routePathReadings} of the path enable.
 *
 * Inlined by source into compiled matchers next to `routePathReadings`, so it must not
 * reference anything else outside itself.
 *
 * @internal
 */
export function mergeAllRouteRules<T extends { rank: number }, R extends Record<string, any>> (match: (path: string) => T[], path: string, merge: (rules: T[]) => R): R {
  const readings = routePathReadings(path).map(reading => match(reading))
  const rules = merge([...new Set(readings.flat())].sort((a, b) => a.rank - b.rank))
  for (const reading of readings.length > 1 ? readings : []) {
    const appMiddleware = merge(reading).appMiddleware
    for (const name in appMiddleware) {
      if (appMiddleware[name] && !rules.appMiddleware?.[name]) {
        (rules as Record<string, any>).appMiddleware = { ...rules.appMiddleware, [name]: appMiddleware[name] }
      }
    }
  }
  return rules
}

/**
 * Case-fold a decoded route path so that two paths fold to the same text exactly when a
 * case-insensitive vue-router route (a regex with the `i` flag but not `u`) treats them as
 * equal: each UTF-16 code unit is folded to the lower-case form of its upper-case form.
 */
export function foldRouteCase (path: string) {
  return path.replace(/[A-Z]+|[^\0-\x7F]/g, (char) => {
    if (char.charCodeAt(0) < 0x80) { return char.toLowerCase() }
    const upper = char.toUpperCase()
    if (upper.length !== 1 || upper.charCodeAt(0) < 0x80) { return char }
    const lower = upper.toLowerCase()
    return lower.length === 1 && lower.toUpperCase() === upper ? lower : upper
  })
}

/**
 * Case-fold a request path with {@link foldRouteCase} for case-insensitive route rule matching.
 * Percent-encoded characters are folded too, so `/%C3%89cole` folds to `/%C3%A9cole`.
 *
 * Inlined by source into the server bundle, so it must not reference anything outside itself
 * other than `foldRouteCase`.
 *
 * @internal
 */
export function foldRouteRulePath (path: string): string {
  return path.replace(/(?:%[\da-f]{2})+|[^%]+/gi, (run) => {
    if (run[0] !== '%') { return foldRouteCase(run) }
    try {
      const decoded = decodeURIComponent(run)
      const folded = foldRouteCase(decoded)
      return folded === decoded ? run : encodeURIComponent(folded)
    } catch {
      return run
    }
  })
}

/**
 * Percent-encode a decoded route path the way rou3 encodes the literal text of a pattern
 * (the URL path percent-encode set, leaving `%` as is), so a lookup matches a pattern
 * registered from the same decoded text. A query string, if present, is left untouched.
 */
export function encodeRoutePath (path: string) {
  const queryIndex = path.indexOf('?')
  const pathname = queryIndex === -1 ? path : path.slice(0, queryIndex)
  const encoded = pathname.replace(/[\0-\x20"#<>^`{}\x7F-\uFFFC]+/g, run => encodeURIComponent(run.replace(/[\uD800-\uDFFF]/gu, '\uFFFD')))
  return queryIndex === -1 ? encoded : encoded + path.slice(queryIndex)
}
