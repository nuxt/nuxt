import { isDeepStrictEqual } from 'node:util'
import { expect } from 'vitest'
import fc from 'fast-check'
import { defu } from 'defu'
import type { Nuxt } from 'nuxt/schema'
import { routePathReadings } from '@nuxt/kit/internal'

import { pathArbitrary, pathSpellingArbitrary, separatedPathArbitrary } from './route-rules-spec.ts'

import { getRouteRulesMatching } from './route-rules-main-oracle/kit/route-rules-matching.ts'
import type { RouteRulesMatching } from './route-rules-main-oracle/kit/route-rules-matching.ts'
import { routeRulesTemplate } from './route-rules-main-oracle/nuxt/templates.ts'
import { createRouteRulesMatcher } from './route-rules-main-oracle/vite-server/route-rules.ts'

type RouteRules = Record<string, Record<string, any>>
type Resolve = (path: string) => Record<string, any>

const STATIC_SEGMENTS = ['a', 'b', 'A', 'en', 'admin', '_payload.json']

const keySegment = fc.oneof(fc.constantFrom(...STATIC_SEGMENTS), fc.constantFrom(':p', ':q'), fc.constant('*'))
const key = fc.tuple(fc.array(keySegment, { maxLength: 3 }), fc.boolean())
  .filter(([segments, wildcard]) => segments.filter(segment => segment === '*').length + Number(wildcard) <= 1 && new Set(segments.filter(segment => segment.startsWith(':'))).size === segments.filter(segment => segment.startsWith(':')).length)
  .map(([segments, wildcard]) => '/' + [...segments, ...wildcard ? ['**'] : []].join('/'))

const appMiddleware = fc.oneof(
  fc.constantFrom('auth', 'log'),
  fc.subarray(['auth', 'log'], { minLength: 1 }),
  fc.record({ auth: fc.boolean(), log: fc.boolean() }, { requiredKeys: [] }),
)

const headers = fc.record({
  'cache-control': fc.constantFrom('public, max-age=60', 'private, no-store'),
  'access-control-allow-origin': fc.constantFrom('*', 'https://a.example'),
  'access-control-allow-methods': fc.constantFrom('GET', 'GET,POST'),
}, { requiredKeys: [] })

const guardRule = (key: string) => fc.record({
  appLayout: fc.constant(key),
  appMiddleware,
  ssr: fc.boolean(),
  cache: fc.constantFrom(false, { maxAge: 60 }),
  swr: fc.constantFrom(true, false, 60),
  isr: fc.constantFrom(true, false, 60),
  redirect: fc.constantFrom('/r', { to: '/r/**', statusCode: 301 }),
  headers,
}, { requiredKeys: [] })

/**
 * Rule sets of up to five keys with optional `appLayout`, `appMiddleware` (as a name, a list
 * or a record), `ssr`, `cache`, `swr`, `isr`, `redirect`, and `cache-control` and
 * `access-control-*` headers.
 */
export const guardRouteRulesArbitrary = fc.uniqueArray(key, { minLength: 1, maxLength: 5 })
  .chain(keys => fc.tuple(...keys.map(key => guardRule(key).map(data => [key, data] as const))))
  .map(entries => Object.fromEntries(entries) as RouteRules)

/** Load a compiled `#build/route-rules.mjs` matcher. */
export function evaluateClientRouteRules (contents: string): Resolve {
  return new Function('defu', contents
    .replace(/^import \{ defu \} from .*$/m, '')
    .replace(/^import routerOptions from .*$/m, 'const routerOptions = { sensitive: false }')
    .replace(/^export const hasRedirects = .*$/m, '')
    .replace('export default', 'return'))(defu) as Resolve
}

/** A Nuxt instance of a case-insensitive app at `/` with `routeRules`. */
export function createNuxt (routeRules: RouteRules, options: Record<string, unknown> = {}, nuxt: Record<string, unknown> = {}): Nuxt {
  return {
    options: { app: { baseURL: '/' }, router: { options: { sensitive: false } }, routeRules, _payloadRouteRuleKeys: [], ...options },
    ...nuxt,
  } as unknown as Nuxt
}

