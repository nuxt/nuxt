import { describe, expect, it } from 'vitest'
import { $fetch, fetch } from '@nuxt/test-utils/e2e'

import { isDev, runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

const runs = isDev && runsOncePerEnvInMatrix

await setupFixture('build-assets-dir-collision', runs)

describe.skipIf(!runs)('dev server with a `buildAssetsDir` named like a source directory (#24035)', () => {
  it('renders without crashing on SSR', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('data-testid="hello"')
    expect(html).toContain('hello world')
  })

  it('serves the stylesheet that collides with the build assets dir', async () => {
    const html = await $fetch<string>('/')
    const href = html.match(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/)?.[1]
    expect(href).toBeTruthy()

    const res = await fetch(href!)
    expect(res.status).toBe(200)
    await expect(res.text()).resolves.toContain('rebeccapurple')
  })

  it('serves vite routes under the build assets dir', async () => {
    const res = await fetch('/abc/@vite/client')
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/(text|application)\/javascript/)
    await res.arrayBuffer()
  })
})

describe.skipIf(!runs)('dev server requests under `buildAssetsDir` that vite does not serve (#31514)', () => {
  it.each([
    '/abc/',
    '/abc/foo',
    '/abc/missing.js',
  ])('responds with a plain 404 for %s rather than rendering the app', async (path) => {
    const res = await fetch(path, { headers: { 'sec-fetch-dest': 'document', 'accept': 'text/html' } })
    expect(res.status, path).toBe(404)
    await expect(res.text(), path).resolves.toBe('Not Found')
  })

  it('serves server routes under the build assets dir', async () => {
    await expect($fetch('/abc/data')).resolves.toEqual({ served: true })
  })

  it('responds with a plain 404 for a missing asset requested as a module', async () => {
    const res = await fetch('/abc/missing.js')
    expect(res.status).toBe(404)
    await expect(res.text()).resolves.toBe('Not Found')
  })
})
