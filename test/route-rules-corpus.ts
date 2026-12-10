type RouteRules = Record<string, Record<string, any>>

/** A server handler route, as a server builder registers it. */
export interface CorpusHandler {
  route: string
  method?: string
}

/** A rule set to resolve route rules for, with the server handlers and the paths to look up. */
export interface CorpusCase {
  fold: boolean
  routeRules: RouteRules
  handlers: CorpusHandler[]
  paths: string[]
}

export interface CorpusOptions {
  /** Whether keys may carry a method, as `GET /a`. */
  methods?: boolean
  /** Whether keys may hold a `*` before their end, which nitropack reads as one segment. */
  innerStar?: boolean
}

/** The methods each path is looked up with. */
export const CORPUS_METHODS = ['GET', 'HEAD', 'POST']

const SEED = 0x6E757874

function createRandom (seed: number) {
  let state = seed >>> 0
  const next = () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const int = (max: number) => Math.floor(next() * max)
  return {
    chance: (p: number) => next() < p,
    int,
    pick: <T>(items: readonly T[]): T => items[int(items.length)]!,
  }
}

type Random = ReturnType<typeof createRandom>

const STATIC_SEGMENTS = ['a', 'b', 'A', 'c.d', '_payload.json']
const ESCAPED_SEGMENTS = ['x\\*', '\\:x']

function generateKey (random: Random, { methods = false, innerStar = false }: CorpusOptions): string {
  const segments: string[] = []
  const length = random.int(4)
  for (let i = 0; i < length; i++) {
    const last = i === length - 1
    const roll = random.int(20)
    if (roll < 9) {
      segments.push(random.pick(STATIC_SEGMENTS))
    } else if (roll < 15) {
      segments.push(random.chance(0.1) ? `:p${i}(\\d+)` : `:p${i}`)
    } else if (roll < 17 && (last || innerStar)) {
      segments.push('*')
    } else if (roll < 18) {
      segments.push(random.pick(ESCAPED_SEGMENTS))
    } else {
      segments.push(random.pick(STATIC_SEGMENTS))
    }
  }
  if (random.chance(0.3) && !segments.includes('*')) { segments.push('**') }
  let key = '/' + segments.join('/')
  if (random.chance(0.05) && segments.length && segments.at(-1) !== '**') { key += '/' }
  if (methods && random.chance(0.15)) { key = `${random.pick(['GET', 'HEAD', 'POST'])} ${key}` }
  return key
}

function generateRules (random: Random, key: string): Record<string, any> {
  const rules: Record<string, any> = {}
  if (random.chance(0.45)) { rules.ssr = random.chance(0.75) }
  if (random.chance(0.3)) { rules.isr = random.chance(0.5) ? 60 : true }
  if (random.chance(0.15)) { rules.swr = 600 }
  if (random.chance(0.05)) { rules.cache = { maxAge: 30 } }
  if (random.chance(0.45)) {
    const headers: Record<string, string> = {}
    if (random.chance(0.5)) { headers['cache-control'] = random.pick(['public, max-age=60', 'private, no-store', 's-maxage=10']) }
    if (random.chance(0.4)) { headers['access-control-allow-origin'] = random.pick(['*', 'https://a.example', 'https://b.example']) }
    if (random.chance(0.6)) { headers['x-rule'] = key }
    rules.headers = headers
  }
  if (random.chance(0.06)) { rules.redirect = key.endsWith('/**') ? { to: '/r/**', status: 307 } : '/r' }
  if (random.chance(0.3)) { rules.appLayout = key }
  return rules
}

const HANDLER_LAYOUTS: CorpusHandler[][] = [
  [],
  [{ route: '/api/**' }],
  [{ route: '/:id/_payload.json', method: 'get' }],
  [{ route: '/**', method: 'post' }, { route: '/:a/:b/_payload.json', method: 'head' }],
  [{ route: '/:id/_payload.json' }],
  [{ route: '/a/**', method: 'post' }],
  [{ route: '/a/_payload.json', method: 'get' }, { route: '/b/**' }],
  [{ route: '/:id', method: 'get' }, { route: '/a/:id/_payload.json', method: 'head' }],
]

