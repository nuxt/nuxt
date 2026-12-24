/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { beforeAll, describe, expect, it } from 'vitest'
import { stringify } from 'devalue'
import { isReactive, reactive } from 'vue'

import { useNuxtApp } from '#app/nuxt'
import { parsePayload } from '#app/composables/payload'
import revivePlugin from '#app/plugins/revive-payload.client'
import { reducers } from '#app/plugins/revive-payload.server'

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

  it('revives a reactive tree whose children hold their parent', async () => {
    const tree = reactive({ name: 'root', children: [] as Array<{ name: string, parent: unknown }> })
    tree.children.push({ name: 'child', parent: tree })

    const revived = await parsePayload(stringify({ tree }, Object.fromEntries(reducers)))
    expect(isReactive(revived.tree)).toBe(true)
    expect(revived.tree.children[0].name).toBe('child')
    expect(revived.tree.children[0].parent).toBe(revived.tree)
  })
})
