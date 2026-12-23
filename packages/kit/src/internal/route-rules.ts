import { addRoute, compareRoutes, createRouter, findAllRoutes } from 'rou3'
import { compileRouterToString } from 'rou3/compiler'
import { defu } from 'defu'
import { tryUseNitro } from '../nitro.ts'
import { pageDiagnostics } from '../diagnostics/pages.ts'
import type { Nuxt, RouteRuleConfig } from '@nuxt/schema'
import { decodeRoutePath, encodeRoutePath, foldRouteCase, foldRouteRulePath, mergeAllRouteRules, routePathReadings } from './route-path.ts'

/** One entry of a route-rules router: the pattern it matches and the rules it resolves to. */
export interface RouteRulesRoute {
  route: string
  method?: string
  data: Record<string, any>
}

/** A router over route rules, matching every pattern a path matches rather than the closest one. */
export interface RouteRulesRouter {
  routes: RouteRulesRoute[]
  matchAll (method: string, path: string): Record<string, any>[]
  /** The rules {@link RouteRulesRouter.matchAll} resolves, each with the rank of its pattern. */
  matchAllRanked (method: string, path: string): RankedRouteRules[]
  /**
   * Compile a matcher that resolves the rules a path matches with their ranks, as
   * {@link RouteRulesRouter.matchAllRanked} does. `filter` leaves out the routes whose rules it
   * rejects, ranking the others as in the whole router.
   */
  compileToString (options?: { serialize?: (data: Record<string, any>) => string, filter?: (data: Record<string, any>) => boolean }): string
}

/** The rules of one route-rule pattern, with its position in the order of every pattern of the router. */
export interface RankedRouteRules {
  rank: number
  data: Record<string, any>
}

const HTTP_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'CONNECT', 'TRACE', 'QUERY'])
const METHOD_KEY_RE = /^([A-Z]+)\s+(\/.*)$/i

/**
 * Split a `<METHOD> <path>` route-rule key into its HTTP method (empty when the key is not
 * method-scoped) and its path.
 *
 * @internal
 */
export function parseRouteRuleKey (key: string): { method: string, path: string } {
  const match = METHOD_KEY_RE.exec(key)
  const method = match?.[1]!.toUpperCase()
  return method && HTTP_METHODS.has(method) ? { method, path: match![2]! } : { method: '', path: key }
}

/**
 * The method and path of a route-rules entry, taken from `method` when set and from the key
 * otherwise.
 *
 * @internal
 */
export function parseRouteRulesRoute (route: RouteRulesRoute): { method: string, path: string } {
  return route.method ? { method: route.method.toUpperCase(), path: route.route } : parseRouteRuleKey(route.route)
}

/**
 * The routes whose rules apply to a request with `method`, keyed by path. Rules for every
 * method come first, then `GET` rules for a `HEAD` request, then rules scoped to `method`, so
 * that narrower scopes take precedence on the same path.
 *
 * @internal
 */
export function resolveMethodRouteRulesRoutes (routes: RouteRulesRoute[], method = 'GET'): RouteRulesRoute[] {
  const scopes = method === 'HEAD' ? ['', 'GET', 'HEAD'] : ['', method]
  const layers: RouteRulesRoute[][] = scopes.map(() => [])
  for (const route of routes) {
    const { method, path } = parseRouteRulesRoute(route)
    layers[scopes.indexOf(method)]?.push({ ...route, route: path, method })
  }
  return layers.flat()
}

/**
 * The rules that apply to a request with `method` (a page request by default), merged into one
 * entry per path so that narrower scopes override the rules for every method.
 *
 * @internal
 */
export function mergeMethodRouteRulesRoutes (routes: RouteRulesRoute[], method = 'GET'): RouteRulesRoute[] {
  const merged = new Map<string, Record<string, any>>()
  for (const { route, data } of resolveMethodRouteRulesRoutes(routes, method)) {
    merged.set(route, defu(data, merged.get(route)))
  }
  return [...merged].map(([route, data]) => ({ route, data }))
}

/**
 * Normalise a route-rule key or lookup path: decode percent-encoding, then case-fold (see
 * {@link foldRouteCase}) when `fold` is set. Keys are matched in decoded form so that a rule may
 * be authored either decoded (`/测试`, the usual case) or encoded (`/%E6%B5%8B%E8%AF%95`, the
 * form the page route and the request path take). Decoding must precede case folding, or a
 * percent-encoded non-ASCII character would never fold.
 *
 * @internal
 */
