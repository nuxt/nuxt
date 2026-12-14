import { describe, expect, it } from 'vitest'
import { $fetch, fetch } from '@nuxt/test-utils/e2e'

import { inlineErrorRendering, isBuilt, isDev, isNitropack, runsOncePerEnvInMatrix } from './matrix'
import { setupFixture } from './utils'

const runsWithInlineErrors = inlineErrorRendering && isBuilt

await setupFixture('static-routes', runsOncePerEnvInMatrix || runsWithInlineErrors)

describe.skipIf(!runsOncePerEnvInMatrix)('experimental.staticRoutes', () => {
  it('renders pages and links as usual', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('static-routes-index')
    expect(html).toContain('<a href="/users/42"')
    expect(await $fetch<string>('/users/42')).toContain('static-routes-user-42')
  })

  it('refuses to change the route table at runtime', async () => {
    const html = await $fetch<string>('/add-route')
    expect(html).toMatch(/e2014|staticRoutes/i)
    expect(html).not.toContain('>added<')
  })

  it('keeps in-component guards off the shared route records', async () => {
    for (let i = 0; i < 3; i++) {
      expect(await $fetch<string>('/guards')).toContain('shared-record-guards:0')
    }
  })

  it.skipIf(isDev)('responds with an early 404 for paths no page can match', async () => {
    const response = await fetch('/no/such/page')
    expect(response.status).toBe(404)
  })
})

describe.skipIf(isDev || !(runsOncePerEnvInMatrix || runsWithInlineErrors))('early 404 cache-control', () => {
  const isShared = (cacheControl: string | null) => !!cacheControl && /max-age|s-maxage/.test(cacheControl) && !/private|no-store|no-cache/.test(cacheControl)

  async function cacheControlFor (path: string) {
    const response = await fetch(path)
    expect(response.status).toBe(404)
    return response.headers.get('cache-control')
  }

  it.skipIf(isNitropack)('advertises the maxAge of the cache rule covering the path when the renderer sends the error page', async () => {
    expect(await cacheControlFor('/cached/missing')).toBe(inlineErrorRendering ? 'public, max-age=60' : 'no-cache')
  })

  it('does not advertise shared caching when the error page marks the response private', async () => {
    expect(await cacheControlFor('/cached/session/missing')).not.toSatisfy(isShared)
  })

  it('does not advertise shared caching for a payload server middleware marks private', async () => {
    const cacheControl = await cacheControlFor('/cached/private/missing/_payload.json')
    if (isNitropack) {
      expect(cacheControl).not.toSatisfy(isShared)
    } else {
      expect(cacheControl).toBe('private, no-store')
    }
  })

  it.skipIf(isNitropack)('does not advertise shared caching for a page server middleware marks private', async () => {
    expect(await cacheControlFor('/cached/private/missing')).toBe('private, no-store')
  })

  it('does not advertise shared caching under a cache rule that varies by request header', async () => {
    expect(await cacheControlFor('/varied/missing')).not.toSatisfy(isShared)
  })
})
