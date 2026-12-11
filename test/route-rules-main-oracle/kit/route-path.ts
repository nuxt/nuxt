// packages/kit/src/internal/route-path.ts at c8b90672be, verbatim apart from this header.
/**
 * Decode a route path for route-rule matching, returning it unchanged if it is not
 * percent-encoded or cannot be decoded. Reserved characters (`%2F`, `%3F`, …) are
 * left encoded, so decoding cannot introduce additional path segments. Only the path
 * portion is decoded; a query string, if present, is left untouched to avoid
 * double-decoding it.
 */
export function decodeRoutePath (path: string) {
  if (!path.includes('%')) { return path }
  const queryIndex = path.indexOf('?')
  const pathname = queryIndex === -1 ? path : path.slice(0, queryIndex)
  try {
    return queryIndex === -1 ? decodeURI(pathname) : decodeURI(pathname) + path.slice(queryIndex)
  } catch {
    return path
  }
}

/**
 * Collect the route rules `match` returns for a route path and, if its path portion contains
 * an encoded slash (`%2F`) or a run of slashes, for the path with each encoded slash as a
 * separator and for both paths with each run of slashes collapsed to one, since a page route
 * param spanning several segments decodes to the same value either way. Rules keep the order
 * `match` returns them in, and rules matched only through these readings come last.
 *
 * Inlined by source into compiled matchers, so it must not reference anything outside itself.
 *
 * @internal
 */
export function matchAllRouteRules<T> (match: (path: string) => T[], path: string): T[] {
  const matches = match(path)
  if (typeof path !== 'string') { return matches }
  const collapse = (reading: string) => reading.replace(/^[^?]*/, pathname => pathname.replace(/\/{2,}/g, '/'))
  const split = path.replace(/^[^?]*/, pathname => pathname.replace(/%2f/gi, '/'))
  for (const reading of new Set([collapse(path), split, collapse(split)])) {
    if (reading === path) { continue }
    for (const rules of match(reading)) {
      if (!matches.includes(rules)) { matches.push(rules) }
    }
  }
  return matches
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
