import { describe, expect, it, vi } from 'vitest'

import { withDiagnosticsAsync } from '../capture-console.ts'
import { inlinePayload, render } from './harness'

vi.mock('nuxt/internal/renderer-config', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  NUXT_RUNTIME_PAYLOAD_EXTRACTION: true,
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

  it('names the key of a sparse array in the document payload', async () => {
    const { response, captureError } = await withDiagnosticsAsync(() => render('/sparse-array'), 'NUXT_E8025')
    expect(response.status).toBe(500)
    expect(captureError).toHaveBeenCalledWith(expect.objectContaining({
      message: 'The payload for `/sparse-array` contains a sparse array in `data["sparse"]`, which cannot be sent to the client.',
    }), expect.anything())
  })

  it('names the key of a sparse array in an extracted payload', async () => {
    const getRouteRules = () => ({ ssr: true, isr: 60 })
    await withDiagnosticsAsync(() => expect(render('/sparse-array/_payload.json', { getRouteRules, matchRouteRules: getRouteRules })).rejects.toMatchObject({
      message: expect.stringContaining('`data["sparse"]`'),
    }), 'NUXT_E8025')
  })
})