const PATH_SEGMENTS = ['a', 'b', 'A', 'c.d', 'x', '_payload.json', 'a;b', 'a%3Bb']
const DOT_SEGMENTS = ['/.', '/%2e', '/%2E', '/x/..', '/x/%2e%2E', '/']
const SEPARATORS = ['//', '%2F', '%2f', '/x/..%2F']

function generatePath (random: Random): string {
  const segments = Array.from({ length: random.int(4) }, () => random.pick(PATH_SEGMENTS))
  if (random.chance(0.4)) { segments.push('_payload.json') }
  const base = '/' + segments.join('/')
  return random.chance(0.15) && segments.length ? base + '/' : base
}

/** Respell a path the ways a request may: case, percent-encoding, dot and empty segments, encoded separators and a query. */
function respellPath (random: Random, path: string): string {
  const segments = path.split('/').slice(1)
  let spelled = ''
  for (const [i, segment] of segments.entries()) {
    let text = segment
    if (text !== '_payload.json' && random.chance(0.25)) { text = text.toUpperCase() }
    const letters = [...text.matchAll(/[a-z.]/gi)].map(match => match.index!)
    if (text !== '_payload.json' && letters.length && random.chance(0.25)) {
      const at = random.pick(letters)
      const hex = text.charCodeAt(at).toString(16)
      text = text.slice(0, at) + '%' + (random.chance(0.5) ? hex : hex.toUpperCase()) + text.slice(at + 1)
    }
    const separator = i > 0 && random.chance(0.15) ? random.pick(SEPARATORS) : '/'
    const before = random.chance(0.15) ? random.pick(DOT_SEGMENTS) : ''
    spelled += before + separator + text
  }
  if (random.chance(0.1)) { spelled += random.pick(['/', '/.', '/%2e']) }
  if (random.chance(0.15)) { spelled += random.pick(['?x=1', '?x=/a/../b%2F']) }
  return spelled || '/'
}

const SECTION_RULES: RouteRules = {
  '/**': { ssr: true },
  '/h/**': { headers: { 'cache-control': 'private, no-store', 'x-rule': 'catch-all' } },
  '/h/:section/:id': { headers: { 'cache-control': 'public, max-age=600', 'x-rule': 'detail' } },
  '/s/**': { headers: { 'cache-control': 'private, no-store', 'x-rule': 'catch-all' } },
  '/s/:section/:id': { swr: 600 },
  '/t/:id/:tab': { ssr: false },
  '/api/**': { isr: 60, headers: { 'access-control-allow-origin': 'https://a.example', 'x-rule': 'api-parent' } },
  '/api/:id': { headers: { 'access-control-allow-origin': 'https://b.example', 'x-rule': 'api-child' } },
}

const SECTION_PATHS = [
  '/h/a/b', '/h/a//b', '/h/a%2Fb', '/h//a/b', '/h/a/./b', '/h/a/x/../b', '/h/a/b/', '/H/A/B', '/h/%61/b',
  '/s/a/b', '/s/a//b', '/s/a%2Fb', '/s/a/b/_payload.json', '/s/a//b/_payload.json', '/s/a%2Fb/_payload.json', '/s/a/x/../b/_payload.json', '/s/a/b/%2e/_payload.json', '/S/A/B/_payload.json',
  '/t/a/b', '/t/a//b', '/t/a%2Fb', '/t/a/b/_payload.json',
  '/api/a', '/api/a/', '/api//a', '/api/a/b', '/api/a/_payload.json', '/api/a%2Fb',
]

/** Rule sets with paths whose readings match different keys. */
const CORPUS_EXAMPLES: Array<Omit<CorpusCase, 'fold'>> = [
  { routeRules: SECTION_RULES, handlers: [{ route: '/api/:id' }], paths: SECTION_PATHS },
  { routeRules: SECTION_RULES, handlers: [{ route: '/s/:section/:id/_payload.json', method: 'get' }, { route: '/api/**', method: 'post' }], paths: SECTION_PATHS },
  {
    routeRules: {
      '/a/**': { headers: { 'access-control-allow-origin': 'https://a.example', 'x-frame-options': 'DENY' } },
      '/:p/:q/a/**': { headers: { 'access-control-allow-origin': '*', 'x-frame-options': 'SAMEORIGIN' } },
    },
    handlers: [],
    paths: ['/a/../a/c/b/a', '/a/c/b/a', '/a/c/b//a', '/a/c%2Fb/a', '/a/x/../c/b/a', '/x/y/a/b', '/x/y/./a/b'],
  },
  {
    routeRules: {
      '/**': { ssr: true, isr: 60 },
      '/:p': { headers: { 'x-rule': 'page' } },
      '/a/_payload.json': { headers: { 'x-rule': 'payload' } },
    },
    handlers: [{ route: '/a/**', method: 'get' }, { route: '/:id/_payload.json', method: 'post' }],
    paths: ['/a/_payload.json', '/b/_payload.json', '/a//_payload.json', '/a/./_payload.json', '/x/../a/_payload.json', '/b/%2e/_payload.json', '/A/_payload.json'],
  },
]

