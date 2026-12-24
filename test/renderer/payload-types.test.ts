import { describe, expect, it } from 'vitest'

import { inlinePayload, render } from './harness'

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
})
