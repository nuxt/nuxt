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

function generateKey (random: Random): string {
  const segments: string[] = []
  const length = random.int(4)
  for (let i = 0; i < length; i++) {
    const last = i === length - 1
    const roll = random.int(20)
    if (roll < 9) {
      segments.push(random.pick(STATIC_SEGMENTS))
    } else if (roll < 15) {
      segments.push(random.chance(0.1) ? `:p${i}(\\d+)` : `:p${i}`)
    } else if (roll < 17 && last) {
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
  return key
}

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

/** Paths whose readings match different keys of the rule sets they were written for. */
const EXAMPLE_PATHS = [
  '/h/a/b', '/h/a//b', '/h/a%2Fb', '/h//a/b', '/h/a/./b', '/h/a/x/../b', '/h/a/b/', '/H/A/B', '/h/%61/b',
  '/s/a/b', '/s/a//b', '/s/a%2Fb', '/s/a/b/_payload.json', '/s/a//b/_payload.json', '/s/a%2Fb/_payload.json', '/s/a/x/../b/_payload.json', '/s/a/b/%2e/_payload.json', '/S/A/B/_payload.json',
  '/t/a/b', '/t/a//b', '/t/a%2Fb', '/t/a/b/_payload.json',
  '/api/a', '/api/a/', '/api//a', '/api/a/b', '/api/a/_payload.json', '/api/a%2Fb',
  '/a/../a/c/b/a', '/a/c/b/a', '/a/c/b//a', '/a/c%2Fb/a', '/a/x/../c/b/a', '/x/y/a/b', '/x/y/./a/b',
  '/a/_payload.json', '/b/_payload.json', '/a//_payload.json', '/a/./_payload.json', '/x/../a/_payload.json', '/b/%2e/_payload.json', '/A/_payload.json',
]

/**
 * A seeded corpus of request paths, the same on every run: for each of a set of generated rule
 * keys, paths the keys match and other paths, spelled the ways a request may spell them.
 */
export function generateRouteRulesCorpusPaths (): string[] {
  const random = createRandom(SEED)
  return Array.from({ length: 48 }, () => {
    const keys = new Set(random.chance(0.7) ? ['/**'] : [])
    for (let k = 1 + random.int(6); k > 0; k--) {
      keys.add(generateKey(random))
    }
    const keyPaths = [...keys].map(key => key.replace(/\/\*\*$/, '/x/y').replace(/:p\d+(?:\([^)]*\))?|\*/g, '1').replace(/\\/g, ''))
    const paths = new Set<string>(['/', ...keyPaths, ...keyPaths.map(path => path.replace(/\/$/, '') + '/_payload.json')])
    while (paths.size < 14) {
      const path = random.chance(0.4) ? random.pick([...paths]) : generatePath(random)
      paths.add(random.chance(0.7) ? respellPath(random, path) : path)
    }
    return [...paths]
  }).flat().concat(EXAMPLE_PATHS)
}
