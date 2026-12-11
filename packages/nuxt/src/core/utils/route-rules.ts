import { defu } from 'defu'
import { addRoute, compareRoutes, createRouter, findAllRoutes, findRoute } from 'rou3'
import { compileRouterToString } from 'rou3/compiler'
import { tryUseNitro } from '@nuxt/kit'
import {
  createNormalizedRouteRulesRouter as createNitroV3NormalizedRouteRulesRouter,
  decodeRoutePath as decodeNitroV3RoutePath,
  encodeRoutePath,
  findCaseDependentRouteRuleKeyPart as findNitroV3CaseDependentRouteRuleKeyPart,
  foldRouteCase as foldNitroV3RouteCase,
  isWildcardRedirect as isNitroV3WildcardRedirectTarget,
  mergeAllRouteRules,
  mergeMethodRouteRulesRoutes,
  normalizeAppMiddlewareRules as normalizeNitroV3AppMiddlewareRules,
  normalizeRouteRulePath as normalizeNitroV3RouteRulePath,
  normalizeRouteRules as normalizeNitroV3RouteRules,
  normalizeRouteRuleLookupPath,
  pageDiagnostics,
  parseRouteRulesRoute,
  rankRouteRulePatterns,
  resolveWildcardRedirect as resolveNitroV3WildcardRedirect,
  routePathReadings,
} from '@nuxt/kit/internal'
import type { RankedRouteRules, RouteRulesRoute, RouteRulesRouter } from '@nuxt/kit/internal'
import type { Nuxt, RouteRuleConfig } from '@nuxt/schema'
import { decodeRoutePath, foldRouteCase, resolveRoutePathDotSegments } from './index.ts'

/**
 * Route-rule keys the client-side matcher is compiled from; anything else is server-only.
 *
 * @internal
 */
export const VALID_MANIFEST_KEYS = ['prerender', 'redirect', 'appMiddleware', 'appLayout', 'cache', 'isr', 'swr', 'ssr', 'noScripts']

export type { RouteRulesRoute, RouteRulesRouter }

/**
 * Normalise a route-rule key or lookup path: resolve `.` and `..` segments, decode
 * percent-encoding, then case-fold (see {@link foldRouteCase}) when `fold` is set. Keys are
 * matched in decoded form so that a rule may be authored either decoded (`/测试`, the usual
 * case) or encoded (`/%E6%B5%8B%E8%AF%95`, the form the page route and the request path take). Dot segments
 * are resolved before decoding, so a double-encoded `%252e` stays a literal segment.
 * Decoding must precede case folding, or a percent-encoded non-ASCII character would never
 * fold.
 *
 * @internal
 */
export function normalizeRouteRulePath (path: string, fold: boolean): string {
  const decoded = decodeRoutePath(resolveRoutePathDotSegments(path))
  return fold ? foldRouteCase(decoded) : decoded
}

/**
 * Normalise a route-rule key as {@link normalizeRouteRulePath} does, except for its regex
 * constraints (`:id(\\D+)`), which are never folded, and in which a percent-encoded character
 * decodes to a literal match of that character rather than to regex syntax. A `*` segment
 * becomes a param, so it matches exactly one segment.
 *
 * @internal
 */
export function normalizeRouteRuleKey (key: string, fold: boolean): string {
  return splitRouteConstraints(key)
    .map(part => part.constraint ? decodeRouteConstraint(part.text) : normalizeRouteRulePath(part.text, fold))
    .join('')
    .replace(STAR_SEGMENT_RE, '/:_')
}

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
 * (see {@link foldRouteCase}), such as `A`, `[A-Z]`, `\x41` or `%C3%89`, or a negated class that
 * matches one form but not the other, such as `[^A-Z]`. Request paths are case-folded before they
 * are matched when routing is case-insensitive, so such a constraint would not match the way it
 * reads.
 *
 * @internal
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
 *
 * @internal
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
 *
 * @internal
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
      rules.cache = cache === false ? false : cache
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