/** A seeded corpus of rule sets, server handler layouts and request paths, the same on every run. */
export function generateRouteRulesCorpus (options: CorpusOptions = {}, size = { cases: 48, paths: 14 }): CorpusCase[] {
  const random = createRandom(SEED)
  return Array.from({ length: size.cases }, (_, i) => {
    const routeRules: RouteRules = random.chance(0.7) ? { '/**': { ssr: true } } : {}
    for (let k = 1 + random.int(6); k > 0; k--) {
      const key = generateKey(random, options)
      routeRules[key] = generateRules(random, key)
    }
    const keyPaths = Object.keys(routeRules).map(key => key.replace(/^[A-Z]+ /, '').replace(/\/\*\*$/, '/x/y').replace(/:p\d+(?:\([^)]*\))?|\*/g, '1').replace(/\\/g, ''))
    const paths = new Set<string>(['/', ...keyPaths, ...keyPaths.map(path => path.replace(/\/$/, '') + '/_payload.json')])
    while (paths.size < size.paths) {
      const path = random.chance(0.4) ? random.pick([...paths]) : generatePath(random)
      paths.add(random.chance(0.7) ? respellPath(random, path) : path)
    }
    return { fold: i % 8 !== 7, routeRules, handlers: random.pick(HANDLER_LAYOUTS), paths: [...paths] }
  }).concat(CORPUS_EXAMPLES.flatMap(example => [{ ...example, fold: true }, { ...example, fold: false }]))
}

/**
 * Serialise the results of a corpus with one line per path, so that a change to one result shows
 * as a change to one line.
 */
export function serializeCorpusResults (cases: CorpusCase[], resolve: (corpusCase: CorpusCase, path: string) => Record<string, unknown> | Promise<Record<string, unknown>>, setup?: (corpusCase: CorpusCase) => unknown): Promise<string> {
  return (async () => {
    const lines: string[] = ['[']
    for (const [i, corpusCase] of cases.entries()) {
      const { paths, ...rest } = corpusCase
      lines.push(`  { "case": ${i}, "input": ${JSON.stringify(rest)}, "results": {`)
      let error: unknown
      try {
        await setup?.(corpusCase)
      } catch (e) {
        error = e
      }
      const entries: string[] = []
      for (const path of paths) {
        let result: Record<string, unknown>
        try {
          result = error ? { error: String((error as Error).message ?? error).split('\n')[0] } : await resolve(corpusCase, path)
        } catch (e) {
          result = { error: String((e as Error).message ?? e).split('\n')[0] }
        }
        entries.push(`    ${JSON.stringify(path)}: ${JSON.stringify(result)}`)
      }
      lines.push(entries.join(',\n'))
      lines.push(`  } }${i === cases.length - 1 ? '' : ','}`)
    }
    lines.push(']', '')
    return lines.join('\n')
  })()
}

/** The result of `resolve`, or the first line of the error it throws. */
export function attempt (resolve: () => unknown): unknown {
  try {
    return resolve()
  } catch (error) {
    return { error: String((error as Error).message ?? error).split('\n')[0] }
  }
}

/** `results` without the entries named with one of `prefixes` that equal the result of `name`. */
export function withoutRepeats (results: Record<string, unknown>, name: string, prefixes: string[]): Record<string, unknown> {
  const recorded = JSON.stringify(results[name])
  return Object.fromEntries(Object.entries(results).filter(([key, value]) => key === name || !prefixes.some(prefix => key.startsWith(prefix)) || JSON.stringify(value) !== recorded))
}
