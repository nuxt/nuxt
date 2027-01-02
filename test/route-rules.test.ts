import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import type { NuxtConfig } from 'nuxt/schema'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { url } from '@nuxt/test-utils/e2e'

import { builder, isNitropack, projectSuffix, runsOncePerBuilderInMatrix } from './matrix'
import { copyFixture } from './fixture-copy'
import { buildInProcess, parseData, parsePayloadFile, setupFixture } from './utils'
import { specPathReadings, specRequestRouteRules, specRouteRules } from './route-rules-spec'
import { routeRules } from './fixtures/route-rules/route-rules'

const runs = builder === 'vite' && runsOncePerBuilderInMatrix
const runsViteServer = runs && !isNitropack

await setupFixture('route-rules', runs)

/** The headers a `cors: true` rule sends, as far as the specification compares them. */
const CORS_HEADERS = { 'access-control-allow-origin': '*' }

const SPEC_RULES = {
  '/**': { ssr: true },
  ...Object.fromEntries(Object.entries(routeRules as Record<string, Record<string, any>>).map(([key, rules]) => [key, {
    ...rules,
    ...rules.swr && { isr: rules.swr },
    ...rules.cors && { headers: { ...CORS_HEADERS, ...rules.headers } },
  }])),
}

const SPELLINGS = [
  (a: string, b: string) => `/${a}/${b}`,
  (a: string, b: string) => `/${a}//${b}`,
  (a: string, b: string) => `//${a}/${b}`,
  (a: string, b: string) => `/${a}%2F${b}`,
  (a: string, b: string) => `/${a}%2f${b}`,
  (a: string, b: string) => `/${a}%2f${b}/c`,
  (a: string, b: string) => `/${a}%252F${b}`,
  (a: string, b: string) => `/${a}%5C${b}`,
  (a: string, b: string) => `/${a}\\${b}`,
  (a: string, b: string) => `/${a}/./${b}`,
  (a: string, b: string) => `/${a}/%2e/${b}`,
  (a: string, b: string) => `/${a}/%2E/${b}`,
  (a: string, b: string) => `/${a}/x/../${b}`,
  (a: string, b: string) => `/${a}/x/%2e%2E/${b}`,
  (a: string, b: string) => `/${a}/x/%2E%2e/${b}`,
  (a: string, b: string) => `/${a}/x/%252e%252e/${b}`,
  (a: string, b: string) => `/${a}/x/..%2F${b}`,
  (a: string, b: string) => `/${a}/x/..%2f${b}`,
  (a: string, b: string) => `/${a}/${b}/`,
  (a: string, b: string) => `/${a.toUpperCase()}/${b.toUpperCase()}`,
  (a: string, b: string) => `/%${a.charCodeAt(0).toString(16)}/${b}`,
  (a: string, b: string) => `/${a}/%${b.charCodeAt(0).toString(16)}`,
  (a: string, b: string) => `/${a}/${b}/c`,
  (a: string, b: string) => `/${a}/${b}%2Fc`,
  (a: string) => `/${a}`,
  (a: string) => `/${a}/`,
  (a: string, b: string) => `/${a}/${b}?x=/a/../b`,
]

const hex = (char: string) => char.charCodeAt(0).toString(16)

