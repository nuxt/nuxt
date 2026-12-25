import { describe, expect, it, vi } from 'vitest'

import { withDiagnosticsAsync } from '../capture-console.ts'
import { createEvent, inlinePayload, payloadError, render } from './harness'

vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_RUNTIME_PAYLOAD_EXTRACTION: true,
  NUXT_SSR_STREAMING: true,
}))

describe('payload types', () => {
  it('writes a regular expression as its source and flags, for the reviver in Nuxt', async () => {
    const { html } = await render('/regexp')
    const payload = inlinePayload(html, { RegExp: data => ({ reduced: data }) })
    expect(payload!.data.patterns).toEqual([
      { reduced: ['a\\/b', 'gi'] },
      { reduced: ['<\\/script>', ''] },
      { reduced: ['["\'`]', 'u'] },
    ])
  })

  it('gives a regular expression to custom reducers first', async () => {
    const { html } = await render('/custom-regexp')
    const payload = inlinePayload(html, { Pattern: data => ({ custom: data }), RegExp: data => ({ reduced: data }) })
    expect(payload!.data.patterns).toEqual([{ custom: ['a', 'custom'] }, { reduced: ['b', ''] }])
  })

  it('names the key of a sparse array in the document payload', async () => {
    const { response, captureError } = await withDiagnosticsAsync(() => render('/sparse-array'), 'NUXT_E8025')
    expect(response.status).toBe(500)
    expect(captureError).toHaveBeenCalledWith(expect.objectContaining({
      message: 'The payload for `/sparse-array` contains a sparse array in `data["sparse"]`, which cannot be sent to the client.',
    }), expect.anything())
  })

  it('sends the error to the browser when a streamed payload contains a sparse array', async () => {
    const event = createEvent('/sparse-array', { headers: { 'user-agent': 'Mozilla/5.0' } })
    const { html } = await withDiagnosticsAsync(() => render('/sparse-array', { getRouteRules: () => ({ ssr: true, streaming: true }) }, event), ['NUXT_E8025', 'NUXT_E8025'])
    expect(payloadError(html)).toMatchObject({ status: 500 })
    expect(inlinePayload(html)).toMatchObject({ serverRendered: true, path: '/sparse-array' })
  })

  it('names the key of a sparse array in an extracted payload', async () => {
    const getRouteRules = () => ({ ssr: true, isr: 60 })
    await withDiagnosticsAsync(() => expect(render('/sparse-array/_payload.json', { getRouteRules, matchRouteRules: getRouteRules })).rejects.toMatchObject({
      message: expect.stringContaining('`data["sparse"]`'),
    }), 'NUXT_E8025')
  })
})
