/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { beforeAll, describe, expect, it } from 'vitest'
import { stringify } from 'devalue'

import { useNuxtApp } from '#app/nuxt'
import { parsePayload } from '#app/composables/payload'
import revivePlugin from '#app/plugins/revive-payload.client'

beforeAll(async () => {
  const nuxtApp = useNuxtApp()
  await nuxtApp.runWithContext(() => revivePlugin.setup!(nuxtApp))
})

describe('payload revivers', () => {
  it.each([/a/, /a\/b/gi, /<\/script>/, /["'`]\\/u, /[\p{L}--[a-z]]/v])('revives %s from its source and flags', async (pattern) => {
    const payload = stringify({ pattern }, { RegExp: (data: unknown) => data instanceof RegExp && [data.source, data.flags] })
    const { pattern: revived } = await parsePayload(payload)
    expect(revived).toBeInstanceOf(RegExp)
    expect(revived).toEqual(pattern)
  })
})
