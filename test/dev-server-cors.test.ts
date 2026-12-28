import { request } from 'node:http'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { fetch, url } from '@nuxt/test-utils/e2e'

import { isDev, isNitropack, runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

const runs = isDev && runsOncePerEnvInMatrix

const origin = 'http://localhost:5173'
const viteRoute = '/_nuxt/@vite/client'

await setupFixture('basic', runs, {
  nuxtConfig: {
    devServer: { cors: { origin: [origin] } },
    serverHandlers: [
      { route: '/_nuxt/nitro-route', handler: '~~/server/api/hello.ts' },
      { route: '/_nuxt/café', handler: '~~/server/api/hello.ts' },
      { route: '/_nuxt/nitro-get-route', method: 'GET', handler: '~~/server/api/hello.ts' },
      { route: '/_nuxt/nitro-options-route', method: 'OPTIONS', handler: '~~/server/api/hello.ts' },
      { route: '/_nuxt/@vite/**', handler: '~~/server/api/hello.ts' },
      { route: '/_nuxt/@nuxt/route', handler: '~~/server/api/hello.ts' },
      { route: '/_nuxt/files/:name.json', handler: '~~/server/api/hello.ts' },
      { route: '/_nuxt/digits/:id(\\d+)', handler: '~~/server/api/hello.ts' },
      { route: '/_nuxt/marked', handler: '#dev-server-cors/marked' },
    ],
    routeRules: {
      '/_nuxt/redirected': { redirect: '/api/hello' },
      '/_nuxt/proxied': { proxy: '/api/hello' },
      '/_nuxt/proxied-marked': { proxy: '/_nuxt/marked' },
      '/_nuxt/proxied-glob/**': { proxy: '/api/hello' },
    },
    nitro: {
      devProxy: { '/_nuxt/nitro-dev-proxy': 'http://127.0.0.1:9', '/__open-in-editor': 'http://127.0.0.1:9' },
      publicAssets: [{ dir: fileURLToPath(new URL('./fixtures/basic/public', import.meta.url)), baseURL: '/_nuxt/public-assets' }],
      virtual: { '#dev-server-cors/marked': `export default () => new Response('marked', { headers: { 'x-nuxt-dev-assets-404': '1' } })` },
    },
    vite: {
      server: {
        proxy: {
          '/__proxied': 'http://127.0.0.1:9',
          '^/__regex-proxied/.*': 'http://127.0.0.1:9',
        },
      },
    },
  },
})

function preflight (path: string) {
  return fetch(path, {
    method: 'OPTIONS',
    headers: { origin, 'access-control-request-method': 'GET' },
  })
}

/** Sends `path` as it is, without the dot segment resolution of `fetch`. */
function rawRequest (path: string, method = 'GET') {
  const { hostname, port } = new URL(url('/'))
  const headers = method === 'OPTIONS' ? { origin, 'access-control-request-method': 'GET' } : { origin }
  return new Promise<{ status: number, allowOrigin: string | undefined, body: string }>((resolve, reject) => {
    request({ hostname, port, path, method, headers }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode!, allowOrigin: res.headers['access-control-allow-origin'] as string | undefined, body }))
    }).on('error', reject).end()
  })
}

