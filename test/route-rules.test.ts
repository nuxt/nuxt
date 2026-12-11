import { spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { url } from '@nuxt/test-utils/e2e'

import { builder, isNitropack, runsOncePerBuilderInMatrix } from './matrix'
import { copyFixture } from './fixture-copy'
import { buildInProcess, parseData, parsePayload, setupFixture } from './utils'
import { specPathReadings, specRequestRouteRules, specRouteRules } from './route-rules-spec'
import { routeRules } from './fixtures/route-rules/route-rules'

const runs = builder === 'vite' && runsOncePerBuilderInMatrix
const runsViteServer = runs && !isNitropack

await setupFixture('route-rules', runs)

const SPEC_RULES = {
  '/**': { ssr: true },
  ...Object.fromEntries(Object.entries(routeRules as Record<string, Record<string, any>>).map(([key, rules]) => [key, rules.swr ? { ...rules, isr: rules.swr } : rules])),
}

const SPELLINGS = [
  (a: string, b: string) => `/${a}/${b}`,
  (a: string, b: string) => `/${a}//${b}`,
  (a: string, b: string) => `//${a}/${b}`,
  (a: string, b: string) => `/${a}%2F${b}`,
  (a: string, b: string) => `/${a}%2f${b}/c`,
  (a: string, b: string) => `/${a}/./${b}`,
  (a: string, b: string) => `/${a}/%2e/${b}`,
  (a: string, b: string) => `/${a}/x/../${b}`,
  (a: string, b: string) => `/${a}/x/%2e%2E/${b}`,
  (a: string, b: string) => `/${a}/x/..%2F${b}`,
  (a: string, b: string) => `/${a}/${b}/`,
  (a: string, b: string) => `/${a.toUpperCase()}/${b.toUpperCase()}`,
  (a: string, b: string) => `/%${a.charCodeAt(0).toString(16)}/${b}`,
  (a: string, b: string) => `/${a}/${b}/c`,
  (a: string, b: string) => `/${a}/${b}%2Fc`,
  (a: string) => `/${a}`,
  (a: string) => `/${a}/`,
  (a: string, b: string) => `/${a}/${b}?x=/a/../b`,
]

const PAGE_PATHS = ['h', 's', 't', 'u', 'c', 'H', 'S'].flatMap(prefix => SPELLINGS.map(spell => `/${prefix}${spell('a', 'b')}`))
const PAYLOAD_PATHS = [...new Set(SPELLINGS.flatMap((spell) => {
  const [path, query = ''] = `/s${spell('a', 'b')}`.split('?')
  return [`${path!.replace(/\/$/, '')}/_payload.json${query && `?${query}`}`, `${path}/%2e/_payload.json`, `${path}//_payload.json`]
}))]
const API_PATHS = ['/api/a', '/api/a/', '/api//a', '/api/a%2Fb', '/api/a/b', '/api/%61', '/api/a/./', '/api/x/../a', '/API/a', '/api/a/%2e', '/api/%2e%2e/api/a']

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
function requestRaw (origin: string, path: string): Promise<Response> {
  const { hostname, port } = new URL(origin)
  return new Promise((resolve, reject) => {
    const req = request({ host: hostname === 'localhost' ? '127.0.0.1' : hostname, port, path, method: 'GET', headers: { accept: 'text/html' } }, (res) => {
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
  'api': ({ id }) => `/api/${id}`,
}

/** The path of the page route or server route that rendered, as the specification reads paths. */
function renderedPath ({ name, params }: Rendered) {
  const encoded = Object.fromEntries(Object.entries(params).map(([key, value]) => [key, Array.isArray(value) ? value.map(encodePathSegment) : encodePathSegment(value)]))
  return PAGE_PATTERNS[name]!(encoded)
}

const encodePathSegment = (value: string) => encodeURIComponent(value)

interface Rendering {
  rendered: Rendered
  payload: boolean
}

/** Which route rendered a response, and whether as a payload, or `undefined` when no route rendered on the server. */
function readRendering (response: Response): Rendering | undefined {
  if (response.status !== 200) { return }
  const type = String(response.headers['content-type'] || '')
  if (type.includes('json')) {
    const body = JSON.parse(response.body)
    if (body.route === 'api') { return { rendered: { name: 'api', params: { id: body.id } }, payload: false } }
    return { rendered: parsePayload(response.body).data.rendered, payload: true }
  }
  const rendered = parseData(response.body).script?.data?.rendered
  return rendered && { rendered, payload: false }
}

const isPublic = (cacheControl: unknown) => typeof cacheControl === 'string' && /max-age|s-maxage/.test(cacheControl) && !/private|no-store|no-cache/.test(cacheControl)
const isPrivate = (cacheControl: unknown) => typeof cacheControl === 'string' && /private|no-store/.test(cacheControl)

/** The rules applied to a response that are weaker than the specification requires of any reading of the route that rendered it. */
function weakerRules (response: Response): string[] {
  const rendering = readRendering(response)
  if (!rendering) { return [] }
  const page = renderedPath(rendering.rendered)
  const path = rendering.payload ? `${page.replace(/\/$/, '')}/_payload.json` : page
  const weaker = new Set<string>()
  const cacheControl = response.headers['cache-control']
  const origin = response.headers['access-control-allow-origin']
  for (const reading of specPathReadings(path.replaceAll('%2F', '%2f'))) {
    const expected = specRequestRouteRules(SPEC_RULES, reading)
    const expectedCacheControl = expected.headers?.['cache-control']
    if (!expected.isr && (isPrivate(expectedCacheControl) ? !isPrivate(cacheControl) : isPublic(cacheControl) && !isPublic(expectedCacheControl))) {
      weaker.add(`cache-control ${cacheControl} for ${reading}`)
    }
    if (origin !== undefined && origin !== expected.headers?.['access-control-allow-origin']) {
      weaker.add(`access-control-allow-origin ${origin} for ${reading}`)
    }
    if (!expected.isr && response.headers['x-cache'] === 'HIT') {
      weaker.add(`server-cached ${reading}`)
    }
  }
  if (!rendering.payload && specPathReadings(page.replaceAll('%2F', '%2f')).some(reading => specRouteRules(SPEC_RULES, reading).ssr === false)) {
    weaker.add(`server-rendered ${page}`)
  }
  return [...weaker]
}

/** Payload paths whose rules nitro v3 matches at the payload path of their page with trailing slashes removed. */
const TRAILING_SLASH_PAYLOADS = ['/s/a/b///_payload.json']

const DOT_SEGMENT_RE = /\/(?:\.|%2e){1,2}(?:\/|$)/i

/** On nitropack, a request for a path with a dot segment renders a 404 page. */
const nitropackStatus = (path: string) => DOT_SEGMENT_RE.test(path.split('?')[0]!) ? 404 : 200

function describeServer (name: string, origin: () => string, differences: string[] = [], status: (path: string) => number = () => 200) {
  for (const path of [...PAGE_PATHS, ...PAYLOAD_PATHS, ...API_PATHS]) {
    (differences.includes(path) ? it.fails : it)(`${name}: applies rules no weaker than those of the route that rendered ${path}`, async () => {
      await requestRaw(origin(), path)
      const response = await requestRaw(origin(), path)
      expect(response.status, JSON.stringify({ body: response.body.slice(0, 200), headers: response.headers })).toBe(status(path))
      expect(weakerRules(response), JSON.stringify({ status: response.status, rendering: readRendering(response), headers: response.headers })).toEqual([])
    })
  }
}

describe.skipIf(!runs)('route rules applied to a request for a raw path', () => {
  describeServer(isNitropack ? 'nitropack' : 'nitro', () => url('/'), isNitropack ? [] : TRAILING_SLASH_PAYLOADS, isNitropack ? nitropackStatus : undefined)

  it('does not cache a server route response for a path a reading matches uncached rules for', async () => {
    const first = await requestRaw(url('/'), '/count/a%2Fb')
    const second = await requestRaw(url('/'), '/count/a%2Fb')
    expect(JSON.parse(second.body)).toEqual({ count: expect.any(Number) })
    expect(second.body).not.toBe(first.body)
    expect(second.headers['cache-control']).toBe('private, no-store')
  })

  it('caches a server route response for a path whose readings match the same rules', async () => {
    const first = await requestRaw(url('/'), '/count/a')
    const second = await requestRaw(url('/'), '/count/a')
    expect(JSON.parse(second.body)).toEqual({ count: expect.any(Number) })
    expect(second.body).toBe(first.body)
  })
})

describe.skipIf(!runsViteServer)('route rules applied by the vite server builder to a request for a raw path', () => {
  let server: ChildProcess | undefined
  let origin = ''

  beforeAll(async () => {
    const rootDir = fileURLToPath(copyFixture('route-rules', 'route-rules-vite-server'))
    const outputDir = join(rootDir, '.output-vite-server')
    await buildInProcess(rootDir, { buildDir: join(rootDir, '.nuxt-vite-server'), server: { builder: 'vite' }, nitro: { output: { dir: outputDir } } })
    const port = await getFreePort()
    origin = `http://127.0.0.1:${port}`
    server = spawn(process.execPath, [join(outputDir, 'server/index.mjs')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' }, stdio: 'ignore' })
    for (let attempt = 0; attempt < 200; attempt++) {
      if (await requestRaw(origin, '/').then(() => true, () => false)) { return }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error('vite server build did not start')
  }, 240 * 1000)

  afterAll(() => {
    server?.kill()
  })

  describeServer('vite server', () => origin)
})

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
