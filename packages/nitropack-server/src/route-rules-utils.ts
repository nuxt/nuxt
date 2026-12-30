import { defu } from 'defu'
import { addRoute, compareRoutes, createRouter, findAllRoutes } from 'rou3'
import { compileRouterToString } from 'rou3/compiler'
import { tryUseNitro } from '@nuxt/kit'
import { createRankedRouteRulesSerializer, decodeRoutePath, foldRouteCase, mergeAllRouteRules, normalizeAppMiddlewareRules, rankRouteRulePatterns } from '@nuxt/kit/internal'
import type { RankedRouteRules, RouteRulesRoute, RouteRulesRouter } from '@nuxt/kit/internal'
import type { Nuxt, RouteRuleConfig } from '@nuxt/schema'

/**
 * Resolve the `.` and `..` segments of a route path, including their percent-encoded
 * spellings (`%2e`), as a URL parser does. Only the path portion is resolved; a query
 * string, if present, is left untouched.
 */
export function resolveRoutePathDotSegments (path: string): string {
  const queryIndex = path.indexOf('?')
  const pathname = queryIndex === -1 ? path : path.slice(0, queryIndex)
  if (!/(?:^|\/)(?:\.|%2e)/i.test(pathname)) { return path }
  const input = pathname.split('/')
  const output: string[] = []
  const root = pathname.startsWith('/') ? 1 : 0
  for (const [i, segment] of input.entries()) {
    const dots = /^(?:\.|%2e)(\.|%2e)?$/i.exec(segment)
    if (!dots) {
      output.push(segment)
      continue
    }
    if (dots[1] && output.length > root) {
      output.pop()
    }
    if (i === input.length - 1) {
      output.push('')
    }
  }
  const resolved = output.join('/')
  return queryIndex === -1 ? resolved : resolved + path.slice(queryIndex)
}

/**
 * Normalise a route-rule key or lookup path: resolve `.` and `..` segments, decode
 * percent-encoding, then case-fold (see `foldRouteCase`) when `fold` is set. Keys are
 * matched in decoded form so that a rule may be authored either decoded (`/测试`, the usual
 * case) or encoded (`/%E6%B5%8B%E8%AF%95`, the form the page route and the request path take). Dot segments
 * are resolved before decoding, so a double-encoded `%252e` stays a literal segment.
 * Decoding must precede case folding, or a percent-encoded non-ASCII character would never
 * fold.
 */
export function normalizeRouteRulePath (path: string, fold: boolean): string {
  const decoded = decodeRoutePath(resolveRoutePathDotSegments(path))
  return fold ? foldRouteCase(decoded) : decoded
}

/**
 * Normalise a route-rule key as {@link normalizeRouteRulePath} does, except for its regex
 * constraints (`:id(\\D+)`), which are never folded, and in which a percent-encoded character
 * decodes to a literal match of that character rather than to regex syntax. Escaped pattern
 * characters in the rest of the key also stay literal (see {@link escapeEncodedRouteSyntax}).
 * A `*` segment becomes a param, so it matches exactly one segment.
 */
export function normalizeRouteRuleKey (key: string, fold: boolean): string {
  key = key.replaceAll('\0', '%00')
  const dynamic = key.split('/').map(segment => DYNAMIC_SEGMENT_RE.test(segment.replace(BACKSLASH_ESCAPE_RE, '')) || ENCODED_NUL_RE.test(segment) || (ENCODED_STAR_RE.test(segment) && !STAR_ESCAPE_SEGMENT_RE.test(segment)))
  let segment = 0
  return splitRouteConstraints(key)
    .map((part) => {
      const pieces = part.text.split('/')
      const start = segment
      segment += pieces.length - 1
      if (part.constraint) { return decodeRouteConstraint(part.text) }
      return normalizeRouteRulePath(pieces.map((piece, i) => escapeEncodedRouteSyntax(piece, dynamic[start + i]!)).join('/'), fold)
        .replace(PARAM_BEFORE_GROUP_RE, '$1([\\s\\S]+)')
        .replace(GROUP_RE, '(?:\\x$1)')
        .replaceAll(PARAM_END_MARKER, '')
    })
    .join('')
    .replace(STAR_SEGMENT_RE, '/:_')
}

/** Turn each `*` segment of a route pattern into a param, so it matches exactly one segment, as in nitropack. */
export function replaceStarSegments (pattern: string): string {
  return pattern.replace(STAR_SEGMENT_RE, '/:_')
}