/** The build-time resolver and the client matcher of origin/main with `matching`, for a Nuxt instance with the properties of `nuxt`. */
export function createMainEngine (matching: RouteRulesMatching, nuxt: Record<string, unknown> = {}) {
  return {
    build (routeRules: RouteRules): Resolve {
      const router = matching.createRouter(matching.resolvePageRoutes(matching.resolveRoutes(createNuxt(routeRules, {}, nuxt))), true)
      return path => matching.resolveRouteRules(router, path, true)
    },
    async client (routeRules: RouteRules): Promise<Resolve> {
      return evaluateClientRouteRules(await routeRulesTemplate.getContents!({ nuxt: createNuxt(routeRules, {}, nuxt), app: undefined!, options: routeRulesTemplate.options! }))
    },
  }
}

/** The build-time resolver and the client matcher of origin/main with the default route rule matching. */
export const mainKit = createMainEngine(getRouteRulesMatching(undefined))

/** The build-time resolver of origin/main with the vite server builder. */
export const mainViteServer = {
  build: (routeRules: RouteRules): Resolve => createRouteRulesMatcher(createNuxt(routeRules)),
}

const CACHE_RULE_NAMES = ['cache', 'swr', 'isr', 'payload']
const UNCACHED = 'private, no-store'

function enabledMiddleware (appMiddleware: unknown): string[] {
  if (typeof appMiddleware === 'string') { return [appMiddleware] }
  if (Array.isArray(appMiddleware)) { return appMiddleware }
  return Object.entries((appMiddleware || {}) as Record<string, boolean>).filter(([, enabled]) => enabled).map(([name]) => name)
}

/**
 * The guard rules that `branch` resolves weaker than `main`: a named app middleware `main`
 * enables that `branch` does not, `ssr: false` that `branch` drops, a caching rule that `main`
 * does not apply, and a `cache-control` or `access-control-*` header other than `main`'s (or,
 * for `cache-control`, `private, no-store`).
 */
export function weakenedGuards (main: Record<string, any>, branch: Record<string, any>): string[] {
  const weakened: string[] = []
  const enabled = enabledMiddleware(branch.appMiddleware)
  weakened.push(...enabledMiddleware(main.appMiddleware).filter(name => !enabled.includes(name)).map(name => `appMiddleware.${name}`))
  if (main.ssr === false && branch.ssr !== false) { weakened.push('ssr') }
  weakened.push(...CACHE_RULE_NAMES.filter(name => branch[name] && JSON.stringify(branch[name]) !== JSON.stringify(main[name])))
  const mainHeaders = (main.headers || {}) as Record<string, string>
  const branchHeaders = (branch.headers || {}) as Record<string, string>
  if (mainHeaders['cache-control'] !== undefined && branchHeaders['cache-control'] === undefined) { weakened.push('cache-control') }
  for (const [name, value] of Object.entries(branchHeaders)) {
    if (name === 'cache-control' ? value !== UNCACHED && value !== mainHeaders[name] : name.startsWith('access-control-') && value !== mainHeaders[name]) {
      weakened.push(name)
    }
  }
  return weakened
}

/** Resolves the rules of a path for a rule set, throwing when it rejects the rule set. */
export type Resolver = (routeRules: RouteRules) => Resolve | Promise<Resolve>

/** The ways the branch intentionally resolves route rules otherwise than origin/main. */
export const MAIN_EXCEPTIONS = {
  mergeOrder: 'the same rules merged in containment order, with the rules of every reading of a path ranked together',
  readings: 'the value of a rule other than `appMiddleware` for another reading of the path, which the build-time resolver ranks together with the path as the client matcher does',
  starSegment: 'a `*` segment in a nitropack key matches exactly one segment, as a param does',
} as const

const STAR_SEGMENT_RE = /\/\*(?=\/|$)/g

/** `resolve` with each `*` segment of a key read as a param ({@link MAIN_EXCEPTIONS.starSegment}). */
export function withStarSegmentsAsParams (resolve: Resolver): Resolver {
  return routeRules => resolve(Object.fromEntries(Object.entries(routeRules).map(([key, rules]) => [key.replace(STAR_SEGMENT_RE, '/:_'), rules])))
}

/** The keys of `routeRules` that `resolve` matches for any of `paths`. */
async function matchedKeys (resolve: Resolver, routeRules: RouteRules, paths: string[]) {
  const keys: string[] = []
  for (const key of Object.keys(routeRules)) {
    const resolveKey = await resolve({ [key]: { appLayout: key } })
    if (paths.some(path => resolveKey(path).appLayout === key)) {
      keys.push(key)
    }
  }
  return keys
}

