import fc from 'fast-check'
import { defu } from 'defu'

type RouteRules = Record<string, Record<string, any>>

type Segment = { kind: 'static', text: string } | { kind: 'param' } | { kind: 'star' } | { kind: 'wildcard' }

export interface SpecOptions {
  /**
   * How a pattern segment of `*` matches: one path segment, or, as rou3 1.0 reads it, any run of
   * characters. In that reading, a `*` can only end a key, and matches any number of segments.
   */
  star?: 'segment' | 'any'
  /** Whether a key takes precedence over the keys matching a strict superset of its paths. Defaults to `true`. */
  containment?: boolean
  /** Whether a page that no rule sets `ssr` for is server-rendered. Defaults to `false`. */
  ssrByDefault?: boolean
}

function parseKey (key: string, { star = 'segment' }: SpecOptions): Segment[] {
  if (star === 'any' && key.includes('/*/')) { throw new Error(`Unspecified \`*\` segment in \`${key}\``) }
  const texts = key.split('/').slice(1).filter(Boolean)
  return texts.map((text, i): Segment => {
    if (text === '**') { return { kind: 'wildcard' } }
    if (text === '*' && star === 'any' && i === texts.length - 1) { return { kind: 'star' } }
    return text === '*' || text.startsWith(':') ? { kind: 'param' } : { kind: 'static', text: text.toLowerCase() }
  })
}

function pathSegments (path: string): string[] {
  const segments = (path.endsWith('/') ? path.slice(0, -1) : path).split('/').slice(1)
  if (segments.at(-1) === '') { segments.pop() }
  return segments
}

function keyMatches (key: Segment[], path: string[]): boolean {
  for (const [i, segment] of key.entries()) {
    if (segment.kind === 'wildcard' || segment.kind === 'star') { return true }
    if (i >= path.length) { return false }
    if (segment.kind === 'static' && segment.text !== path[i]) { return false }
  }
  return key.length === path.length
}

const RANK = { wildcard: 0, star: 1, param: 2, static: 3 }

const rank = (segment: Segment | undefined) => segment ? RANK[segment.kind] : 4

function compareKeys (a: Segment[], b: Segment[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const order = rank(a[i]) - rank(b[i])
    if (order) { return order }
  }
  return 0
}

const isCatchAllSegment = (segment: Segment | undefined) => segment?.kind === 'wildcard' || segment?.kind === 'star'

/** Whether key `a` matches every path key `b` matches. */
function contains (a: Segment[], b: Segment[]): boolean {
  for (let i = 0; ; i++) {
    if (isCatchAllSegment(a[i])) { return true }
    if (isCatchAllSegment(b[i]) || !a[i] || !b[i]) { return !a[i] && !b[i] }
    if (a[i]!.kind === 'static' && (b[i]!.kind !== 'static' || (b[i] as { text: string }).text !== (a[i] as { text: string }).text)) { return false }
  }
}

/** For each key, the number of other keys matching a strict superset of the paths it matches. */
const containmentRanks = (keys: Segment[][]) => keys.map(b => keys.filter(a => contains(a, b) && !contains(b, a)).length)

function resolveSpec (routeRules: RouteRules, keys: Array<[string, Segment[]]>, path: string, { containment = true }: SpecOptions): Record<string, any> {
  const segments = pathSegments(path)
  const ranks = containment ? containmentRanks(keys.map(([, key]) => key)) : keys.map(() => 0)
  const matches = keys
    .map((entry, i) => [...entry, ranks[i]!] as const)
    .filter(([, key]) => keyMatches(key, segments))
    .sort(([, a, rankA], [, b, rankB]) => rankA - rankB || compareKeys(a, b))
  return defu({}, ...matches.reverse().map(([key]) => routeRules[key]!))
}

/** Rules for a lowercase path without dot segments, encoded characters or repeated slashes. */
export function specRouteRules (routeRules: RouteRules, path: string, options: SpecOptions = {}) {
  return resolveSpec(routeRules, Object.keys(routeRules).map(key => [key, parseKey(key, options)]), path, options)
}

const PAYLOAD_TEXT = '_payload.json'

const PAYLOAD_SEGMENT: Segment = { kind: 'static', text: PAYLOAD_TEXT }

const isCatchAll = (segments: Segment[]) => segments.at(-1)?.kind === 'wildcard' || segments.at(-1)?.kind === 'star'

const isPayloadKey = (segments: Segment[]) => segments.at(-1)?.kind === 'static' && (segments.at(-1) as { text: string }).text === PAYLOAD_TEXT