const BACKSLASH_ESCAPE_RE = /\\[\s\S]/g
const DYNAMIC_SEGMENT_RE = /[:(*]|\{[^}]*\}(?:\+|%2b)/i
const ENCODED_NUL_RE = /%00/
const ENCODED_STAR_RE = /%2a/i
const STAR_ESCAPE_SEGMENT_RE = /^(?:%2a){1,2}$/i
const STATIC_ROUTE_SYNTAX_RE = /\\[\s\S]|^(?:%2a){1,2}$|%(?:28|29|3a|7b|7d)/gi
const DYNAMIC_ROUTE_SYNTAX_RE = /\\[\s\S]|%(?:00|2[489ab]|3a|5[bde]|7[b-d])|(?<=(?<!\\):(?:[\w-]|%(?:2d|3\d|[46][1-9a-f]|[57][\da]|5f))+)%(?:2d|3\d|[46][1-9a-f]|[57][\da]|5f)/gi
const GROUP_RE = /\0([\da-f]{2})/g
const PARAM_END_MARKER = '\0g'
const PARAM_BEFORE_GROUP_RE = /(?<!\\)(:[\w-]+)(?=\0)/g

/**
 * Replace each escape of a route pattern character in the literal text of one segment of a
 * route-rule key with a pattern rou3 matches against that character literally. In a static
 * segment, `%28` `(`, `%29` `)`, `%3A` `:`, `%7B` `{`, `%7D` `}` and a whole `%2A` `*` or
 * `%2A%2A` `**` segment are escaped with a backslash. In any other segment with a `%2A` or `%00`,
 * or with a param, constraint, wildcard or `{...}` group followed by `+` or `%2B`, `%3A` becomes `[:]`, `%00`, `%28`,
 * `%29`, `%2A`, `%7B`, `%7D` and a `%2B` right after a `}` become a group matching the character by
 * its code, and `%24` `$`, `%2B` `+`, `%5B` `[`, `%5D` `]`, `%5E` `^` and `%7C` `|` are escaped with a
 * backslash, so an encoded `+` cannot repeat a `{...}` group. A group is left as a
 * placeholder until the key is decoded. A param right before a group, or before an escaped
 * letter, digit, `_` or `-`, is given an explicit constraint, which stops rou3 reading the group
 * as its constraint or the character as part of its name.
 */
function escapeEncodedRouteSyntax (text: string, dynamic: boolean): string {
  return text.replace(dynamic ? DYNAMIC_ROUTE_SYNTAX_RE : STATIC_ROUTE_SYNTAX_RE, (token, offset: number) => {
    if (token[0] === '\\') { return token }
    const hex = token.slice(1).toLowerCase()
    if (dynamic && hex === '3a') { return '[:]' }
    if (dynamic && (GROUPED_ESCAPES.has(hex) || (hex === '2b' && text[offset - 1] === '}' && text[offset - 2] !== '\\'))) { return `\0${hex}` }
    if (dynamic && PARAM_NAME_ESCAPE_RE.test(token)) { return PARAM_END_MARKER + token }
    return token.replace(/%([\da-f]{2})/gi, (_, code: string) => '\\' + String.fromCharCode(Number.parseInt(code, 16)))
  })
}

const GROUPED_ESCAPES = new Set(['00', '28', '29', '2a', '7b', '7d'])
const PARAM_NAME_ESCAPE_RE = /^%(?:2d|3\d|[46][1-9a-f]|[57][\da]|5f)$/i

const STAR_SEGMENT_RE = /\/\*(?=\/|$)/g

const ENCODED_RUN_RE = /(?:%[\da-f]{2})+/gi
const REGEX_SYNTAX_RE = /[\\^$.*+?()[\]{}|-]/g

function decodeRouteConstraint (constraint: string): string {
  return constraint.replace(ENCODED_RUN_RE, encoded => decodeRoutePath(encoded).replace(REGEX_SYNTAX_RE, '\\$&'))
}

function splitRouteConstraints (pattern: string): Array<{ text: string, constraint: boolean }> {
  const parts: Array<{ text: string, constraint: boolean }> = []
  let start = 0
  let depth = 0
  let inClass = false
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]
    if (char === '\\') {
      i++
      continue
    }
    if (depth === 0) {
      if (char === '(') {
        parts.push({ text: pattern.slice(start, i), constraint: false })
        start = i
        depth = 1
      }
      continue
    }
    if (inClass) {
      inClass = char !== ']'
    } else if (char === '[') {
      inClass = true
    } else if (char === '(') {
      depth++
    } else if (char === ')' && --depth === 0) {
      parts.push({ text: pattern.slice(start, i + 1), constraint: true })
      start = i + 1
    }
  }
  parts.push({ text: pattern.slice(start), constraint: depth > 0 })
  return parts
}

const CONSTRAINT_ATOM_RE = /(?:%[\da-f]{2})+|\\(?:x[\da-f]{2}|u[\da-f]{4}|u\{[\da-f]+\}|c[a-z]|[0-7]{1,3}|[\s\S])|\[(?:\\[\s\S]|[^\]\\])*\]|[\s\S]/gi

let casePairs: Array<[char: string, folded: string]> | undefined