/** The leaves of `rules` as dotted names, each with its value in JSON. */
function leaves (rules: Record<string, any>, prefix = ''): Array<[string, string]> {
  return Object.entries(rules).flatMap(([name, value]): Array<[string, string]> => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length
    ? leaves(value, `${prefix}${name}.`)
    : [[`${prefix}${name}`, JSON.stringify(value)]])
}

const isSameLeaf = (a: string, b: string) => a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`)

interface MergeOrderOptions {
  /** The paths main matches keys for, `path` by default. */
  mainPaths?: string[]
  /** The rules main resolves, which `actual` must have the leaves of, and no others when `mainPaths` is `path`. */
  expected?: Record<string, any>
  /** The leaves of `actual` to check, all by default. */
  leaf?: (name: string) => boolean
}

/**
 * Whether `branch` resolves `actual` for `path` by merging the rules of the keys `main` matches
 * in another order ({@link MAIN_EXCEPTIONS.mergeOrder}): `branch` matches the same keys of
 * `routeRules`, and each leaf of `actual` has a value `main` resolves from one of those keys
 * alone for a reading of the path.
 */
async function isMergeOrder (main: Resolver, branch: Resolver, routeRules: RouteRules, path: string, actual: Record<string, any>, { mainPaths = [path], expected, leaf = () => true }: MergeOrderOptions = {}) {
  const keys = await matchedKeys(main, routeRules, mainPaths)
  if (!isDeepStrictEqual(keys, await matchedKeys(branch, routeRules, [path]))) {
    return false
  }
  const actualLeaves = leaves(actual).filter(([name]) => leaf(name))
  const actualNames = actualLeaves.map(([name]) => name)
  const expectedNames = leaves(expected || {}).map(([name]) => name).filter(name => leaf(name))
  if (!expectedNames.every(name => actualNames.some(other => isSameLeaf(name, other))) || (mainPaths.length === 1 && expected && !actualNames.every(name => expectedNames.some(other => isSameLeaf(name, other))))) {
    return false
  }
  const values = new Set<string>()
  for (const key of keys) {
    const resolveKey = await main({ [key]: routeRules[key]! })
    for (const reading of routePathReadings(path)) {
      for (const [name, value] of leaves(resolveKey(reading))) {
        values.add(`${name}=${value}`)
      }
    }
  }
  return actualLeaves.every(([name, value]) => values.has(`${name}=${value}`))
}

/**
 * Whether `branch` leaves out the app middleware `name` for `path` only through
 * {@link MAIN_EXCEPTIONS.mergeOrder}: for each reading of the path that `mainReading` (main
 * resolving a single reading) enables `name` for, one of the keys `mainReading` matches for that
 * reading enables `name` and another disables it, and `branch` leaves it out when given only
 * those keys.
 */
async function isMiddlewareMergeOrder (name: string, mainReading: Resolver, branch: Resolver, routeRules: RouteRules, path: string) {
  const resolveReading = await mainReading(routeRules)
  for (const reading of routePathReadings(path)) {
    if (enabledMiddleware(resolveReading(reading).appMiddleware).includes(name)) {
      const keys = await matchedKeys(mainReading, routeRules, [reading])
      const middleware = await Promise.all(keys.map(async key => (await mainReading({ [key]: routeRules[key]! }))(reading).appMiddleware))
      if (!middleware.some(value => enabledMiddleware(value).includes(name)) || !middleware.some(value => !!value && typeof value === 'object' && (value as Record<string, unknown>)[name] === false)) {
        return false
      }
      const resolveBranch = await branch(Object.fromEntries(keys.map(key => [key, routeRules[key]!])))
      if (enabledMiddleware(resolveBranch(reading).appMiddleware).includes(name)) {
        return false
      }
    }
  }
  return true
}

/** Whether `rules` has the value `reading` resolves for the guard rule `name` other than `appMiddleware`. */
function isFromReading (name: string, rules: Record<string, any>, reading: Record<string, any>) {
  if (name === 'ssr' || CACHE_RULE_NAMES.includes(name)) {
    return reading[name] !== undefined && isDeepStrictEqual(rules[name], reading[name])
  }
  return !name.startsWith('appMiddleware.') && reading.headers?.[name] !== undefined && rules.headers?.[name] === reading.headers[name]
}

const singleReadingPathArbitrary = pathArbitrary.chain(pathSpellingArbitrary).filter(path => routePathReadings(path).length === 1)

const anyPathArbitrary = fc.oneof(pathArbitrary.chain(pathSpellingArbitrary), separatedPathArbitrary)

interface PropertyOptions {
  numRuns?: number
  examples?: Array<[RouteRules, string[]]>
}

const REJECTED_KEY_RE = /^NUXT_B40(?:22|26|27|30):/

async function load (main: Resolver, branch: Resolver, routeRules: RouteRules) {
  let resolveBranch: Resolve
  try {
    resolveBranch = await branch(routeRules)
  } catch (error) {
    if (error instanceof Error && REJECTED_KEY_RE.test(error.message)) { return }
    throw error
  }
  return { main: await main(routeRules), branch: resolveBranch }
}

/**
 * Assert that `branch` resolves the rules `main` resolves for every path with a single reading,
 * or the same rules in another order ({@link MAIN_EXCEPTIONS.mergeOrder}). Rule sets `branch`
 * rejects are skipped.
 */
export function assertSameAsMainForSingleReadingPaths (main: Resolver, branch: Resolver, { numRuns = 500, examples }: PropertyOptions = {}) {
  return fc.assert(fc.asyncProperty(guardRouteRulesArbitrary, fc.array(singleReadingPathArbitrary, { minLength: 1, maxLength: 5 }), async (routeRules, paths) => {
    const resolvers = await load(main, branch, routeRules)
    for (const path of resolvers ? paths : []) {
      const expected = resolvers!.main(path)
      const actual = resolvers!.branch(path)
      if (!isDeepStrictEqual(expected, actual)) {
        expect(await isMergeOrder(main, branch, routeRules, path, actual, { expected }), `${path}: ${JSON.stringify({ main: expected, branch: actual })}`).toBe(true)
      }
    }
  }), { numRuns, examples })
}

/**
 * Assert that `branch` resolves no weaker guard rules than `main` for any path (see
 * {@link weakenedGuards}), except in {@link MAIN_EXCEPTIONS.mergeOrder} and, with `readings` set,
 * in {@link MAIN_EXCEPTIONS.readings}. `mainReading` resolves the rules of main for a single
 * reading of a path. Rule sets `branch` rejects are skipped.
 */
export function assertNoWeakerThanMain (main: Resolver, branch: Resolver, { mainReading, readings = false, numRuns = 500, examples }: PropertyOptions & { mainReading: Resolver, readings?: boolean }) {
  return fc.assert(fc.asyncProperty(guardRouteRulesArbitrary, fc.array(anyPathArbitrary, { minLength: 1, maxLength: 5 }), async (routeRules, paths) => {
    const resolvers = await load(main, branch, routeRules)
    for (const path of resolvers ? paths : []) {
      const expected = resolvers!.main(path)
      const actual = resolvers!.branch(path)
      const mainPaths = readings ? routePathReadings(path) : [path]
      const otherReadings = mainPaths.slice(1).map(reading => resolvers!.main(reading))
      const weakened = weakenedGuards(expected, actual).filter(name => !otherReadings.some(reading => isFromReading(name, actual, reading)))
      const middleware = weakened.filter(name => name.startsWith('appMiddleware.'))
      let unexplained = weakened.filter(name => !middleware.includes(name))
      const names = unexplained.map(name => CACHE_RULE_NAMES.includes(name) || name === 'ssr' ? name : `headers.${name}`)
      if (unexplained.length && await isMergeOrder(main, branch, routeRules, path, actual, { mainPaths, expected, leaf: leaf => names.some(name => leaf === name || leaf.startsWith(`${name}.`)) })) {
        unexplained = []
      }
      for (const name of middleware) {
        if (!await isMiddlewareMergeOrder(name.slice('appMiddleware.'.length), mainReading, branch, routeRules, path)) {
          unexplained.push(name)
        }
      }
      expect(unexplained, `${path}: ${JSON.stringify({ main: expected, branch: actual })}`).toEqual([])
    }
  }), { numRuns, examples })
}