export function normalizeRouteRulePath (path: string, fold: boolean): string {
  const decoded = decodeRoutePath(path)
  return fold ? foldRouteCase(decoded) : decoded
}

/**
 * Split a route pattern into its literal text and its regex constraint groups, in order.
 */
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

const ROUTE_KEY_ENCODE_RE = /[\0-\x20"#<>`]|[^\0-\x7E]/gu
const LONE_SURROGATE_RE = /[\uD800-\uDFFF]/u

/**
 * Percent-encode a route pattern the way h3 normalizes route rule keys, leaving existing escapes intact.
 *
 * @internal
 */
export function encodeRoutePattern (pattern: string): string {
  return pattern.replace(ROUTE_KEY_ENCODE_RE, char => encodeURIComponent(char.replace(LONE_SURROGATE_RE, '\uFFFD')))
}

/**
 * Case-fold a route rule pattern as {@link foldRouteRulePath} does a request path, keeping
 * param names, backslash escapes and regex constraints as written.
 *
 * @internal
 */
export function foldRouteRulePattern (pattern: string): string {
  return splitRouteConstraints(pattern)
    .map((part) => {
      if (part.constraint) { return part.text }
      return part.text.replace(/\\.|:\w+|[^\\:]+|:/g, token => token[0] === '\\' || (token[0] === ':' && token.length > 1) ? token : foldRouteRulePath(token))
    })
    .join('')
}

const CONSTRAINT_ATOM_RE = /\\(?:x[\da-f]{2}|u[\da-f]{4}|u\{[\da-f]+\}|c[a-z]|[0-7]{1,3}|[\s\S])|\[(?:\\[\s\S]|[^\]\\])*\]|\{\d+(?:,\d*)?\}|\(\?(?:<?[=!]|<[^>]*>|:)|[\s\S]/gi
const CONSTRAINT_SYNTAX = new Set('()|*+?^$')

let encodedChars: string[] | undefined

function getEncodedChars (): string[] {
  if (!encodedChars) {
    encodedChars = ['%']
    for (let code = 0; code <= 0xFFFF; code++) {
      const char = String.fromCharCode(code)
      if (encodeRoutePath(char) !== char) { encodedChars.push(char) }
    }
  }
  return encodedChars
}

/**
 * The first part of a regex constraint that can match `%` or a character that is percent-encoded
 * in a lookup path, such as `é`, `.`, `\s` or `[^a-z]`, or a word boundary (`\b` or `\B`), which
 * tests the neighbouring characters. Constraints are matched against the encoded path, so such a
 * constraint would not match the way it reads.
 *
 * @internal
 */
export function findEncodingDependentConstraint (constraint: string): string | undefined {
  for (const [atom] of constraint.matchAll(CONSTRAINT_ATOM_RE)) {
    if (atom.length === 1 && atom !== '.') {
      if (!CONSTRAINT_SYNTAX.has(atom) && (atom === '%' || encodeRoutePath(atom) !== atom)) { return atom }
      continue
    }
    if (atom === '\\b' || atom === '\\B') { return atom }
    let regex: RegExp
    try {
      regex = new RegExp(atom)
    } catch {
      continue
    }
    if (getEncodedChars().some(char => regex.test(char))) { return atom }
  }
}

/**
 * Throw if a regex constraint in a route-rule key depends on percent-encoding (see
 * {@link findEncodingDependentConstraint}).
 *
 * @internal
 */
export function assertEncodingIndependentRouteRuleKey (key: string): void {
  for (const { text, constraint } of splitRouteConstraints(key)) {
    const part = constraint ? findEncodingDependentConstraint(text) : undefined
    if (part !== undefined) {
      throw pageDiagnostics.NUXT_B4026({ route: decodeRoutePath(key), part: decodeRoutePath(part) }, { method: 'error' })
    }
  }
}

const CATCH_ALL_RE = /\*\*?|:\w+[*+]/g

function assertSingleCatchAllRouteRuleKey (key: string): void {
  let count = 0
  for (const { text, constraint } of splitRouteConstraints(key)) {
    if (!constraint) { count += text.replace(ESCAPED_CHAR_RE, '-').match(CATCH_ALL_RE)?.length ?? 0 }
  }
  if (count > 1) {
    throw pageDiagnostics.NUXT_B4027({ route: key }, { method: 'error' })
  }
}

const NAMED_OR_DOUBLE_STAR_RE = /:\w+[*+?]?|\*\*/g
const INNER_STAR_RE = /\*(?!\/*$)/
const ESCAPED_CHAR_RE = /\\./g

function assertTrailingStarRouteRuleKey (key: string): void {
  const pattern = splitRouteConstraints(key).map(({ text, constraint }) => constraint ? '()' : text).join('')
  if (INNER_STAR_RE.test(pattern.replace(ESCAPED_CHAR_RE, '-').replace(NAMED_OR_DOUBLE_STAR_RE, '_'))) {
    throw pageDiagnostics.NUXT_B4030({ route: key }, { method: 'error' })
  }
}

function routeRuleKeySegments (pattern: string): string[] {
  return splitRouteConstraints(pattern)
    .map(({ text, constraint }) => constraint ? '()' : text.replace(ESCAPED_CHAR_RE, '~'))
    .join('')
    .split('/')
    .filter(Boolean)
}

const ENCODED_SYNTAX_RE = /%(?:25)*(?:2[4689A-C]|3[ABD]|40|5C|7[BD])/i
// rou3 0.9 (nitropack) reads a param name as `[\w-]+`, rou3 1.0 (Nitro v3) as `\w+`
const SEGMENT_RES = {
  any: {
    namedConstraint: /:\w+\(\)/g,
    catchAll: /^(?:\*\*(?::\w+)?|:\w+(?:\(\))?[*+])$/,
    optional: /^:\w+(?:\(\))?\?$/,
  },
  segment: {
    namedConstraint: /:[\w-]+\(\)/g,
    catchAll: /^(?:\*\*(?::[\w-]+)?|:[\w-]+(?:\(\))?[*+])$/,
    optional: /^:[\w-]+(?:\(\))?\?$/,
  },
}

/**
 * Throw if a route-rule key has a shape the route-rule matchers do not support: a percent-encoded
 * reserved or pattern character, a group, an optional param other than a last segment of its own,
 * or a catch-all before its last segment. When `star` is `any`, as Nitro v3 reads keys, a `*` must also be the last segment of
 * the key, the key can have only one catch-all, and a param cannot have the constraint `(.*)`.
 *
 * @internal
 */
export function assertSupportedRouteRuleKey (key: string, star: 'segment' | 'any'): void {
  for (const { text, constraint } of splitRouteConstraints(key)) {
    if (constraint) {
      if (star === 'any' && text === '(.*)') {
        throw pageDiagnostics.NUXT_B4036({ route: key }, { method: 'error' })
      }
      continue
    }
    const escape = text.match(ENCODED_SYNTAX_RE)?.[0]
    if (escape) {
      throw pageDiagnostics.NUXT_B4035({ route: key, escape }, { method: 'error' })
    }
  }
  if (star === 'any') {
    assertSingleCatchAllRouteRuleKey(key)
    assertTrailingStarRouteRuleKey(key)
  }
  const segments = routeRuleKeySegments(parseRouteRuleKey(key).path)
  const res = SEGMENT_RES[star]
  if (segments.some(segment => /[{}]/.test(segment) || segment.replace(res.namedConstraint, '').includes('('))) {
    throw pageDiagnostics.NUXT_B4031({ route: key }, { method: 'error' })
  }
  const inner = segments.slice(0, -1)
  if (segments.some((segment, i) => segment.includes('?') && (i < inner.length || !res.optional.test(segment)))) {
    throw pageDiagnostics.NUXT_B4032({ route: key }, { method: 'error' })
  }
  if (inner.some(segment => res.catchAll.test(segment) || segment.includes('**'))) {
    throw pageDiagnostics.NUXT_B4033({ route: key }, { method: 'error' })
  }
  const last = segments.at(-1)
  if (star === 'any' && last?.includes('*') && !res.catchAll.test(last) && last !== '*') {
    throw pageDiagnostics.NUXT_B4034({ route: key }, { method: 'error' })
  }
}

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
 * (see {@link foldRouteCase}), such as `A`, `[A-Z]`, `\x41` or `É`, or a negated class that
 * matches one form but not the other, such as `[^A-Z]`. Request paths are case-folded before they
 * are matched when routing is case-insensitive, so such a constraint would not match the way it
 * reads.
 *
 * @internal
 */
export function findCaseDependentConstraint (constraint: string): string | undefined {
  for (const [atom] of constraint.matchAll(CONSTRAINT_ATOM_RE)) {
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
 * {@link findCaseDependentConstraint}).
 *
 * @internal
 */
export function findCaseDependentRouteRuleKeyPart (key: string): string | undefined {
  for (const { text, constraint } of splitRouteConstraints(key)) {
    const part = constraint ? findCaseDependentConstraint(text) : undefined
    if (part !== undefined) { return part }
  }
}

/**
 * Throw if a regex constraint in a route-rule key depends on letter case, for keys matched
 * case-insensitively.
 *
 * @internal
 */
export function assertCaseIndependentRouteRuleKey (key: string): void {
  const part = findCaseDependentRouteRuleKeyPart(key)
  if (part !== undefined) {
    throw pageDiagnostics.NUXT_B4022({ route: key, part }, { method: 'error' })
  }
}

const ENCODED_ROUTE_SYNTAX_RE = /\\[\s\S]|%(?:2[489ab]|3a|7[bd])|(?<=(?<!\\):(?:[\w$]|%(?:3\d|[46][1-9a-f]|[57][\da]|5f))+)%(?:3\d|[46][1-9a-f]|[57][\da]|5f)/gi

/**
 * Replace each escape of a route pattern character (`%24` `$`, `%28` `(`, `%29` `)`, `%2A` `*`,
 * `%2B` `+`, `%3A` `:`, `%7B` `{` or `%7D` `}`) in the literal text of a route-rule key, and of
 * a letter, digit or `_` right after a param name, with that character escaped by a backslash,
 * so that decoding the key matches the character literally rather than as pattern syntax or as
 * part of the param name.
 */
function escapeEncodedRouteSyntax (text: string): string {
  return text.replace(ENCODED_ROUTE_SYNTAX_RE, token => token[0] === '\\' ? token : '\\' + String.fromCharCode(Number.parseInt(token.slice(1), 16)))
}

/**
 * Normalise a route-rule key like {@link normalizeRouteRulePath}, except for its regex
 * constraints, which are kept as written, and for escaped pattern characters, which stay
 * literal (see {@link escapeEncodedRouteSyntax}). rou3 tests a constraint against the encoded
 * path segment, so a constraint must not match an encoded character (see
 * {@link assertEncodingIndependentRouteRuleKey}).
 *
 * @internal
 */
export function normalizeRouteRuleKey (key: string, fold: boolean): string {
  return splitRouteConstraints(key)
    .map((part) => {
      return part.constraint ? part.text : normalizeRouteRulePath(escapeEncodedRouteSyntax(part.text), fold)
    })
    .join('')
}

/**
 * Normalise a lookup path like {@link normalizeRouteRulePath}, then percent-encode it the way
 * rou3 encodes the literal text of the keys it is matched against.
 *
 * @internal
 */
export function normalizeRouteRuleLookupPath (path: string, fold: boolean): string {
  return encodeRoutePath(normalizeRouteRulePath(path, fold))
}

/**
 * Whether the server builder derived a payload rule for `route`, which the app leaves out of its
 * own matcher. The builders record only the keys they create, so a rule the app authors for a
 * payload URL stays the app's.
 *
 * @internal
 */
export function isGeneratedPayloadRouteRule (route: RouteRulesRoute, generatedKeys: Array<string> | undefined): boolean {
  return !!generatedKeys?.includes(route.route)
}

/**
 * The keys in `dynamicKeys`, the payload rules the server builder derived only from page rules with
 * a dynamic segment, that are still in `generatedKeys`. Such a rule can match a payload URL that a
 * more specific authored rule also matches, so the server leaves them out of its route rules.
 *
 * @internal
 */
export function dynamicGeneratedPayloadKeys (generatedKeys: Array<string> | undefined, dynamicKeys: Array<string> | undefined): Set<string> {
  const generated = new Set(generatedKeys)
  return new Set(dynamicKeys?.filter(key => generated.has(key)))
}

/**
 * Whether a route rule key has a dynamic segment.
 *
 * @internal
 */
export function isDynamicRouteRuleKey (key: string): boolean {
  return /[:*]/.test(key.replace(ESCAPED_CHAR_RE, ''))
}

const CATCH_ALL_KEY_RE = /(?:\/\*\*(?::[\w$-]+)?|:[\w$-]+[*+])$/
const STAR_CATCH_ALL_KEY_RE = /(?:\/\*{1,2}(?::[\w$]+)?|:[\w$]+[*+])$/
const OPTIONAL_KEY_SEGMENT_RE = { any: /\/:[\w$]+(?:\([^/]*\))?\?$/, segment: /\/:[\w$-]+(?:\([^/]*\))?\?$/ }
const TRAILING_KEY_SLASHES_RE = /\/+$/

/**
 * The keys of the `_payload.json` rules derived from a route rule, which match the payload URL of
 * each path its own key matches. A catch-all key and a key for a payload URL are kept as they are.
 * A key ending in an optional param has two payload keys, the first with the param and the second
 * without. With `star` set to `'segment'`, as nitropack reads keys, a trailing `*` matches one
 * segment rather than any number of them.
 * Otherwise an escaped character in the key matches itself. `filename` is the payload file name,
 * `_payload.js` when JSON payloads are disabled.
 *
 * @internal
 */
export function toPayloadRouteRuleKeys (key: string, fold: boolean, star: 'segment' | 'any' = 'any', filename = '_payload.json'): string[] {
  const suffix = `/${filename}`
  const path = normalizeRouteRuleKey(key, fold).replace(TRAILING_KEY_SLASHES_RE, '')
  if ((star === 'any' ? STAR_CATCH_ALL_KEY_RE : CATCH_ALL_KEY_RE).test(key) || (star === 'any' ? path.replace(ESCAPED_CHAR_RE, escaped => escaped[1]!) : path).endsWith(suffix)) { return [key] }
  const trimmed = key.replace(TRAILING_KEY_SLASHES_RE, '')
  const optional = trimmed.match(OPTIONAL_KEY_SEGMENT_RE[star])
  return optional ? [trimmed.slice(0, -1) + suffix, trimmed.slice(0, optional.index) + suffix] : [trimmed + suffix]
}

/**
 * The key of the pages whose payload URLs a key for a payload URL matches: the key without its
 * last segment, or `undefined` when the last segment of `key` is not `filename`. With `star` set
 * to `'segment'`, as nitropack reads keys, an escaped character does not match itself.
 *
 * @internal
 */
export function toPayloadPageRouteRuleKey (key: string, fold: boolean, star: 'segment' | 'any' = 'any', filename = '_payload.json'): string | undefined {
  const { method, path } = star === 'any' ? parseRouteRuleKey(key) : { method: '', path: key }
  const trimmed = path.replace(TRAILING_KEY_SLASHES_RE, '')
  const index = trimmed.lastIndexOf('/')
  const last = normalizeRouteRuleKey(trimmed.slice(index + 1), fold)
  if ((star === 'any' ? last.replace(ESCAPED_CHAR_RE, escaped => escaped[1]!) : last) !== normalizeRouteRulePath(filename, fold)) { return }
  const page = trimmed.slice(0, index) || '/'
  return method ? `${method} ${page}` : page
}

/**
 * The payload keys of each of `keys`, by {@link toPayloadRouteRuleKeys}, as `[payloadKey, key]`
 * pairs: first the payload keys a key lifts onto, from the least specific key to the most specific
 * as ranked by {@link rankRouteRulePatterns} with `compare`, then the keys kept as they are.
 *
 * @internal
 */
export function toPayloadRouteRuleEntries (keys: string[], fold: boolean, star: 'segment' | 'any' = 'any', filename = '_payload.json', compare: (a: string, b: string) => string = compareRoutes): Array<[payloadKey: string, key: string]> {
  const pathOf = (key: string) => normalizeRouteRuleKey(star === 'any' ? parseRouteRuleKey(key).path : key, fold).replace(TRAILING_KEY_SLASHES_RE, '') || '/'
  const ranks = rankRouteRulePatterns([...new Set(keys.map(pathOf))], compare, star)
  const lifted: Array<[string, string, number]> = []
  const kept: Array<[string, string]> = []
  for (const key of keys) {
    const payloadKeys = toPayloadRouteRuleKeys(key, fold, star, filename)
    if (payloadKeys[0] === key) {
      kept.push([key, key])
    } else {
      lifted.push(...payloadKeys.map(payloadKey => [payloadKey, key, ranks.get(pathOf(key))!] as [string, string, number]))
    }
  }
  return [...lifted.sort((a, b) => a[2] - b[2]).map(([payloadKey, key]) => [payloadKey, key] as [string, string]), ...kept]
}

/**
 * Expand the rule shorthands a server runtime would expand: `redirect` as a string, and
 * `swr`/`cache` as the single `cache` rule everything downstream reads.
 *
 * @internal
 */
export function normalizeRouteRules (config: Record<string, RouteRuleConfig> | undefined): Record<string, Record<string, any>> {
  const normalized: Record<string, Record<string, any>> = {}
  for (const key in config) {
    const { redirect, swr, cache, ...rules } = (config[key] || {}) as Record<string, any>

    if (redirect) {
      const options: Record<string, unknown> = { to: '/', status: 307, ...typeof redirect === 'string' ? { to: redirect } : redirect }
      const { path } = parseRouteRuleKey(key)
      if (path.endsWith('/**')) {
        options.base = path.slice(0, -3)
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
 * Expand `appMiddleware` given as a name or a list of names into the record the server
 * runtime accepts. Matching entries are replaced, not mutated.
 *
 * @internal
 */
export function normalizeAppMiddlewareRules (routeRules: Record<string, Record<string, any> | undefined> | undefined): void {
  for (const route in routeRules) {
    const appMiddleware = routeRules[route]?.appMiddleware
    if (typeof appMiddleware !== 'string' && !Array.isArray(appMiddleware)) { continue }

    routeRules[route] = {
      ...routeRules[route],
      appMiddleware: Object.fromEntries([appMiddleware].flat().map(name => [name, true])),
    }
  }
}

/** A server builder's resolved route rules: a router in Nitro v3, a record keyed by pattern in Nitro v2. */
interface ResolvedRouteRulesHost {
  routing?: { routeRules: { routes: RouteRulesRoute[] } }
  options: { baseURL?: string, routeRules?: Record<string, Record<string, any>> }
}

/**
 * The route rules the build has resolved, as router entries.
 *
 * A server builder resolves its own (a module may push rules through `nitro:config`, and the
 * server may add rules of its own), so its resolved set is preferred where there is one.
 *
 * @internal
 */
export function resolveRouteRulesRoutes (nuxt: Nuxt): { routes: RouteRulesRoute[], baseURL: string } {
  const nitro = tryUseNitro() as ResolvedRouteRulesHost | undefined
  if (nitro?.routing) {
    return { routes: nitro.routing.routeRules.routes, baseURL: nitro.options.baseURL || '' }
  }
  if (nitro?.options.routeRules) {
    const routes = Object.entries(nitro.options.routeRules).map(([route, data]) => ({ route, method: '', data }))
    return { routes, baseURL: nitro.options.baseURL || '' }
  }
  const routeRules = normalizeRouteRules(nuxt.options.routeRules)
  normalizeAppMiddlewareRules(routeRules)
  const routes = Object.entries(routeRules)
    .map(([route, data]) => ({ route, method: '', data }))
  return { routes, baseURL: nuxt.options.app.baseURL || '' }
}

const DYNAMIC_SEGMENT_RE = /[:*(]/

function patternSegmentKinds (pattern: string, star: 'segment' | 'any'): Array<[kind: number, text: string]> {
  return routeRuleKeySegments(pattern).map((segment) => {
    if (SEGMENT_RES[star].catchAll.test(segment)) { return [0, ''] }
    if (star === 'any' && segment === '*') { return [1, ''] }
    return DYNAMIC_SEGMENT_RE.test(segment) ? [2, ''] : [3, segment]
  })
}

/**
 * The rank of each of `patterns`, by which a lookup orders the patterns it matches, least
 * specific first. A pattern ranks below the patterns it contains (by `compare`, which throws for
 * patterns it cannot relate), and otherwise below a pattern whose first segment of a different
 * kind is more specific, or failing that, whose first different static segment sorts after its
 * own. Patterns that differ only in their params share a rank. The patterns are keys
 * {@link assertSupportedRouteRuleKey} accepts, or such keys with a payload segment appended.
 * `star` is `any` when a `*` matches any number of segments, and `segment` when it matches
 * within one.
 *
 * @internal
 */
export function rankRouteRulePatterns (patterns: string[], compare: (a: string, b: string) => string, star: 'segment' | 'any'): Map<string, number> {
  const contained = new Map(patterns.map(pattern => [pattern, 0]))
  for (let i = 0; i < patterns.length; i++) {
    for (let j = i + 1; j < patterns.length; j++) {
      const [a, b] = [patterns[i]!, patterns[j]!]
      let relation: string
      try {
        relation = compare(a, b)
      } catch {
        continue
      }
      if (relation === 'superset') { contained.set(b, contained.get(b)! + 1) }
      if (relation === 'subset') { contained.set(a, contained.get(a)! + 1) }
    }
  }
  const kinds = new Map(patterns.map(pattern => [pattern, patternSegmentKinds(pattern, star)]))
  const compareRanks = (a: string, b: string) => {
    const [ka, kb] = [kinds.get(a)!, kinds.get(b)!]
    let texts = 0
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const [kindA = 4, textA = ''] = ka[i] ?? []
      const [kindB = 4, textB = ''] = kb[i] ?? []
      if (kindA !== kindB) { return kindA - kindB }
      texts ||= textA < textB ? -1 : textA > textB ? 1 : 0
    }
    return texts
  }
  const sorted = [...contained.keys()].sort((a, b) => contained.get(a)! - contained.get(b)! || compareRanks(a, b))
  const ranks = new Map<string, number>()
  sorted.forEach((pattern, i) => {
    const previous = sorted[i - 1]
    const tied = previous !== undefined && contained.get(previous) === contained.get(pattern) && compareRanks(previous, pattern) === 0
    ranks.set(pattern, tied ? ranks.get(previous)! : i)
  })
  return ranks
}

const RANKED_MATCHER_CODE = `(m => (method, path) => m(method, path).map(r => r.data).sort((a, b) => a.rank - b.rank))`

/**
 * Create a serializer for the rules of a compiled matcher that never returns the same code for two
 * routes. `compileRouterToString` emits one object per distinct code, and an object shared by two
 * routes of equal rank has no position among the other routes of that rank.
 *
 * @internal
 */
export function createRankedRouteRulesSerializer (serialize: (data: Record<string, any>) => string): (route: RankedRouteRules) => string {
  const routes = new Map<string, RankedRouteRules>()
  return (route) => {
    let code = `{rank:${route.rank},data:${serialize(route.data)}}`
    while (routes.has(code) && routes.get(code) !== route) { code += ' ' }
    routes.set(code, route)
    return code
  }
}

/**
 * Build a route-rules router over the rules that apply to a request with `method` (a page
 * request by default): patterns are registered under `baseURL`, and a lookup resolves every
 * pattern it matches, least specific first, as ranked by {@link rankRouteRulePatterns}.
 *
 * @internal
 */
export function createRouteRulesRouter (allRoutes: RouteRulesRoute[], baseURL: string, method = 'GET'): RouteRulesRouter {
  const routes = resolveMethodRouteRulesRoutes(allRoutes, method)
  const base = baseURL.endsWith('/') ? baseURL.slice(0, -1) : baseURL
  const ranks = rankRouteRulePatterns([...new Set(allRoutes.map(route => base + parseRouteRulesRoute(route).path))], compareRoutes, 'any')
  const createRankedRouter = (routes: RouteRulesRoute[]) => {
    const router = createRouter<RankedRouteRules>()
    for (const route of routes) {
      addRoute(router, '', base + route.route, { rank: ranks.get(base + route.route)!, data: route.data })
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
      if (!base && compiledRoutes.length === 1 && compiledRoutes[0]!.route === '/**') {
        const ranked = serializeRanked({ rank: ranks.get('/**')!, data: compiledRoutes[0]!.data })
        return `/* @__PURE__ */ (() => {const r=${ranked};return () => [r];})()`
      }
      const compiled = compileRouterToString(createRankedRouter(compiledRoutes), { matchAll: true, serialize: serializeRanked })
      return `/* @__PURE__ */ ${RANKED_MATCHER_CODE}(${compiled})`
    },
  }
}

/**
 * Source of the `normalizePath` and `mergeAllRouteRules` helpers a compiled matcher looks rules
 * up through, case-folding when `fold` is set: `decodeRoutePath`, `foldRouteCase`,
 * `routePathReadings` and `mergeAllRouteRules` are inlined by source so that the runtime lookup and the build-time key
 * normalisation cannot drift apart.
 *
 * @internal
 */
export function genNormalizePathCode (fold: boolean): string {
  return [
    `const decodeRoutePath = ${decodeRoutePath.toString()}`,
    `const encodeRoutePath = ${encodeRoutePath.toString()}`,
    fold ? `const foldRouteCase = ${foldRouteCase.toString()}` : ``,
    `const routePathReadings = ${routePathReadings.toString()}`,
    `const mergeAllRouteRules = ${mergeAllRouteRules.toString()}`,
    `const normalizePath = (path) => {`,
    `  if (typeof path !== 'string') { return path }`,
    `  return encodeRoutePath(${fold ? 'foldRouteCase(decodeRoutePath(path))' : 'decodeRoutePath(path)'})`,
    `}`,
  ].filter(Boolean).join('\n')
}

/**
 * Whether a `redirect` rule moves the tail of the path it matches onto its target.
 *
 * @internal
 */
export function isWildcardRedirect (redirect: unknown): boolean {
  return !!redirect && typeof redirect === 'object' && typeof (redirect as { to?: unknown }).to === 'string' && (redirect as { to: string }).to.includes('**')
}

/**
 * Resolve a wildcard `redirect`, kept by the route-rules matcher as `{ to, base }`, into the
 * path it redirects to: the part of `path` past the segments `base` matched replaces the `**`
 * of `to`, where a run of slashes or encoded slashes (`%2F`) separates two segments. A run of
 * separators leading that part collapses to one, so the target stays on the origin `to` names,
 * and in the query or fragment of `to` it is encoded as a single value.
 *
 * Inlined by source into the route-rules matcher, so it must not reference anything outside itself.
 *
 * @internal
 */
export function resolveWildcardRedirect<T extends { redirect?: unknown }> (rules: T, path: string): T {
  const redirect = rules.redirect as { to: string, base?: string } | string | undefined
  if (!redirect || typeof redirect !== 'object') { return rules }
  const pathname = path.replace(/[?#].*$/, '')
  let tail = (redirect.base || '').split('/').slice(1).reduce(rest => rest.replace(/^(?:\/|%2f)+(?:(?!%2f)[^/])*/i, ''), pathname)
  tail = tail.replace(/^(?:[/\\]|%(?:25)*(?:2f|5c))+/i, '/')
  if (tail === '/') { tail = '' }
  const to = redirect.to
  if (to.endsWith('/**')) {
    rules.redirect = to.slice(0, -3) + tail || '/'
    return rules
  }
  const index = to.indexOf('**')
  const query = to.search(/[?#]/)
  const value = tail.replace(/^\//, '')
  rules.redirect = to.slice(0, index) + (query !== -1 && index > query ? value.replace(/[#&+;=?]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase()) : value) + to.slice(index + 2)
  return rules
}

/**
 * Build a route-rules router whose keys are normalised with {@link normalizeRouteRuleKey},
 * mirroring the normalised lookup path used at runtime.
 *
 * `onDuplicate` is called when two distinct keys normalise onto the same path; the later
 * key wins.
 *
 * @internal
 */
export function createNormalizedRouteRulesRouter (routes: RouteRulesRoute[], baseURL: string | undefined, fold: boolean, onDuplicate?: (existing: string, route: string, key: string) => void, method = 'GET'): RouteRulesRouter {
  const normalizedKeys = new Map<string, string>()
  const normalizedRoutes = resolveMethodRouteRulesRoutes(routes, method).map((route) => {
    if (typeof route.route !== 'string') { return route }
    const path = normalizeRouteRuleKey(route.route, fold)
    const key = route.method ? `${route.method} ${path}` : path
    const original = route.method ? `${route.method} ${route.route}` : route.route
    const existing = normalizedKeys.get(key)
    if (existing !== undefined && existing !== original) {
      onDuplicate?.(existing, original, key)
    }
    normalizedKeys.set(key, original)
    return { ...route, route: path }
  })
  return createRouteRulesRouter(normalizedRoutes, normalizeRouteRulePath(escapeEncodedRouteSyntax(String(baseURL || '')), fold), method)
}