/**
 * The route rules the build has resolved, as router entries.
 *
 * A server builder resolves its own (a module may push rules through `nitro:config`, and the
 * server may add rules of its own), so its resolved set is preferred where there is one.
 *
 * @internal
 */
export function resolveRouteRulesRoutes (nuxt: Nuxt): { routes: RouteRulesRoute[], baseURL: string } {
  const nitro = tryUseNitro()
  let rules: Record<string, Record<string, any>>
  if (nitro) {
    rules = nitro.options.routeRules
  } else {
    rules = normalizeRouteRules(nuxt.options.routeRules)
    normalizeAppMiddlewareRules(rules)
  }
  const baseURL = (nitro ? nitro.options.baseURL : nuxt.options.app.baseURL) || ''
  const routes = Object.entries(rules).map(([route, data]) => ({ route, method: '', data }))
  return { routes, baseURL }
}

/**
 * Resolve the route rules that apply to `path`, merged most-specific-last.
 *
 * The router is expected to have been built with keys normalised by
 * {@link normalizeRouteRuleKey} under the same `fold`, so that lookups match them.
 *
 * @internal
 */
export function resolveRouteRules<T extends Record<string, any>> (router: RouteRulesRouter, path: string, fold: boolean): T {
  return mergeAllRouteRules(path => router.matchAllRanked('', normalizeRouteRulePath(path, fold)), path, rules => defu({} as T, ...rules.map(r => r.data).reverse()))
}

const RANKED_MATCHER_CODE = `(m => (method, path) => m(method, path).map(r => r.data).sort((a, b) => a.rank - b.rank))`

/**
 * Build a route-rules router: patterns are registered under `baseURL`, and a lookup resolves
 * every pattern it matches, least specific first, as ranked by `rankRouteRulePatterns`.
 *
 * @internal
 */
export function createRouteRulesRouter (routes: RouteRulesRoute[], baseURL: string): RouteRulesRouter {
  const base = baseURL.endsWith('/') ? baseURL.slice(0, -1) : baseURL
  const ranks = rankRouteRulePatterns([...new Set(routes.map(route => base + route.route))], compareRoutes, 'segment')
  const positions = new Map(routes.map((route, i) => [route, i]))
  const createRankedRouter = (routes: RouteRulesRoute[]) => {
    const router = createRouter<RankedRouteRules & { route: number }>()
    for (const route of routes) {
      addRoute(router, route.method || '', base + route.route, { rank: ranks.get(base + route.route)!, route: positions.get(route)!, data: route.data })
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
      // rou3 0.9 compiles routes with equal serialized data to one shared object, so each keeps its position
      const serializeRanked = ({ rank, route, data }: RankedRouteRules & { route?: number }) => `{rank:${rank},route:${route},data:${serialize(data)}}`
      // a lone catch-all under no base matches every path, so it compiles to its rules rather
      // than a lookup; under a base the router compiles the prefix check itself
      if (!base && compiledRoutes.length === 1 && compiledRoutes[0]!.route === '/**' && !compiledRoutes[0]!.method) {
        const ranked = serializeRanked({ rank: ranks.get('/**')!, route: 0, data: compiledRoutes[0]!.data })
        return `/* @__PURE__ */ (() => {const r=${ranked};return () => [r];})()`
      }
      const compiled = compileRouterToString(createRankedRouter(compiledRoutes), undefined, { matchAll: true, serialize: serializeRanked })
      return `/* @__PURE__ */ ${RANKED_MATCHER_CODE}(${compiled})`
    },
  }
}

/**
 * Source of the `normalizePath` and `mergeAllRouteRules` helpers a compiled matcher looks rules
 * up through: `decodeRoutePath`, `resolveRoutePathDotSegments`, `foldRouteCase`,
 * `routePathReadings` and `mergeAllRouteRules` are inlined by source so that the runtime lookup
 * and the build-time key normalisation cannot drift apart.
 *
 * @internal
 */
