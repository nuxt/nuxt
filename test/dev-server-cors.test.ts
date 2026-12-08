import { describe, expect, it } from 'vitest'
import { fetch } from '@nuxt/test-utils/e2e'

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
    ],
    nitro: { devProxy: { '/_nuxt/nitro-dev-proxy': 'http://127.0.0.1:9', '/__open-in-editor': 'http://127.0.0.1:9' } },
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
    const res = await fetch(viteRoute, { headers: { origin: 'http://127.0.0.1:5173' } })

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

  it('does not set a CORS header on a HEAD request to a GET-only nitro route', async () => {
    const res = await fetch('/_nuxt/nitro-get-route', { method: 'HEAD', headers: { origin } })

    // a HEAD request to a GET-only route is a 404 under nitropack
    expect(res.status).toBe(isNitropack ? 404 : 200)
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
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
})
