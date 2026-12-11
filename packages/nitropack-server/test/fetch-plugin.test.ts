import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NitroApp } from 'nitropack/types'

vi.mock('#internal/nuxt/runtime-config-schema', () => ({ buildTimeValues: { 'app.baseURL': '/app/' } }))
vi.mock('../src/runtime/runtime-config', () => ({ useRuntimeConfig: () => ({ app: { baseURL: '/app/' } }) }))

const { default: fetchPlugin } = await import('../src/runtime/plugins/fetch.ts')

const original = globalThis.$fetch

function install () {
  const requests: Array<{ input: string, context?: unknown }> = []
  const localFetch = (input: string, init?: { context?: unknown }) => {
    requests.push({ input, context: init?.context })
    return Promise.resolve(Response.json({}))
  }
  fetchPlugin({ localFetch } as unknown as NitroApp)
  return requests
}

afterEach(() => {
  globalThis.$fetch = original
})

describe('server $fetch plugin', () => {
  it('prefixes paths with the served base URL', async () => {
    const requests = install()
    await globalThis.$fetch('/api/hello')
    await globalThis.$fetch('/app/api/hello')
    await globalThis.$fetch('/application/hello')

    expect(requests.map(r => r.input)).toEqual(['/app/api/hello', '/app/api/hello', '/app/application/hello'])
  })

  it('leaves absolute URLs unprefixed', async () => {
    const requests = install()
    await globalThis.$fetch('https://example.com/api')
    await globalThis.$fetch('//example.com/api')

    expect(requests.map(r => r.input)).toEqual(['https://example.com/api', '//example.com/api'])
  })

  it('uses a base URL passed with the request instead of the served one', async () => {
    const requests = install()
    await globalThis.$fetch('/api', { baseURL: '/other/' })
    await globalThis.$fetch('/api', { baseURL: 'https://example.com' })
    await globalThis.$fetch('/api', { baseURL: '' })

    expect(requests.map(r => r.input)).toEqual(['/other/api', 'https://example.com/api', '/api'])
  })

  it('keeps the served base URL and forwards the context through `create`', async () => {
    const requests = install()
    const base = globalThis.$fetch as unknown as { create: (defaults: object, options: object) => typeof globalThis.$fetch, native: (...args: unknown[]) => Promise<Response> }
    const requestFetch = base.create({}, { fetch: (request: string, options: RequestInit) => base.native(request, options, { marker: 'forwarded' }) })
    await requestFetch('/api/hello')
    await requestFetch('https://example.com/api')

    expect(requests).toEqual([
      { input: '/app/api/hello', context: { marker: 'forwarded' } },
      { input: 'https://example.com/api', context: { marker: 'forwarded' } },
    ])
  })
})
