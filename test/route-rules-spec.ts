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
  /** Whether a param of a key matches an empty path segment, as rou3 before 1.0 reads it. */
  emptyParam?: boolean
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

function keyMatches (key: Segment[], path: string[], { emptyParam = false }: SpecOptions): boolean {
  for (const [i, segment] of key.entries()) {
    if (segment.kind === 'wildcard' || segment.kind === 'star') { return true }
    if (i >= path.length) { return false }
    if (segment.kind === 'static' && segment.text !== path[i]) { return false }
    if (segment.kind === 'param' && !emptyParam && !path[i]) { return false }
  }
  return key.length === path.length
}

const RANK = { wildcard: 0, star: 1, param: 2, static: 3 }

const rank = (segment: Segment | undefined) => segment ? RANK[segment.kind] : 4

const text = (segment: Segment | undefined) => segment?.kind === 'static' ? segment.text : ''

/**
 * Order keys by the kind of their first segment of a different kind, then by the text of their
 * first different static segment. Keys a single path matches never differ in a static segment. Of
 * keys that compare equal, which differ only in param names, `*` against a param or letter case, a
 * later one takes precedence over an earlier one, for each rule they both set.
 */
function compareKeys (a: Segment[], b: Segment[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const order = rank(a[i]) - rank(b[i])
    if (order) { return order }
  }
  for (let i = 0; i < a.length; i++) {
    if (text(a[i]) !== text(b[i])) { return text(a[i]) < text(b[i]) ? -1 : 1 }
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

function resolveSpec (routeRules: RouteRules, keys: Array<[string, Segment[]]>, paths: string[], options: SpecOptions): Record<string, any> {
  const readings = paths.map(pathSegments)
  const ranks = containmentRanks(keys.map(([, key]) => key))
  const matches = keys
    .map((entry, i) => [...entry, ranks[i]!] as const)
    .filter(([, key]) => readings.some(segments => keyMatches(key, segments, options)))
    .sort(([, a, rankA], [, b, rankB]) => rankA - rankB || compareKeys(a, b))
  return defu({}, ...matches.reverse().map(([key]) => routeRules[key]!))
}

/** Rules for a lowercase path without dot segments, encoded characters or repeated slashes. */
export function specRouteRules (routeRules: RouteRules, path: string, options: SpecOptions = {}) {
  return resolveSpec(routeRules, Object.keys(routeRules).map(key => [key, parseKey(key, options)]), [path], options)
}

/**
 * The readings of a path whose segments may be separated by `%2f` or a run of slashes: the path,
 * the path with each `%2f` as a separator, and both with each run of slashes collapsed to one.
 */
export function specPathReadings (path: string): string[] {
  const split = path.replaceAll('%2f', '/')
  const collapse = (reading: string) => reading.replace(/\/{2,}/g, '/')
  return [...new Set([path, collapse(path), split, collapse(split)])]
}

/**
 * Rules for a lowercase path without dot segments or other encoded characters, whose segments may
 * be separated by `%2f` or a run of slashes: the rules of every key matching any of its
 * {@link specPathReadings}, ordered as {@link specRouteRules} orders the keys a path matches, with
 * every named `appMiddleware` that the rules of any one reading enable kept enabled.
 */
export function specReadingsRouteRules (routeRules: RouteRules, path: string, options: SpecOptions = {}) {
  const rules = resolveSpec(routeRules, Object.keys(routeRules).map(key => [key, parseKey(key, options)]), specPathReadings(path), options)
  const enabled = droppedMiddleware(routeRules, path, rules, options)
  return enabled.length ? { ...rules, appMiddleware: { ...rules.appMiddleware, ...Object.fromEntries(enabled.map(name => [name, true])) } } : rules
}

/** The named `appMiddleware` that the rules of one of the {@link specPathReadings} of a path enable and `rules` do not. */
export function droppedMiddleware (routeRules: RouteRules, path: string, rules: Record<string, any>, options: SpecOptions = {}): string[] {
  const enabled = specPathReadings(path).flatMap(reading => Object.entries(specRouteRules(routeRules, reading, options).appMiddleware || {}).filter(([, value]) => value).map(([name]) => name))
  return [...new Set(enabled)].filter(name => !rules.appMiddleware?.[name])
}

/** The keys each of the {@link specPathReadings} of a path matches. */
export function specReadingKeys (routeRules: RouteRules, path: string, options: SpecOptions = {}): string[][] {
  return specPathReadings(path).map(reading => Object.keys(routeRules).filter(key => keyMatches(parseKey(key, options), pathSegments(reading), options)))
}

const PAYLOAD_TEXT = '_payload.json'

const isPayloadKey = (segments: Segment[]) => segments.at(-1)?.kind === 'static' && (segments.at(-1) as { text: string }).text === PAYLOAD_TEXT

/** Whether `path` requests the payload of a page whose rules extract one. */
export function isSpecPayloadRequest (routeRules: RouteRules, path: string, options: SpecOptions = {}): boolean {
  const pagePath = '/' + pathSegments(path).slice(0, -1).join('/')
  if (!path.endsWith(`/${PAYLOAD_TEXT}`) || pagePath.endsWith(`/${PAYLOAD_TEXT}`)) { return false }
  const page = specRouteRules(routeRules, pagePath, options)
  return !!page.ssr && !!page.isr
}

/** Spellings of the `_payload.json` path `path` with an empty, `.` or `..` segment before the payload segment. */
export const payloadPathVariants = (path: string) => ['/', '/.', '/%2e', '/x/..'].map(segment => path.slice(0, -PAYLOAD_TEXT.length - 1) + segment + `/${PAYLOAD_TEXT}`)

/**
 * Rules for a request as {@link specRouteRules}, except that the `_payload.json` URL of a page
 * whose rules extract a payload, and whose path is not itself a `_payload.json` URL, matches the
 * rules of that page, with each rule for a payload URL matched as a rule for its page. Of keys with
 * the same segments, a key for a payload URL takes precedence.
 */
export function specRequestRouteRules (routeRules: RouteRules, path: string, options: SpecOptions = {}) {
  if (!isSpecPayloadRequest(routeRules, path, options)) { return specRouteRules(routeRules, path, options) }
  const keys = Object.keys(routeRules).map(key => [key, parseKey(key, options)] as [string, Segment[]])
  const pagePath = '/' + pathSegments(path).slice(0, -1).join('/')
  return resolveSpec(routeRules, [...keys.filter(([, s]) => !isPayloadKey(s)), ...keys.filter(([, s]) => isPayloadKey(s)).map(([key, s]) => [key, s.slice(0, -1)] as [string, Segment[]])], [pagePath], options)
}

const CLIENT_KEYS = ['ssr', 'appLayout', 'appMiddleware']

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

const middlewareRule = (key: string) => fc.record({
  appLayout: fc.constant(key),
  appMiddleware: fc.record({ auth: fc.boolean(), log: fc.boolean() }, { requiredKeys: [] }),
}, { requiredKeys: [] })

/** Rule sets of up to six keys with optional `appLayout` and `appMiddleware` rules. */
export const middlewareRouteRulesArbitrary = fc.uniqueArray(key, { minLength: 1, maxLength: 6 })
  .chain(keys => fc.tuple(...keys.map(key => middlewareRule(key).map(data => [key, data] as const))))
  .map(entries => Object.fromEntries(entries) as RouteRules)

/** Rule sets with `appMiddleware` and paths to check before the generated ones. */
export const middlewareRouteRulesExamples: Array<[RouteRules, string[]]> = [
  [{ '/a/:p': { appMiddleware: { auth: false } }, '/:p/b/**': { appMiddleware: { auth: true } } }, ['/a/b%2fc', '/a/b//c']],
  [{ '/a/**': { appMiddleware: { auth: true } }, '/a/b': { appMiddleware: { auth: false } } }, ['/a%2fb', '//a/b', '/a//b']],
]

/** Rule sets and paths to check before the generated ones. */
export const routeRulesExamples: Array<[RouteRules, string[]]> = [
  [{ '/b/**': { appLayout: '/b/**' }, '/:p/a': { appLayout: '/:p/a' }, '/:p/:q': {} }, ['/b/a']],
  [{ '/:p/:q/**': {}, '/:p/:q/a': { appLayout: '/:p/:q/a' }, '/a/**': { appLayout: '/a/**' } }, ['/a/a/a']],
  [{ '/A/:p': { appLayout: '/A/:p' }, '/a/:p': {} }, ['/a/a']],
  [{ '/': { ssr: true, isr: true }, '/:q': {} }, ['/_payload.json']],
  [{ '/**': { ssr: true }, '/:p': { isr: true }, '/:p/:q': { appLayout: '/:p/:q' } }, ['/a/_payload.json']],
  [{ '/:p': { ssr: true, isr: true }, '/:p/:q/:r': { appLayout: '/:p/:q/:r' } }, ['/a/_payload.json/_payload.json', '/a/b/_payload.json']],
  [{ '/:p/:q': { ssr: false, isr: true }, '/:q/:p': { ssr: true }, '/:p/:r': { ssr: false, isr: true } }, ['/a/a']],
]

/** Rule sets and paths with separated segments to check before the generated ones. */
export const separatedRouteRulesExamples: Array<[RouteRules, string[]]> = [
  [{ '/a/**': { appLayout: '/a/**' }, '/:p/b': { appLayout: '/:p/b' } }, ['/a//b', '/a%2fb']],
  [{ '/:p/a/**': { ssr: false, appLayout: 'a' }, '/:q/A/**': { ssr: true, appLayout: 'A' }, '/:r/a/**': { ssr: false, appLayout: 'a' } }, ['/a//a', '/a%2fa/a']],
  [{ '/:p/a/**': { appLayout: 'a' }, '/:q/A/**': { ssr: true, appLayout: 'A' }, '/:r/a/**': { ssr: false } }, ['/a//a', '/a%2fa/a']],
  [{ '/a/:q/**': { appLayout: '/a/:q/**' }, '/:r/A': { appLayout: '/:r/A' }, '/A/**': {}, '/:s/:q': {}, '/:r/:s': {}, '/:s': {} }, ['/a%2fa']],
]

const HEADERS = fc.record({
  'cache-control': fc.constantFrom('public, max-age=60', 'private, no-store'),
  'access-control-allow-origin': fc.constantFrom('*', 'https://a.example'),
  'x-frame-options': fc.constant('DENY'),
}, { requiredKeys: [] })
const headerRule = fc.record({ ssr: fc.boolean(), isr: fc.boolean(), headers: HEADERS }, { requiredKeys: [] })

/** Rule sets of up to six keys with optional `ssr`, `isr`, caching, cors and framing headers. */
export const headerRouteRulesArbitrary = fc.uniqueArray(key, { minLength: 1, maxLength: 6 })
  .chain(keys => fc.tuple(...keys.map(key => headerRule.map(data => [key, data] as const))))
  .map(entries => Object.fromEntries(entries) as RouteRules)

const segmentSpelling = fc.record({
  before: fc.constantFrom('', '', '', '/', '/.', '/%2e', '/%2E', '/a/..', '/zz/%2e%2e', '/_payload.json/..', '/zz/.%2E', '/./.'),
  separator: fc.constantFrom('/', '/', '/', '/', '//', '%2F', '%2f', '/zz/..%2F', '/zz/%2e%2E%2f'),
  upper: fc.boolean(),
  encode: fc.option(fc.nat(), { freq: 2 }),
  lowerHex: fc.boolean(),
})

function spellSegment (segment: string, { upper, encode, lowerHex }: { upper: boolean, encode: number | null, lowerHex: boolean }) {
  const tokens = (upper ? segment.toUpperCase() : segment).match(/%[\da-f]{2}|[\s\S]/gi) || []
  const unreserved = [...tokens.keys()].filter(i => UNRESERVED_RE.test(tokens[i]!))
  if (encode === null || !unreserved.length) { return tokens.join('') }
  const i = unreserved[encode % unreserved.length]!
  const hex = tokens[i]!.charCodeAt(0).toString(16).padStart(2, '0')
  tokens[i] = '%' + (lowerHex ? hex : hex.toUpperCase())
  return tokens.join('')
}

const UNRESERVED_RE = /^[\w.~-]$/

const QUERIES = ['?x=1', '?x=/a/../b%2F']

/**
 * Spellings of a lowercase path that a case-insensitive app may render as the same page: segments
 * in upper case or with a percent-encoded character, empty, `.` or `..` segments (plain or
 * percent-encoded), and separators spelled as `//`, `%2F` or a `..%2F` segment. The
 * `_payload.json` segments are kept as written, and a payload URL has no extra segments and only
 * plain separators.
 */
export const pathSpellingArbitrary = (path: string) => {
  const segments = pathSegments(path)
  const payload = path.endsWith(`/${PAYLOAD_TEXT}`)
  const ends = payload ? ['', ...QUERIES] : path.endsWith('/') && segments.length ? ['/', '/?x=1'] : ['', '/', '/.', '/%2E', ...QUERIES]
  const spelling = (i: number) => segmentSpelling.map(spelling => ({
    ...spelling,
    ...segments[i] === PAYLOAD_TEXT && { upper: false, encode: null },
    ...payload && { before: '' },
    ...(payload || (i === 0 && !spelling.separator.startsWith('/'))) && { separator: '/' },
  }))
  return fc.tuple(fc.tuple(...segments.map((_, i) => spelling(i))), fc.constantFrom(...ends))
    .map(([spellings, end]) => (segments.map((segment, i) => spellings[i]!.before + spellings[i]!.separator + spellSegment(segment, spellings[i]!)).join('') || '') + (segments.length ? end : end.startsWith('?') ? '/' + end : '/'))
}

/**
 * Spellings of a lowercase path that every engine resolves the rules of the path for when
 * matching case-insensitively: segments in upper case or, with `encode` set, with a percent-encoded
 * character, a trailing slash, and with `query` set, a query. The `_payload.json` segments are
 * kept as written.
 */
export const equivalentPathSpellingArbitrary = (path: string, { query = false, encode = true } = {}) => {
  const segments = pathSegments(path)
  const queries = query ? QUERIES : []
  const slash = path.endsWith('/') && segments.length ? '/' : ''
  const ends = segments.at(-1) === PAYLOAD_TEXT || !segments.length ? [slash, ...queries.map(query => slash + query)] : ['', '/', ...queries, ...queries.map(query => '/' + query)]
  const spelling = (i: number) => segmentSpelling.map(spelling => segments[i] === PAYLOAD_TEXT ? { ...spelling, upper: false, encode: null } : encode ? spelling : { ...spelling, encode: null })
  return fc.tuple(fc.tuple(...segments.map((_, i) => spelling(i))), fc.constantFrom(...ends))
    .map(([spellings, end]) => (segments.map((segment, i) => '/' + spellSegment(segment, spellings[i]!)).join('') || '/') + end)
}

const CACHE_RULE_NAMES = ['cache', 'swr', 'isr']
const UNCACHED = 'private, no-store'

/**
 * The ways the rules for a spelling of a path are weaker than the rules for the path: unless the
 * two are equal, the spelling must not be cached, must keep `ssr: false` and every header of the
 * path other than `cache-control` and `access-control-*`, and may only carry the `cache-control`
 * and `access-control-*` headers of the path, or `private, no-store`.
 */
export function weakenedRules (path: Record<string, any>, spelling: Record<string, any>): string[] {
  if (JSON.stringify(path) === JSON.stringify(spelling)) { return [] }
  const weakened: string[] = []
  if (path.ssr === false && spelling.ssr !== false) { weakened.push('ssr') }
  weakened.push(...CACHE_RULE_NAMES.filter(name => spelling[name]))
  const headers = (path.headers || {}) as Record<string, string>
  const spelled = (spelling.headers || {}) as Record<string, string>
  for (const [name, value] of Object.entries(headers)) {
    if (name !== 'cache-control' && !name.startsWith('access-control-') && spelled[name] !== value) { weakened.push(name) }
  }
  for (const [name, value] of Object.entries(spelled)) {
    if (name === 'cache-control' ? value !== UNCACHED && value !== headers[name] : name.startsWith('access-control-') && value !== headers[name]) { weakened.push(name) }
  }
  return weakened
}

/**
 * Lowercase paths of two to four segments without `_payload.json`, with each segment after the
 * first separated by `/`, `//` or `%2f`, and at least one separated otherwise than by `/`.
 */
export const separatedPathArbitrary = fc.array(fc.tuple(fc.constantFrom('a', 'b', 'c'), fc.constantFrom('/', '//', '%2f')), { minLength: 2, maxLength: 4 })
  .filter(segments => segments.slice(1).some(([, separator]) => separator !== '/'))
  .map(segments => segments.map(([segment, separator], i) => (i ? separator : '/') + segment).join(''))

/**
 * Lowercase paths of up to four segments, some with reserved or percent-encoded characters, with or
 * without a trailing slash.
 */
export const pathArbitrary = fc.tuple(fc.array(fc.constantFrom('a', 'b', 'c', '_payload.json', 'a-b.c', 'a%3bb', 'a;b', 'a@b', '%2561'), { maxLength: 4 }), fc.boolean())
  .map(([segments, slash]) => '/' + segments.join('/') + (slash && segments.length ? '/' : ''))
