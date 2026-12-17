import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'devalue'

import { render } from './harness'

vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_PRERENDER_ERROR_PAGES: [404],
}))

function payloadOf (html: string) {
  return parse(html.match(/id="__NUXT_DATA__"[^>]*>(.*?)<\/script>/s)![1]!)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('a prerendered error page', () => {
  it('renders the static error page the build writes out', async () => {
    vi.stubGlobal('__TEST_PRERENDER__', true)

    const { html } = await render('/404.html')

    expect(html).toContain('<div id="error-page">')
    expect(html).toContain('<h1>404</h1>')
  })

  it('keeps the prerender timestamp in the payload', async () => {
    vi.stubGlobal('__TEST_PRERENDER__', true)

    const { html } = await render('/404.html')
    const payload = payloadOf(html)

    expect(payload.error).toMatchObject({ status: 404, statusCode: 404, statusText: 'Page Not Found', statusMessage: 'Page Not Found' })
    expect(payload.prerenderedAt).toEqual(expect.any(Number))
  })
})