const PAGE_PATHS = ['h', 's', 'i', 'm', 'p', 't', 'u', 'c', 'H', 'S'].flatMap(prefix => SPELLINGS.map(spell => `/${prefix}${spell('a', 'b')}`))
const PAYLOAD_PATHS = [...new Set(['s', 'i', 'm'].flatMap(prefix => SPELLINGS.flatMap((spell) => {
  const [path, query = ''] = `/${prefix}${spell('a', 'b')}`.split('?')
  return [`${path!.replace(/\/$/, '')}/_payload.json${query && `?${query}`}`, `${path}/%2e/_payload.json`, `${path}//_payload.json`]
})))]
const ENCODED_PATHS = [
  ...['m', 'c'].flatMap(prefix => [`/%${hex(prefix)}/a`, `/%${hex(prefix).toUpperCase()}/a`, `/%${hex(prefix)}/a/b`, `/%${hex(prefix)}/a%2Fb`, `/%${hex(prefix)}%2Fa`]),
  '/%6D/a/_payload.json',
  '/%6d/a/_payload.json',
  '/e/%C3%A9',
  '/e/%c3%a9',
  '/e/%C3%a9',
  '/e/%25C3%25A9',
  '/e/%C3%A9/',
  '/e//%C3%A9',
  '/e/./%C3%A9',
  '/e/x/../%C3%A9',
  '/e/x/%2E%2e/%c3%a9',
  '/E/%C3%A9',
  '/%65/%C3%A9',
  '/e%2F%C3%A9',
  '/e/a%20b',
  '/e/a%2520b',
  '/e/%61%20b',
  '/e/%61%20%62',
  '/e/A%20B',
  '/e/a%20b/c',
]
const API_PATHS = ['/api/a', '/api/a/', '/api//a', '/api/a%2Fb', '/api/a/b', '/api/%61', '/api/a/./', '/api/x/../a', '/API/a', '/api/a/%2e', '/api/%2e%2e/api/a']
const SERVER_ROUTE_PATHS = ['count', 'k'].flatMap(route => [
  `/${route}/a`,
  `/${route}/a/`,
  `/${route}//a`,
  `/${route}/a%2Fb`,
  `/${route}/a%2fb`,
  `/${route}/a%252Fb`,
  `/${route}/a/b`,
  `/${route}/%61`,
  `/${route}/./a`,
  `/${route}/x/../a`,
  `/${route}/x/%2E%2e/a`,
  `/${route.toUpperCase()}/a`,
  `/%${hex(route)}${route.slice(1)}/a`,
])

interface Rendered {
  name: string
  params: Record<string, string | string[]>
}

interface Response {
  status: number
  headers: Record<string, string | string[] | undefined>
  body: string
}

