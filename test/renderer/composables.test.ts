import { afterEach, describe, expect, it, vi } from 'vitest'

import { withDiagnosticsAsync } from '../capture-console.ts'
import { render } from './harness'

describe('server composables', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['cancel', 'defer'] as const)('makes one request for call sites that share a `useFetch` key (`dedupe: \'%s\'`)', async (dedupe) => {
    const items = new Response('[1,2,3]', { headers: { 'content-type': 'application/json' } })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(items.clone()))

    const { response, html } = await render(`/shared-fetch-key${dedupe === 'defer' ? '-defer' : ''}`)

    expect(response.status).toBe(200)
    expect(fetch).toHaveBeenCalledOnce()
    expect(html).toContain('shared-fetch-first">success:3:<')
    expect(html).toContain('shared-fetch-second">success:3:<')
    expect(html).toContain('shared-fetch-third">success:3:<')
  })

  it.each(['cancel', 'defer'] as const)('shares a failed `useFetch` with every call site that uses the key (`dedupe: \'%s\'`)', async (dedupe) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response('missing', { status: 404 })))

    const { html } = await render(`/shared-fetch-key${dedupe === 'defer' ? '-defer' : ''}`)

    expect(fetch).toHaveBeenCalledOnce()
    expect(html).toContain('shared-fetch-first">error::404<')
    expect(html).toContain('shared-fetch-second">error::404<')
    expect(html).toContain('shared-fetch-third">error::404<')
  })

  it('fetches when `getCachedData` stops returning data for a key another call site already read', async () => {
    const items = new Response('{"hits":1,"data":42}', { headers: { 'content-type': 'application/json' } })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(items.clone()))

    const { html } = await render('/shared-fetch-key-cache-miss')

    expect(fetch).toHaveBeenCalledOnce()
    expect(html).toContain('shared-cache-first">success:1:42<')
    expect(html).toContain('shared-cache-second">success:1:42<')
  })

  it('fetches when a `static.data` entry for a shared key is evicted', async () => {
    const items = new Response('{"hits":1,"data":42}', { headers: { 'content-type': 'application/json' } })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(items.clone()))

    const { html } = await render('/shared-fetch-key-static-miss')

    expect(fetch).toHaveBeenCalledOnce()
    expect(html).toContain('shared-static-first">success:1:42<')
    expect(html).toContain('shared-static-second">success:1:42<')
  })

  it('reports a `useFetch` request that fails without a response', async () => {
    const failure = new TypeError('fetch failed')
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(failure)

    const { response, html, captureError } = await render('/failing-fetch')

    expect(response.headers.get('x-fetch-error')).toBe('500')
    expect(html).not.toContain('fetch failed')
    expect(captureError).toHaveBeenCalledOnce()
    expect(captureError.mock.calls[0]![0]).toMatchObject({ name: 'FetchError', cause: failure })
    expect(captureError.mock.calls[0]![1]).toMatchObject({ tags: ['async-data'] })
  })

  it('does not report a `useFetch` request answered with an error status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('missing', { status: 404 }))

    const { response, captureError } = await render('/failing-fetch')

    expect(response.headers.get('x-fetch-error')).toBe('404')
    expect(captureError).not.toHaveBeenCalled()
  })

  it('does not report a masked `useAsyncData` error that carries a status', async () => {
    const { response, captureError } = await render('/thrown-status')

    expect(response.headers.get('x-async-data-error')).toBe('500')
    expect(captureError).not.toHaveBeenCalled()
  })

  it('reads back a response header written with `useResponseHeader`', async () => {
    const { response } = await render('/response-header')

    expect(response.headers.get('x-written')).toBe('written')
    expect(response.headers.get('x-read-back')).toBe('null -> written')
  })

  it('reports a cookie that cannot be serialized', async () => {
    const { response, captureError } = await withDiagnosticsAsync(() => render('/invalid-cookie'), 'NUXT_E7011')

    expect(response.status).toBe(500)
    expect(response.headers.getSetCookie()).toEqual([])
    expect(captureError.mock.calls[0]![0]).toMatchObject({
      code: 'NUXT_E7011',
      cause: expect.any(TypeError),
    })
  })
})