/** Whether `path` requests the payload of a page whose rules extract one. */
export function isSpecPayloadRequest (routeRules: RouteRules, path: string, options: SpecOptions = {}): boolean {
  const pagePath = '/' + pathSegments(path).slice(0, -1).join('/')
  if (!path.endsWith(`/${PAYLOAD_TEXT}`) || pagePath.endsWith(`/${PAYLOAD_TEXT}`)) { return false }
  const page = specRouteRules(routeRules, pagePath, options)
  return (options.ssrByDefault ? page.ssr !== false : !!page.ssr) && !!page.isr
}

/** Spellings of the `_payload.json` path `path` with an empty, `.` or `..` segment before the payload segment. */
export const payloadPathVariants = (path: string) => ['/', '/.', '/%2e', '/x/..'].map(segment => path.slice(0, -PAYLOAD_TEXT.length - 1) + segment + `/${PAYLOAD_TEXT}`)

/**
 * Rules for a request as {@link specRouteRules}, except that the `_payload.json` URL of a page
 * whose rules extract a payload, and whose path is not itself a `_payload.json` URL, matches each
 * rule for a page path against that page path, and each catch-all and rule for a payload URL
 * against the URL. Of keys with the same segments, a key for a payload URL takes precedence.
 */
export function specRequestRouteRules (routeRules: RouteRules, path: string, options: SpecOptions = {}) {
  if (!isSpecPayloadRequest(routeRules, path, options)) { return specRouteRules(routeRules, path, options) }
  const keys = Object.keys(routeRules).map(key => [key, parseKey(key, options)] as [string, Segment[]])
  const lift = ([key, segments]: [string, Segment[]]): [string, Segment[]] => [key, isCatchAll(segments) ? segments : [...segments, PAYLOAD_SEGMENT]]
  return resolveSpec(routeRules, [...keys.filter(([, s]) => !isPayloadKey(s)).map(lift), ...keys.filter(([, s]) => isPayloadKey(s))], path, options)
}

const CLIENT_KEYS = ['ssr', 'appLayout']

export const pickClientKeys = (rules: Record<string, any>) => Object.fromEntries(Object.entries(rules).filter(([key]) => CLIENT_KEYS.includes(key)))

const STATIC_SEGMENTS = ['a', 'b', 'A', '_payload.json']

const keySegment = fc.oneof(fc.constantFrom(...STATIC_SEGMENTS), fc.constant(':p'), fc.constant(':q'), fc.constant('*'))
const key = fc.tuple(fc.array(keySegment, { maxLength: 3 }), fc.boolean())
  .map(([segments, wildcard]) => '/' + [...segments, ...wildcard ? ['**'] : []].join('/'))
const rule = (key: string) => fc.record({ ssr: fc.boolean(), isr: fc.boolean(), appLayout: fc.constant(key) }, { requiredKeys: [] })

/** Rule sets of up to six keys with optional `ssr`, `isr` and `appLayout` rules. */
export const routeRulesArbitrary = fc.uniqueArray(key, { minLength: 1, maxLength: 6 })
  .chain(keys => fc.tuple(...keys.map(key => rule(key).map(data => [key, data] as const))))
  .map(entries => Object.fromEntries(entries) as RouteRules)

/** Rule sets and paths to check before the generated ones. */
export const routeRulesExamples: Array<[RouteRules, string[]]> = [
  [{ '/b/**': { appLayout: '/b/**' }, '/:p/a': { appLayout: '/:p/a' }, '/:p/:q': {} }, ['/b/a']],
  [{ '/:p/:q/**': {}, '/:p/:q/a': { appLayout: '/:p/:q/a' }, '/a/**': { appLayout: '/a/**' } }, ['/a/a/a']],
  [{ '/A/:p': { appLayout: '/A/:p' }, '/a/:p': {} }, ['/a/a']],
  [{ '/': { ssr: true, isr: true }, '/:q': {} }, ['/_payload.json']],
  [{ '/**': { ssr: true }, '/:p': { isr: true }, '/:p/:q': { appLayout: '/:p/:q' } }, ['/a/_payload.json']],
  [{ '/:p': { ssr: true, isr: true }, '/:p/:q/:r': { appLayout: '/:p/:q/:r' } }, ['/a/_payload.json/_payload.json', '/a/b/_payload.json']],
]

/** Lowercase paths of up to four segments, with or without a trailing slash. */
export const pathArbitrary = fc.tuple(fc.array(fc.constantFrom('a', 'b', 'c', '_payload.json'), { maxLength: 4 }), fc.boolean())
  .map(([segments, slash]) => '/' + segments.join('/') + (slash && segments.length ? '/' : ''))