function getCasePairs (): Array<[char: string, folded: string]> {
  if (!casePairs) {
    casePairs = []
    for (let code = 0; code <= 0xFFFF; code++) {
      const char = String.fromCharCode(code)
      const folded = foldRouteCase(char)
      if (folded !== char) { casePairs.push([char, folded]) }
    }
  }
  return casePairs
}

/**
 * The first part of a regex constraint that matches a character but not its case-folded form
 * (see `foldRouteCase`), such as `A`, `[A-Z]`, `\x41` or `%C3%89`, or a negated class that
 * matches one form but not the other, such as `[^A-Z]`. Request paths are case-folded before they
 * are matched when routing is case-insensitive, so such a constraint would not match the way it
 * reads.
 */
export function findCaseDependentConstraint (constraint: string): string | undefined {
  for (const [atom] of constraint.matchAll(CONSTRAINT_ATOM_RE)) {
    if (atom[0] === '%') {
      const decoded = decodeRoutePath(atom)
      if (foldRouteCase(decoded) !== decoded) { return atom }
      continue
    }
    if (atom.length === 1) {
      if (foldRouteCase(atom) !== atom) { return atom }
      continue
    }
    let regex: RegExp
    try {
      regex = new RegExp(atom)
    } catch {
      continue
    }
    const negated = atom.startsWith('[^')
    if (getCasePairs().some(([char, folded]) => negated ? regex.test(char) !== regex.test(folded) : regex.test(char) && !regex.test(folded))) { return atom }
  }
}

/**
 * The first part of a regex constraint in a route-rule key that depends on letter case (see
 * {@link findCaseDependentConstraint}), once percent-encoded characters are decoded as they are
 * for matching.
 */
export function findCaseDependentRouteRuleKeyPart (key: string): string | undefined {
  for (const { text, constraint } of splitRouteConstraints(key)) {
    const part = constraint ? findCaseDependentConstraint(decodeRouteConstraint(text)) : undefined
    if (part !== undefined) { return part }
  }
}

/**
 * Expand the rule shorthands a server runtime would expand: `redirect` as a string, and
 * `swr`/`cache` as the single `cache` rule everything downstream reads.
 */
export function normalizeRouteRules (config: Record<string, RouteRuleConfig> | undefined): Record<string, Record<string, any>> {
  const normalized: Record<string, Record<string, any>> = {}
  for (const key in config) {
    const { redirect, swr, cache, ...rules } = (config[key] || {}) as Record<string, any>

    if (redirect) {
      const options: Record<string, unknown> = { to: '/', status: 307, ...typeof redirect === 'string' ? { to: redirect } : redirect }
      if (key.endsWith('/**')) {
        options.base = key.slice(0, -3)
      }
      rules.redirect = options
    } else if (redirect === false) {
      rules.redirect = false
    }

    if (swr !== undefined && swr !== false) {
      rules.cache = { ...cache || undefined, swr: true, ...typeof swr === 'number' ? { maxAge: swr } : {} }
    } else if (swr === false && cache === undefined) {
      rules.cache = false
    } else if (cache !== undefined) {
      rules.cache = cache
    }

    normalized[key] = rules
  }
  return normalized
}

/**
 * The route rules the build has resolved, as router entries.
 *
 * The server resolves its own (a module may push rules through `nitro:config`, and nitropack
 * adds rules of its own), so its resolved set is preferred where there is one.
 */
export function resolveRouteRulesRoutes (nuxt: Nuxt): RouteRulesRoute[] {
  const nitro = tryUseNitro()
  let rules: Record<string, Record<string, any>>
  if (nitro) {
    rules = nitro.options.routeRules
  } else {
    rules = normalizeRouteRules(nuxt.options.routeRules)
    normalizeAppMiddlewareRules(rules)
  }
  return Object.entries(rules).map(([route, data]) => ({ route, method: '', data }))
}

/**
 * Resolve the route rules that apply to `path`, merged most-specific-last.
 *
 * The router is expected to have been built with keys normalised by
 * {@link normalizeRouteRuleKey} under the same `fold`, so that lookups match them.
 */
export function resolveRouteRules<T extends Record<string, any>> (router: RouteRulesRouter, path: string, fold: boolean): T {
  return mergeAllRouteRules(path => router.matchAllRanked('', normalizeRouteRulePath(path, fold)), path, rules => defu({} as T, ...rules.map(r => r.data).reverse()))
}

const RANKED_MATCHER_CODE = `(m => (method, path) => m(method, path).map(r => r.data).sort((a, b) => a.rank - b.rank))`

/**
 * Build a route-rules router: patterns are registered under `baseURL`, and a lookup resolves
 * every pattern it matches, least specific first, as ranked by `rankRouteRulePatterns`.
 */