export const normalizePathCode: string = [
  `const decodeRoutePath = ${decodeRoutePath.toString()}`,
  `const resolveRoutePathDotSegments = ${resolveRoutePathDotSegments.toString()}`,
  `const foldRouteCase = ${foldRouteCase.toString()}`,
  `const routePathReadings = ${routePathReadings.toString()}`,
  `const mergeAllRouteRules = ${mergeAllRouteRules.toString()}`,
  `const normalizePath = (path, fold) => {`,
  `  if (typeof path !== 'string') { return path }`,
  `  const decoded = decodeRoutePath(resolveRoutePathDotSegments(path))`,
  `  return fold ? foldRouteCase(decoded) : decoded`,
  `}`,
].join('\n')

/**
 * Whether a `redirect` rule moves the tail of the path it matches onto its target.
 *
 * @internal
 */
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
 *
 * @internal
 */
export function resolveWildcardRedirect<T extends { redirect?: unknown }> (rules: T, path: string): T {
  const redirect = rules.redirect as { to: string, base?: string } | string | undefined
  if (!redirect || typeof redirect !== 'object') { return rules }
  const pathname = path.replace(/[?#].*$/, '')
  const base = redirect.base
  let tail = pathname
  if (base) {
    tail = /\*\*|:\w+[?*+]/.test(base)
      ? (pathname.startsWith(base) ? pathname.slice(base.length) : pathname)
      : base.split('/').slice(1).reduce(rest => rest.replace(/^(?:\/|%2f)+(?:(?!%2f)[^/])*/i, ''), pathname)
  }
  tail = tail.replace(/^(?:[/\\]|%(?:25)*(?:2f|5c))+/i, '/')
  if (tail === '/') { tail = '' }
  rules.redirect = redirect.to.slice(0, -3) + tail || '/'
  return rules
}

/**
 * Build a route-rules router whose keys are normalised by {@link normalizeRouteRuleKey},
 * mirroring the normalised lookup path used at runtime.
 *
 * `onDuplicate` is called when two distinct keys normalise onto the same path; the later
 * key wins.
 *
 * @internal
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

/**
 * Route-rule matching in the pattern syntax of the server a Nuxt instance builds with: rou3 0.9
 * for nitropack, and rou3 1.0 (through `@nuxt/kit`) for Nitro v3.
 *
 * @internal
 */
export interface RouteRulesMatching {
  nitroMajor: 2 | 3
  /** The resolved route rules as router entries, keyed as they were resolved. */
  resolveRoutes (nuxt: Nuxt): RouteRulesRoute[]
  /** The entries that apply to a page request. */
  resolvePageRoutes (routes: RouteRulesRoute[]): RouteRulesRoute[]
  /** A router over page requests whose keys are normalised the way lookups are. */
  createRouter (routes: RouteRulesRoute[], fold: boolean, onDuplicate?: (existing: string, route: string, key: string) => void): RouteRulesRouter
  /** Whether a path matches any of `patterns`. */
  createPatternMatcher (patterns: string[], fold: boolean): (path: string) => boolean
  /** The rules a router built with {@link RouteRulesMatching.createRouter} resolves for `path`, merged most-specific-last. */
  resolveRouteRules<T extends Record<string, any>> (router: RouteRulesRouter, path: string, fold: boolean): T
  normalizeRouteRulePath (path: string, fold: boolean): string
  findCaseDependentRouteRuleKeyPart (key: string): string | undefined
  isWildcardRedirect (redirect: unknown): boolean
  /** Source of `normalizePath(path, fold)` and `mergeAllRouteRules(match, path, merge)` for a compiled matcher. */
  normalizePathCode: string
  /** Source of `resolveWildcardRedirect(rules, path)` for a compiled matcher. */
  resolveWildcardRedirectCode: string
  /** The name of a param at the start of a pattern. */
  paramRE: RegExp
}

const NITROPACK_PARAM_RE = /^:[\w-]+/
const NITRO_V3_PARAM_RE = /^:[A-Z_]\w*/i

const nitropackMatching: RouteRulesMatching = {
  nitroMajor: 2,
  resolveRoutes: nuxt => resolveRouteRulesRoutes(nuxt).routes,
  resolvePageRoutes: routes => routes,
  createRouter: (routes, fold, onDuplicate) => createNormalizedRouteRulesRouter(routes, '', fold, onDuplicate),
  createPatternMatcher (patterns, fold) {
    const router = createRouter<true>()
    for (const pattern of patterns) {
      addRoute(router, '', normalizeRouteRulePath(pattern, fold), true)
    }
    return path => !!findRoute(router, '', normalizeRouteRulePath(path, fold))
  },
  resolveRouteRules,
  normalizeRouteRulePath,
  findCaseDependentRouteRuleKeyPart,
  isWildcardRedirect,
  normalizePathCode,
  resolveWildcardRedirectCode: `const resolveWildcardRedirect = ${resolveWildcardRedirect.toString()}`,
  paramRE: NITROPACK_PARAM_RE,
}

const nitroV3Matching: RouteRulesMatching = {
  nitroMajor: 3,
  resolveRoutes (nuxt) {
    const nitro = tryUseNitro()
    let rules: Record<string, Record<string, any>>
    if (nitro) {
      rules = nitro.options.routeRules
    } else {
      rules = normalizeNitroV3RouteRules(nuxt.options.routeRules)
      normalizeNitroV3AppMiddlewareRules(rules)
    }
    return Object.entries(rules).map(([route, data]) => ({ route, method: '', data }))
  },
  resolvePageRoutes: routes => mergeMethodRouteRulesRoutes(routes),
  createRouter: (routes, fold, onDuplicate) => createNitroV3NormalizedRouteRulesRouter(mergeMethodRouteRulesRoutes(routes), '', fold, onDuplicate),
  createPatternMatcher (patterns, fold) {
    const router = createNitroV3NormalizedRouteRulesRouter(patterns.map(route => ({ route, data: {} })), '', fold)
    return path => router.matchAll('', normalizeRouteRuleLookupPath(path, fold)).length > 0
  },
  resolveRouteRules: <T extends Record<string, any>> (router: RouteRulesRouter, path: string, fold: boolean): T =>
    mergeAllRouteRules(path => router.matchAllRanked('', normalizeRouteRuleLookupPath(path, fold)), path, rules => defu({} as T, ...rules.map(r => r.data).reverse())),
  normalizeRouteRulePath: normalizeNitroV3RouteRulePath,
  findCaseDependentRouteRuleKeyPart: findNitroV3CaseDependentRouteRuleKeyPart,
  // a target interpolates the matched tail when it ends with `/**`, or when the key ends with a
  // catch-all, which is what gives the redirect a `base`
  isWildcardRedirect: redirect => isNitroV3WildcardRedirectTarget(redirect) && ((redirect as { to: string }).to.endsWith('/**') || (redirect as { base?: string }).base !== undefined),
  normalizePathCode: [
    `const decodeRoutePath = ${decodeNitroV3RoutePath.toString()}`,
    `const encodeRoutePath = ${encodeRoutePath.toString()}`,
    `const foldRouteCase = ${foldNitroV3RouteCase.toString()}`,
    `const routePathReadings = ${routePathReadings.toString()}`,
    `const mergeAllRouteRules = ${mergeAllRouteRules.toString()}`,
    `const normalizePath = (path, fold) => {`,
    `  if (typeof path !== 'string') { return path }`,
    `  const decoded = decodeRoutePath(path)`,
    `  return encodeRoutePath(fold ? foldRouteCase(decoded) : decoded)`,
    `}`,
  ].join('\n'),
  resolveWildcardRedirectCode: `const resolveWildcardRedirect = ${resolveNitroV3WildcardRedirect.toString()}`,
  paramRE: NITRO_V3_PARAM_RE,
}

/**
 * The route-rule matching for the server `nuxt` builds with.
 *
 * @internal
 */
export function getRouteRulesMatching (nuxt: { options: Pick<Nuxt['options'], '_nitroMajor'> }): RouteRulesMatching {
  return nuxt.options._nitroMajor === 3 ? nitroV3Matching : nitropackMatching
}

const CATCH_ALL_NAME_RE = /^:\w+/

/**
 * The first part of a route-rule key that matches different paths in the pattern syntax of Nitro
 * v3 than in that of nitropack: a single `*`, a `(.*)` constraint, a `**` followed by more of the
 * pattern, or a param name that is not an identifier.
 *
 * @internal
 */
export function findChangedRouteRuleKeyPart (key: string): string | undefined {
  const { path } = parseRouteRulesRoute({ route: key, data: {} })
  let modifiable = false
  for (let index = 0; index < path.length;) {
    const char = path[index]!
    if (char === '\\') {
      index += 2
      modifiable = false
      continue
    }
    if (char === ':') {
      const name = NITROPACK_PARAM_RE.exec(path.slice(index))?.[0]
      if (!name) {
        index++
        modifiable = false
        continue
      }
      if (name !== NITRO_V3_PARAM_RE.exec(path.slice(index))?.[0]) { return name }
      const length = groupLength(path, index + name.length)
      if (length && path.slice(index + name.length, index + name.length + length) === '(.*)' && !/[?*+]/.test(path[index + name.length + length] || '')) {
        return path.slice(index, index + name.length + length)
      }
      index += name.length + length
      modifiable = true
      continue
    }
    if (char === '(') {
      const length = groupLength(path, index)
      if (path.slice(index, index + length) === '(.*)' && !/[?*+]/.test(path[index + length] || '')) { return '(.*)' }
      index += length
      modifiable = true
      continue
    }
    if (char === '*') {
      if (path[index + 1] === '*') {
        const end = index + 2 + (CATCH_ALL_NAME_RE.exec(path.slice(index + 2))?.[0].length ?? 0)
        if (path.slice(end).replace(/^\/$/, '')) { return path.slice(index) }
        index = end
        modifiable = false
        continue
      }
      if (!modifiable) { return '*' }
    }
    modifiable = char === '}'
    index++
  }
}

function groupLength (pattern: string, index: number): number {
  if (pattern[index] !== '(') { return 0 }
  let depth = 0
  let inClass = false
  for (let cursor = index; cursor < pattern.length; cursor++) {
    const char = pattern[cursor]
    if (char === '\\') {
      cursor++
    } else if (inClass) {
      inClass = char !== ']'
    } else if (char === '[') {
      inClass = true
    } else if (char === '(') {
      depth++
    } else if (char === ')' && --depth === 0) {
      return cursor + 1 - index
    }
  }
  return pattern.length - index
}

const reportedChangedRouteRuleKeys = new WeakMap<Nuxt, Set<string>>()

/**
 * Report each route-rule key whose pattern matches different paths on Nitro v3 than on
 * nitropack, once per key, when `nuxt` builds with Nitro v3.
 *
 * @internal
 */
export function reportChangedRouteRuleKeys (nuxt: Nuxt, routes: RouteRulesRoute[]): void {
  if (nuxt.options._nitroMajor !== 3) { return }
  const reported = reportedChangedRouteRuleKeys.get(nuxt) ?? reportedChangedRouteRuleKeys.set(nuxt, new Set()).get(nuxt)!
  for (const { route } of routes) {
    if (typeof route !== 'string' || reported.has(route)) { continue }
    const part = findChangedRouteRuleKeyPart(route)
    if (part === undefined) { continue }
    reported.add(route)
    pageDiagnostics.NUXT_B4029({ route, part })
  }
}
