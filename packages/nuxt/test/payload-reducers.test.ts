import { stringify } from 'devalue'
import { computed, reactive, readonly, ref, shallowReactive, shallowReadonly, shallowRef } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { createError } from '#app/composables/error'
import plugin, { reducers } from '#app/plugins/revive-payload.server'

const registered: Record<string, (data: any) => any> = {}

await plugin.setup!({ ssrContext: { '~payloadReducers': registered } } as any)

const shared = { shared: true }

describe('payload reducers', () => {
  it.each<[string, () => unknown]>([
    ['refs', () => [ref('a'), ref({ nested: ref(1) }), computed(() => 'b')]],
    ['shallow refs', () => [shallowRef('a'), shallowRef(shared), shared]],
    ['empty refs', () => [ref(), ref(null), ref(0), ref(''), ref(0n), shallowRef(), shallowRef(false)]],
    ['reactive objects', () => [reactive({ a: { b: 1 } }), reactive([1, 2]), reactive(new Map([['a', 1]])), shallowReactive({ a: shared })]],
    ['readonly objects', () => [readonly(reactive({ a: 1 })), shallowReadonly(shallowReactive({ a: 1 })), readonly(ref(1))]],
    ['errors', () => [createError({ status: 404, statusText: 'Not Found', data: shared, fatal: true }), shared]],
    ['islands', () => [{ __nuxt_island: { key: 'Island_1', result: shared } }, { __nuxt_island: { key: '../invalid' } }, shared]],
    ['the same value repeated', () => { const value = ref(1); return [value, value, 'x', value] }],
    ['plain values', () => ['a', 'b', 1, true, null, undefined, new Date(0), new Set(['a']), Object.assign(Object.create(null), shared)]],
  ])('reduce %s as each reducer does on its own', (_name, create) => {
    expect(Object.keys(registered)).toEqual(reducers.map(([name]) => name))
    const value = create()
    expect(stringify(value, registered)).toBe(stringify(value, Object.fromEntries(reducers)))
  })

  it('should check each object once for all reducers', () => {
    const isRef = vi.fn(() => false)
    stringify(Object.defineProperty({ a: 1 }, '__v_isRef', { get: isRef }), registered)
    expect(isRef).toHaveBeenCalledOnce()
  })
})