export function createRouteRulesRouter (routes: RouteRulesRoute[], baseURL: string): RouteRulesRouter {
  const base = baseURL.endsWith('/') ? baseURL.slice(0, -1) : baseURL
  const ranks = rankRouteRulePatterns([...new Set(routes.map(route => base + route.route))], compareRoutes, 'segment')
  const createRankedRouter = (routes: RouteRulesRoute[]) => {
    const router = createRouter<RankedRouteRules>()
    for (const route of routes) {
      addRoute(router, route.method || '', base + route.route, { rank: ranks.get(base + route.route)!, data: route.data })
    }
    return router
  }
  const router = createRankedRouter(routes)
  const matchAllRanked = (method: string, path: string) => findAllRoutes(router, method, path).map(route => route.data).sort((a, b) => a.rank - b.rank)

  return {
    routes,
    matchAll: (method, path) => matchAllRanked(method, path).map(route => route.data),
    matchAllRanked,
    compileToString ({ filter, serialize = JSON.stringify } = {}) {
      const compiledRoutes = filter ? routes.filter(route => filter(route.data)) : routes
      const serializeRanked = createRankedRouteRulesSerializer(serialize)
      // a lone catch-all under no base matches every path, so it compiles to its rules rather
      // than a lookup; under a base the router compiles the prefix check itself
      if (!base && compiledRoutes.length === 1 && compiledRoutes[0]!.route === '/**' && !compiledRoutes[0]!.method) {
        const ranked = serializeRanked({ rank: ranks.get('/**')!, data: compiledRoutes[0]!.data })
        return `/* @__PURE__ */ (() => {const r=${ranked};return () => [r];})()`
      }
      const compiled = compileRouterToString(createRankedRouter(compiledRoutes), undefined, { matchAll: true, serialize: serializeRanked })
      return `/* @__PURE__ */ ${RANKED_MATCHER_CODE}(${compiled})`
    },
  }
}

/**
 * Build a route-rules router whose keys are normalised by {@link normalizeRouteRuleKey},
 * mirroring the normalised lookup path used at runtime.
 *
 * `onDuplicate` is called when two distinct keys normalise onto the same path; the later
 * key wins.
 */
export function createNormalizedRouteRulesRouter (routes: RouteRulesRoute[], baseURL: string | undefined, fold: boolean, onDuplicate?: (existing: string, route: string, key: string) => void): RouteRulesRouter {
  const normalizedKeys = new Map<string, string>()
  const normalizedRoutes = routes.map((route) => {
    if (typeof route.route !== 'string') { return route }
    const key = normalizeRouteRuleKey(route.route, fold)
    const existing = normalizedKeys.get(key)
    if (existing !== undefined && existing !== route.route) {
      onDuplicate?.(existing, route.route, key)
    }
    normalizedKeys.set(key, route.route)
    return { ...route, route: key }
  })
  return createRouteRulesRouter(normalizedRoutes, normalizeRouteRulePath(String(baseURL || ''), fold))
}

/** Whether a `redirect` rule moves the tail of the path it matches onto its target. */
export function isWildcardRedirect (redirect: unknown): boolean {
  return !!redirect && typeof redirect === 'object' && typeof (redirect as { to?: unknown }).to === 'string' && (redirect as { to: string }).to.endsWith('/**')
}

/**
 * Resolve a wildcard `redirect`, kept by the route-rules matcher as `{ to, base }`, into the
 * path it redirects to: the part of `path` past the segments `base` matched replaces the
 * trailing `/**` of `to`, where a run of slashes or encoded slashes (`%2F`) separates two
 * segments. A run of separators leading that part collapses to one, so the target stays on the
 * origin `to` names.
 *
 * Inlined by source into the route-rules matcher, so it must not reference anything outside itself.
 */
export function resolveWildcardRedirect<T extends { redirect?: unknown }> (rules: T, path: string): T {
  const redirect = rules.redirect as { to: string, base?: string } | string | undefined
  if (!redirect || typeof redirect !== 'object') { return rules }
  const pathname = path.replace(/[?#].*$/, '')
  let tail = (redirect.base || '').split('/').slice(1).reduce(rest => rest.replace(/^(?:\/|%2f)+(?:(?!%2f)[^/])*/i, ''), pathname)
  tail = tail.replace(/^(?:[/\\]|%(?:25)*(?:2f|5c))+/i, '/')
  if (tail === '/') { tail = '' }
  rules.redirect = redirect.to.slice(0, -3) + tail || '/'
  return rules
}

const ROUTE_ENCODE_RE = /[^\w!$%&'()*+,\-./:;=?@[\\\]^{|}~]/gu

/** Percent-encode a route pattern the way h3 normalizes route rule keys, leaving existing escapes intact. */
export function encodeRoutePattern (pattern: string): string {
  return pattern.replace(ROUTE_ENCODE_RE, encodeURIComponent)
}