describe.skipIf(!runs)('`devServer.cors` applies to Vite routes', () => {
  it('allows the configured origin', async () => {
    const res = await fetch(viteRoute, { headers: { origin } })

    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe(origin)
    expect(res.headers.get('vary')).toContain('origin')
  })

  it('keeps origin in vary for a module request that passes through nitro', async () => {
    const res = await fetch('/_nuxt/app.vue', { headers: { origin, 'sec-fetch-dest': 'script' } })

    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe(origin)
    expect(res.headers.get('vary')).toMatch(/\borigin\b/)
    // `vary` includes `sec-fetch-dest` under nitro v3 only
    if (!isNitropack) {
      expect(res.headers.get('vary')).toContain('sec-fetch-dest')
    }
  })

  it('sets no allowed origin for any other origin', async () => {
    const res = await fetch(viteRoute, { headers: { origin: 'http://example.com:5173' } })

    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it.each([
    ['/', {}],
    ['/api/hello', {}],
    ['/_nuxt/nitro-route', {}],
    ['/__nuxt_island/NotAnIsland.json', {}],
    ['/public.svg', { 'sec-fetch-dest': 'image' }],
  ])('does not set a CORS header on %s', async (path, headers) => {
    const res = await fetch(path, { headers: { origin, ...headers } })

    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('does not set a CORS header on a percent-encoded path to a nitro route', async () => {
    const res = await fetch('/_nuxt/%6Eitro-route', { headers: { origin } })

    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Hello API')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect((await preflight('/_nuxt/%6Eitro-route')).headers.get('access-control-allow-origin')).toBeNull()
  })

  it('does not set a CORS header on a percent-encoded non-ASCII nitro route', async () => {
    const res = await fetch('/_nuxt/caf%C3%A9', { headers: { origin } })

    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Hello API')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect((await preflight('/_nuxt/caf%C3%A9')).headers.get('access-control-allow-origin')).toBeNull()
  })

  // nitro v3 responds with a 404 for these paths
  it.skipIf(!isNitropack).each(['/_nuxt/nitro-route%3Fignored', '/_nuxt/nitro-route%3F%0Aignored'])('does not set a CORS header on the nitro route path with an encoded query separator %s', async (path) => {
    const res = await fetch(path, { headers: { origin } })

    expect(res.status).toBe(200)
    expect(await res.text()).toContain('Hello API')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect((await preflight(path)).headers.get('access-control-allow-origin')).toBeNull()
  })

  // nitropack mounts a dev proxy on every path that starts with its key
  it.skipIf(!isNitropack)('does not answer a preflight for a child path of a nitro dev proxy', async () => {
    const res = await preflight('/_nuxt/nitro-dev-proxy/child')

    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('sets a CORS header on a HEAD request to a GET-only nitro route only when the route does not serve it', async () => {
    const res = await fetch('/_nuxt/nitro-get-route', { method: 'HEAD', headers: { origin } })

    // a HEAD request to a GET-only route ends in the missing asset 404 under nitropack
    expect(res.status).toBe(isNitropack ? 404 : 200)
    expect(res.headers.get('access-control-allow-origin')).toBe(isNitropack ? origin : null)
  })

  it.each([viteRoute, '/_nuxt/app.vue', '/__open-in-editor', '/__proxied/item', '/__regex-proxied/item'])('answers a preflight for %s', async (path) => {
    const res = await preflight(path)

    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe(origin)
  })

  it.each(['/_nuxt/nitro-route', '/_nuxt/nitro-options-route', '/_nuxt/nitro-dev-proxy', '/__nuxt_island/NotAnIsland.json', '/__open-in-editor-not'])('does not answer a preflight for %s', async (path) => {
    const res = await preflight(path)

    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it.skipIf(isNitropack)('does not answer a preflight for a nitro route under an `@` segment', async () => {
    const res = await preflight('/_nuxt/@nuxt/route')

    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it.each(['/_nuxt/builds/latest.json', '/_nuxt/public-assets/public.svg'])('does not answer a preflight for %s, which nitro routes', async (path) => {
    const res = await preflight(path)

    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  // nitropack matches these params without their suffix or pattern
  it.skipIf(!isNitropack).each(['/_nuxt/files/anything', '/_nuxt/digits/ab'])('does not answer a preflight for %s, which nitro routes', async (path) => {
    const res = await preflight(path)

    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })

  it.each([
    ['/_nuxt/redirected', 307],
    ['/_nuxt/%72edirected', 307],
    ['/_nuxt/proxied', 200],
    ['/_nuxt/%70roxied', 200],
  ])('does not set a CORS header on the route rule response for %s', async (path, status) => {
    const res = await fetch(path, { headers: { origin }, redirect: 'manual' })

    expect(res.status).toBe(status)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect((await preflight(path)).headers.get('access-control-allow-origin')).toBeNull()
  })

  it.each(['/_nuxt/proxied%3Fx', '/_nuxt/redirected%3Fx', '/_nuxt/proxied-glob%3Fx', '/_nuxt/proxied-glob/a%3Fx'])('sets a CORS header on a preflight to %s only when the response has one', async (path) => {
    const res = await rawRequest(path)
    const pre = await rawRequest(path, 'OPTIONS')

    expect(pre.allowOrigin).toBe(res.allowOrigin)
  })

  it.each(['/_nuxt/public-assets/public.svg', '/_nuxt/public-assets/%70ublic.svg'])('does not set a CORS header on the public asset %s', async (path) => {
    const res = await fetch(path, { headers: { origin, 'sec-fetch-dest': 'image' } })

    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/svg+xml')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect((await preflight(path)).headers.get('access-control-allow-origin')).toBeNull()
  })

  it('does not set a CORS header on the app manifest', async () => {
    const res = await fetch('/_nuxt/builds/latest.json', { headers: { origin } })

    expect(res.status).toBe(200)
    expect(await res.json()).toHaveProperty('id')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect((await preflight('/_nuxt/builds/latest.json')).headers.get('access-control-allow-origin')).toBeNull()
  })

  // nitropack routes a path with dot segments to the missing asset 404
  it.skipIf(isNitropack).each(['/_nuxt/x/../nitro-route', '/_nuxt/%2e%2e/_nuxt/nitro-route', '/_nuxt/./nitro-route'])('does not set a CORS header on a path with dot segments to a nitro route %s', async (path) => {
    const res = await rawRequest(path)

    expect(res.status).toBe(200)
    expect(res.body).toContain('Hello API')
    expect(res.allowOrigin).toBeUndefined()
    expect((await rawRequest(path, 'OPTIONS')).allowOrigin).toBeUndefined()
  })

  it('does not set a CORS header on a nitro response that sets the missing asset marker', async () => {
    const res = await fetch('/_nuxt/marked', { headers: { origin } })

    expect(await res.text()).toBe('marked')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect(res.headers.get('x-nuxt-dev-assets-404')).toBeNull()
  })

  it('does not set a CORS header on a proxied response whose upstream sets the missing asset marker', async () => {
    const res = await fetch('/_nuxt/proxied-marked', { headers: { origin } })

    expect(await res.text()).toBe('marked')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
    expect(res.headers.get('x-nuxt-dev-assets-404')).toBeNull()
  })

  const passedOnPaths = [
    '/_nuxt/nitro-route', '/_nuxt/%6Eitro-route', '/_nuxt/nitro-route%3Fx', '/_nuxt/nitro-route%3F', '/_nuxt/nitro-route%23x', '/_nuxt/nitro-route%2F', '/_nuxt/nitro-route/',
    '/_nuxt//nitro-route', '/_nuxt/nitro%2Droute', '/_nuxt%2Fnitro-route', '/%5Fnuxt/nitro-route', '/_nuxt/NITRO-ROUTE', '/_nuxt/nitro-route%00', '/_nuxt/nitro-route;x',
    '/_nuxt/nitro-route%20', '/_nuxt/nitro-route?x=%3F', '/_nuxt/%256Eitro-route', '/_nuxt/nitro-route%253Fx', '/_nuxt/nitro-get-route%3Fx', '/_nuxt/nitro-route%2F%3Fx',
    '/_nuxt/nitro-route%E2%80%8B', '/_nuxt/nitro-route%3fx%3fy', '/_nuxt/nitro-route%26x', '/_nuxt/nitro-route%5C',
    '/_nuxt/nitro-dev-proxy', '/_nuxt/nitro-dev-proxy/child', '/_nuxt/nitro-dev-proxyX', '/_nuxt/%6Eitro-dev-proxy/child', '/_nuxt/nitro-dev-proxy%3Fx', '/_nuxt/nitro-dev-proxy%2Fchild',
    '/_nuxt/nitro-route%3F%0Ax', '/_nuxt/nitro-route%3F%0Dx', '/_nuxt/nitro-route%3F%E2%80%A8x', '/_nuxt/nitro-route%0A', '/_nuxt/nitro-route%0A%3Fx', '/_nuxt/nitro-route%09',
    '/_nuxt/nitro-route%3F%00', '/_nuxt/nitro-route%3F%3F%0A', '/_nuxt/nitro-route%23%0Ax', '/_nuxt/nitro-get-route%3F%0Ax', '/_nuxt/nitro-dev-proxy%0A', '/_nuxt/nitro-dev-proxy%3F%0Ax',
    '/_nuxt/nitro-dev-proxy/%0Achild', '/_nuxt/nitro-route%3F%0A?y=1', '/_nuxt/nitro-route%253F%0Ax', '/_nuxt/nitro-route%5Cx', '/_nuxt/nitro-route/%2E%2E/nitro-route', '/_nuxt/x/../nitro-route',
    '/_nuxt/nitro-route%3B%0A', '/_nuxt/nitro-route%3F%C2%85x',
    '/_nuxt/files/anything', '/_nuxt/files/x.json', '/_nuxt/digits/ab', '/_nuxt/digits/12',
    '/_nuxt/redirected', '/_nuxt/%72edirected', '/_nuxt/proxied', '/_nuxt/%70roxied',
    '/_nuxt/builds/latest.json', '/_nuxt/builds/missing.json', '/_nuxt/public-assets/public.svg', '/_nuxt/public-assets/%70ublic.svg', '/_nuxt/public-assets/missing.svg',
    '/_nuxt/missing-asset.js',
  ]

  it('sets a CORS header only on the missing asset response for any of the listed paths vite passes on', async () => {
    const mismatched: string[] = []
    for (const path of passedOnPaths) {
      const res = await fetch(path, { headers: { origin }, redirect: 'manual' })
      const body = await res.text()
      const isMissingAsset = res.status === 404 && body === 'Not Found' && res.headers.get('content-type') === 'text/plain;charset=UTF-8'
      if (!!res.headers.get('access-control-allow-origin') !== isMissingAsset) {
        mismatched.push(path)
      }
    }

    expect(mismatched).toEqual([])
  })

  it('sets a CORS header on the response for a missing asset under the vite base', async () => {
    const res = await fetch('/_nuxt/missing-asset.js', { headers: { origin } })

    expect(res.status).toBe(404)
    expect(res.headers.get('access-control-allow-origin')).toBe(origin)
    expect(res.headers.get('x-nuxt-dev-assets-404')).toBeNull()
  })
})