/** Send a request for `path` as written, which `fetch` would normalise first. */
function requestRaw (origin: string, path: string, headers: Record<string, string> = {}): Promise<Response> {
  const { hostname, port } = new URL(origin)
  return new Promise((resolve, reject) => {
    const req = request({ host: hostname === 'localhost' ? '127.0.0.1' : hostname, port, path, method: 'GET', headers: { accept: 'text/html', ...headers } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end()
  })
}

const PAGE_PATTERNS: Record<string, (params: Record<string, any>) => string> = {
  'h-section': ({ section }) => `/h/${section}`,
  's-section': ({ section }) => `/s/${section}`,
  's-section-id': ({ section, id }) => `/s/${section}/${id}`,
  't-id': ({ id }) => `/t/${id}`,
  't-id-tab': ({ id, tab }) => `/t/${id}/${tab}`,
  'u-id': ({ id }) => `/u/${id}`,
  'u-id-tab': ({ id, tab }) => `/u/${id}/${tab}`,
  'slug': ({ slug }) => `/${[slug].flat().join('/')}`,
}

/** The path of the page route that rendered, as the specification reads paths. */
function renderedPath ({ name, params }: Rendered) {
  const encoded = Object.fromEntries(Object.entries(params).map(([key, value]) => [key, Array.isArray(value) ? value.map(encodePathSegment) : encodePathSegment(value)]))
  return PAGE_PATTERNS[name]!(encoded)
}

const encodePathSegment = (value: string) => value.replaceAll('%', '%25').replaceAll('/', '%2F')

/** The server routes of the fixture, which respond with the route, its `id` param as matched, and a count of their responses. */
const SERVER_ROUTES = new Set(['api', 'count', 'k', 'own', 'set'])

interface Rendering {
  rendered: Rendered
  path: string
  payload: boolean
  /** Differs on each render of the route. */
  render: unknown
}

/** Which route rendered a response, and whether as a payload, or `undefined` when no route rendered on the server. */
function readRendering (response: Response): Rendering | undefined {
  if (response.status !== 200) { return }
  const type = String(response.headers['content-type'] || '')
  if (type.includes('json')) {
    const body = JSON.parse(response.body)
    if (SERVER_ROUTES.has(body.route)) {
      return { rendered: { name: body.route, params: { id: body.id } }, path: `/${body.route}/${body.id}`, payload: false, render: body.count }
    }
    const { data } = parsePayloadFile(response.body)
    return { rendered: data.rendered, path: renderedPath(data.rendered), payload: true, render: data.render }
  }
  const data = parseData(response.body).script?.data
  return data?.rendered && { rendered: data.rendered, path: renderedPath(data.rendered), payload: false, render: data.render }
}

function isStoredCopy (previous: Response, response: Response) {
  const render = readRendering(response)?.render
  return render !== undefined && render === readRendering(previous)?.render
}

/** Assert that `previous` and `response` were both rendered by the route of `path` on the server, and whether `response` is a stored copy of `previous`. */
function expectStored (previous: Response, response: Response, path: string, stored: boolean) {
  for (const rendering of [readRendering(previous), readRendering(response)]) {
    expect(rendering?.path).toBe(path)
    expect(rendering?.render).toBeDefined()
  }
  expect(isStoredCopy(previous, response)).toBe(stored)
}

const isPublic = (cacheControl: unknown) => typeof cacheControl === 'string' && /max-age|s-maxage/.test(cacheControl) && !/private|no-store|no-cache/.test(cacheControl)
const isPrivate = (cacheControl: unknown) => typeof cacheControl === 'string' && /private|no-store/.test(cacheControl)
const isCached = (rules: Record<string, any>) => !!(rules.isr || rules.cache)

/**
 * The rules applied to `response` that are weaker than the specification requires of any reading
 * of the route that rendered it, with `previous` the response to the same request just before.
 */
function weakerRules (previous: Response, response: Response): string[] {
  const rendering = readRendering(response)
  if (!rendering) { return [] }
  const page = rendering.path
  const path = rendering.payload ? `${page.replace(/\/$/, '')}/_payload.json` : page
  const weaker = new Set<string>()
  const cacheControl = response.headers['cache-control']
  const origin = response.headers['access-control-allow-origin']
  const stored = isStoredCopy(previous, response)
  for (const reading of specPathReadings(path.replaceAll('%2F', '%2f'))) {
    const expected = specRequestRouteRules(SPEC_RULES, reading)
    const expectedCacheControl = expected.headers?.['cache-control']
    if (!isCached(expected) && (isPrivate(expectedCacheControl) ? !isPrivate(cacheControl) : isPublic(cacheControl) && !isPublic(expectedCacheControl))) {
      weaker.add(`cache-control ${cacheControl} for ${reading}`)
    }
    if (origin !== undefined && origin !== expected.headers?.['access-control-allow-origin']) {
      weaker.add(`access-control-allow-origin ${origin} for ${reading}`)
    }
    if (!isCached(expected) && (stored || response.headers['x-cache'] === 'HIT')) {
      weaker.add(`server-cached ${reading}`)
    }
  }
  if (!rendering.payload && specPathReadings(page.replaceAll('%2F', '%2f')).some(reading => specRouteRules(SPEC_RULES, reading).ssr === false)) {
    weaker.add(`server-rendered ${page}`)
  }
  return [...weaker]
}

/** Paths whose page rules the vite server builder matches at the path with each `%25` decoded, as the page router does not. */
const DOUBLE_ENCODED_PATHS = ['/e/%25C3%25A9', '/e/a%2520b']

const DOT_SEGMENT_RE = /\/(?:\.|%2e){1,2}(?:\/|$)/i

/** On nitropack, a request for a path with a dot segment renders a 404 page. */
const nitropackStatus = (path: string) => DOT_SEGMENT_RE.test(path.split('?')[0]!) ? 404 : 200

/** A request target with a backslash or a dot segment before its query, as srvx reads it. */
const AMBIGUOUS_PATH_RE = /^[^?]*(?:\\|\/(?:\.|%2e){1,2}(?:[/?#]|$))/i

/** On Nitro v3 and the vite server builder, srvx responds with a 400 to a request for an ambiguous path. */
const srvxStatus = (path: string) => AMBIGUOUS_PATH_RE.test(path) ? 400 : 200

const isRuleHeader = (header: string) => header === 'x-rule' || header === 'cache-control' || header.startsWith('access-control-')

function describeServer (name: string, origin: () => string, differences: string[] = [], status: (path: string) => number = () => 200) {
  for (const path of new Set([...PAGE_PATHS, ...PAYLOAD_PATHS, ...ENCODED_PATHS, ...API_PATHS, ...SERVER_ROUTE_PATHS])) {
    (differences.includes(path) ? it.fails : it)(`${name}: applies rules no weaker than those of the route that rendered ${path}`, async () => {
      const previous = await requestRaw(origin(), path)
      const response = await requestRaw(origin(), path)
      expect(response.status, JSON.stringify({ body: response.body.slice(0, 200), headers: response.headers })).toBe(status(path))
      if (response.status === 400) {
        expect(Object.keys(response.headers).filter(isRuleHeader)).toEqual([])
      }
      expect(weakerRules(previous, response), JSON.stringify({ status: response.status, rendering: readRendering(response), headers: response.headers })).toEqual([])
    })
  }
}

/** Paths each rule storing responses on the server matches with every reading. */
const STORED_PATHS = ['/s/a/b', '/s/a/b/_payload.json', '/c/a', '/m/a', '/m/a/_payload.json', '/e/%C3%A9', '/e/a%20b', '/count/a', '/set/a']

/** Paths with a segment the fixture's server middleware marks `private, no-store`, under a rule storing responses. */
const MIDDLEWARE_PATHS = ['/m/private', '/m/private/_payload.json', '/m/private%2Fx', '/count/private%2Fx']

/** Of {@link MIDDLEWARE_PATHS}, those nitropack stores a response for, as its cached handler renders without the headers server middleware set. */
const NITROPACK_STORED_MIDDLEWARE_PATHS = ['/m/private', '/m/private/_payload.json']

describe.skipIf(!runs)('route rules applied to a request for a raw path', () => {
  const name = isNitropack ? 'nitropack' : 'nitro'
  /** The title of a test that a builder stores the response for, unlike the specification. */
  const storedOn = (title: string, stored: boolean) => stored ? `${title} (stored: known difference)` : title

  describeServer(name, () => url('/'), [], isNitropack ? nitropackStatus : srvxStatus)

  for (const path of STORED_PATHS) {
    it(`${name}: stores the response for ${path}`, async () => {
      const previous = await requestRaw(url('/'), path)
      const response = await requestRaw(url('/'), path)
      expect(readRendering(response)).toBeDefined()
      expect(isStoredCopy(previous, response)).toBe(true)
    })
  }

  for (const path of ['/v/a', '/v/a%23', '/v/a%23b', '/v/a%5Cb', '/v/a%5C..', '/v/%252e%252e', '/v/%09', '/v/%0A', '/v/a%25b']) {
    it(`${name}: applies the rules of ${path} to its payload`, async () => {
      const payload = await requestRaw(url('/'), `${path}/_payload.json`)
      expect(readRendering(payload)?.payload).toBe(true)
      expect(payload.headers['x-rule']).toBe('v-detail')
      expect((await requestRaw(url('/'), path)).headers['x-rule']).toBe('v-detail')
    })
  }

  for (const path of MIDDLEWARE_PATHS) {
    const stored = isNitropack && NITROPACK_STORED_MIDDLEWARE_PATHS.includes(path)
    it(storedOn(`${name}: keeps the cache-control server middleware sets for ${path} and does not store the response`, stored), async () => {
      const previous = await requestRaw(url('/'), path)
      const response = await requestRaw(url('/'), path)
      expectStored(previous, response, path.replace(/\/_payload\.json$/, ''), stored)
      if (!stored) {
        expect(response.headers['cache-control']).toBe('private, no-store')
      }
    })
  }

  it(storedOn(`${name}: does not store a response server middleware marks private, no-store under a cache rule with a public cache-control header rule`, isNitropack), async () => {
    const previous = await requestRaw(url('/'), '/count/private')
    const response = await requestRaw(url('/'), '/count/private')
    expectStored(previous, response, '/count/private', isNitropack)
  })

  it(`${name}: sends the headers of a cors rule every reading of a path matches`, async () => {
    const response = await requestRaw(url('/'), '/k/a')
    expect(response.headers['access-control-allow-origin']).toBe('*')
  })

  it(`${name}: sends no cors headers of a cors rule only some readings of a path match`, async () => {
    const response = await requestRaw(url('/'), '/k/a%2Fb')
    expect(readRendering(response)?.path).toBe('/k/a%2Fb')
    expect(Object.keys(response.headers).filter(header => header.startsWith('access-control-'))).toEqual([])
  })

  it(`${name}: does not store a server route response for a path a reading matches uncached rules for`, async () => {
    const previous = await requestRaw(url('/'), '/count/a%2Fb')
    const response = await requestRaw(url('/'), '/count/a%2Fb')
    expectStored(previous, response, '/count/a%2Fb', false)
    expect(response.headers['cache-control']).toBe('private, no-store')
  })

  it.skipIf(isNitropack)(`${name}: stores a server route Response with its own cache-control`, async () => {
    const previous = await requestRaw(url('/'), '/own/a')
    const response = await requestRaw(url('/'), '/own/a')
    expect(isStoredCopy(previous, response)).toBe(true)
  })

  it(`${name}: does not store a server route Response with its own public cache-control for a path whose readings match different rules`, async () => {
    const previous = await requestRaw(url('/'), '/own/a%2Fb')
    const response = await requestRaw(url('/'), '/own/a%2Fb')
    expectStored(previous, response, '/own/a%2Fb', false)
  })

  it.skipIf(isNitropack)(`${name}: sends private, no-store for a server route Response with its own public cache-control for a path whose readings match different rules`, async () => {
    const response = await requestRaw(url('/'), '/own/a%2Fb')
    expect(response.headers['cache-control']).toBe('private, no-store')
  })

  it(storedOn(`${name}: does not store a server route response whose handler sets a public cache-control for a path whose readings match different rules`, !isNitropack), async () => {
    const previous = await requestRaw(url('/'), '/set/a%2Fb')
    const response = await requestRaw(url('/'), '/set/a%2Fb')
    expectStored(previous, response, '/set/a%2Fb', !isNitropack)
  })
})

describe.skipIf(!runsViteServer)('route rules applied by the vite server builder to a request for a raw path', () => {
  let server: ChildProcess | undefined
  let origin = ''

  beforeAll(async () => {
    ({ server, origin } = await serveFixtureCopy('vite-server', { server: { builder: 'vite' } }))
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  describeServer('vite server', () => origin, DOUBLE_ENCODED_PATHS, srvxStatus)
})

/** A root catch-all server route responding to a request with an `x-user` header, which the renderer serves otherwise. */
const CATCH_ALL_ROUTE = `import { defineEventHandler, getRequestHeader } from 'nuxt/server'

export default defineEventHandler((event) => {
  const user = getRequestHeader(event, 'x-user')
  if (user) {
    return { route: 'catch-all', user }
  }
})
`

describe.skipIf(!runs)('route rules of a payload url a root catch-all server route shares with the renderer', () => {
  const name = isNitropack ? 'nitropack' : 'nitro'
  const path = '/x/users/_payload.json'
  let server: ChildProcess | undefined
  let origin = ''

  beforeAll(async () => {
    const routeRules = { '/x/**': { swr: 60 }, '/x/users/:id': { cache: false as const }, '/x/s/:section/:id': { swr: 600 } }
    ;({ server, origin } = await serveFixtureCopy('catch-all', { routeRules }, (rootDir) => {
      writeFileSync(join(rootDir, 'server/routes/[...].ts'), CATCH_ALL_ROUTE)
    }))
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  it.skipIf(isNitropack)(`${name}: does not store a response the renderer or the catch-all route sends for a payload url`, async () => {
    const rendered = await requestRaw(origin, path)
    expect(readRendering(rendered)?.payload).toBe(true)
    for (const user of ['a', 'b']) {
      const response = await requestRaw(origin, path, { 'x-user': user })
      expect(JSON.parse(response.body)).toEqual({ route: 'catch-all', user })
    }
  })

  it.skipIf(isNitropack)(`${name}: does not store the payload of a payload url whose request path and payload path match different cache rules`, async () => {
    const previous = await requestRaw(origin, '/x/s/me/_payload.json')
    const response = await requestRaw(origin, '/x/s/me/_payload.json')
    expect([readRendering(previous)?.payload, readRendering(response)?.payload]).toEqual([true, true])
    expectStored(previous, response, '/x/s/me', false)
  })

  it.runIf(isNitropack)(`${name}: renders the payload of the page for a payload url the catch-all route is registered for`, async () => {
    const response = await requestRaw(origin, path, { 'x-user': 'a' })
    expect(readRendering(response)?.payload).toBe(true)
  })
})

/**
 * Build a copy of the fixture with `overrides`, after `prepare` has changed the copy, and start
 * its server on a free port.
 */
async function serveFixtureCopy (name: string, overrides: NuxtConfig, prepare?: (rootDir: string) => void) {
  const rootDir = fileURLToPath(copyFixture('route-rules', `route-rules-${name}-${projectSuffix}`))
  prepare?.(rootDir)
  const outputDir = join(rootDir, `.output-${name}`)
  await buildInProcess(rootDir, { ...overrides, buildDir: join(rootDir, `.nuxt-${name}`), nitro: { output: { dir: outputDir } } })
  const port = await getFreePort()
  const origin = `http://127.0.0.1:${port}`
  const server = spawn(process.execPath, [join(outputDir, 'server/index.mjs')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' })
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await requestRaw(origin, '/').then(() => true, () => false)) { return { server, origin } }
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  server.kill()
  throw new Error(`${name} build did not start`)
}

function getFreePort (): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
    server.on('error', reject)
  })
}
