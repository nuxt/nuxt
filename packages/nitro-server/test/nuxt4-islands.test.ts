import { describe, expect, it } from 'vitest'
import type { NuxtSSRContext } from '#app/types'

import { createIslandContext, getIslandResponseFields } from '../src/runtime/host/nuxt4.ts'

describe('nuxt 4 island response', () => {
  it('records slots and client components on the island context', () => {
    const islandContext = createIslandContext({ name: 'Foo', url: '/' })
    expect(islandContext).toEqual({ name: 'Foo', url: '/', slots: {}, components: {} })
    expect(getIslandResponseFields({ islandContext } as unknown as NuxtSSRContext, undefined)).toEqual({})

    islandContext.slots.default = { props: [{ count: 1 }] }
    expect(getIslandResponseFields({
      islandContext,
      teleports: { 'island-fallback=default': '<p>fallback</p>' },
    } as unknown as NuxtSSRContext, undefined)).toEqual({ slots: { default: { props: [{ count: 1 }], fallback: '<p>fallback</p>' } } })
  })

  it('falls back to the client teleport keyed by component uid, not a slot with the same name', () => {
    const response = getClientComponents({
      islandContext: { components: { Counter: { props: {} } }, slots: {} },
      teleports: {
        'uid=v-0-1;slot=Counter': '<p>slot</p>',
        'uid=v-0-1;client=Counter': '<!--teleport start anchor--><p>client</p>',
      },
    } as unknown as NuxtSSRContext)

    expect(response?.Counter?.html).toBe('<p>client</p>')
  })

  it('prefers the teleport keyed by component uid and strips teleport anchors', () => {
    const response = getClientComponents({
      islandContext: { components: { A: { props: {} }, B: { props: {} }, C: { props: {} } }, slots: {} },
      teleports: {
        'A': '<!--teleport start anchor--><p>direct</p>',
        'uid=v-0-1;client=A': '<p>keyed</p>',
        'B': '<!--teleport start anchor-->',
        'uid=v-0-1;client=B': '<!--teleport start anchor--><p>first</p>',
        'uid=v-0-2;client=B': '<p>second</p>',
      },
    } as unknown as NuxtSSRContext)

    expect(response?.A?.html).toBe('<p>direct</p>')
    expect(response?.B?.html).toBe('<p>first</p>')
    expect(response?.C?.html).toBe('')
  })

  it('gives each component only its own slot teleports', () => {
    const response = getClientComponents({
      islandContext: { components: { A: { props: {} }, B: { props: {} }, C: { props: {} } }, slots: {} },
      teleports: {
        'island-slot=A;default': '<p>a default</p>',
        'island-slot=B;default': '<p>b default</p>',
        'island-slot=A;footer': '<p>a footer</p>',
        'island-slot=A;': '<p>nameless</p>',
        'uid=v-0-1;slot=A': '<p>island slot</p>',
      },
    } as unknown as NuxtSSRContext)

    expect(response?.A?.slots).toEqual({ default: '<p>a default</p>', footer: '<p>a footer</p>' })
    expect(response?.B?.slots).toEqual({ default: '<p>b default</p>' })
    expect(response?.C?.slots).toEqual({})
  })
})

function getClientComponents (ssrContext: NuxtSSRContext) {
  return getIslandResponseFields(ssrContext, undefined).components
}
