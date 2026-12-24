import { afterAll, describe, expect, it, vi } from 'vitest'
import { parse, stringify } from 'devalue'

import { captureConsole } from '../../../test/capture-console.ts'

const { reducers } = vi.hoisted(() => {
  Object.assign(globalThis, { __TEST_SERVER__: true, __TEST_DEV__: true })
  return { reducers: Object.create(null) as Record<string, (data: any) => any> }
})

vi.mock('#app/nuxt', () => ({
  useNuxtApp: () => ({ ssrContext: { '~payloadReducers': reducers } }),
}))

const { definePayloadReducer } = await import('#app/composables/payload')

afterAll(() => {
  Reflect.deleteProperty(globalThis, '__TEST_SERVER__')
  Reflect.deleteProperty(globalThis, '__TEST_DEV__')
})

function reportedNames (names: string[]) {
  const logs = captureConsole()
  try {
    for (const name of names) { definePayloadReducer(name, () => false) }
    return logs.messages().map(message => /\[NUXT_E7013\] A payload reducer or reviver is named `([^`]+)`/.exec(message)?.[1] ?? message)
  } finally {
    logs.restore()
  }
}

describe('definePayloadReducer', () => {
  it('only passes objects and functions to a reducer', () => {
    const reduce = vi.fn((data: unknown) => typeof data === 'function' && 'reduced')
    definePayloadReducer('Custom', reduce)
    const fn = () => {}
    const array = [1]
    const values = ['text', 1, 1n, true, null, undefined, Symbol.iterator, array, fn]
    expect(values.map(value => reducers.Custom!(value))).toEqual(values.map(value => value === fn ? 'reduced' : false))
    expect(reduce.mock.calls).toEqual([[array], [fn]])
  })

  it('reserves the names of the types that devalue revives itself', () => {
    const view = [
      Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
      Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView,
    ].map((View: new (buffer: ArrayBuffer) => ArrayBufferView) => new View(new ArrayBuffer(8)))
    const values = [...view, 1n, new Date(0), new Map(), new Set(), Object(1), /a/, Object.create(null), new URL('http://localhost'), new URLSearchParams('a=1')]

    const revived = new Set<string>()
    const revivers = new Proxy({}, {
      getOwnPropertyDescriptor (_, name) {
        revived.add(String(name))
        return undefined
      },
    })
    parse(stringify(values), revivers)

    expect(revived.size).toBe(values.length + 1)
    expect(reportedNames([...revived])).toEqual([...revived])
  })

  it('reports a reserved name once, and no other name', () => {
    expect(reportedNames(['Temporal.Instant', 'Temporal.Instant', 'Float16Array', 'DateTime', 'toString'])).toEqual(['Temporal.Instant', 'Float16Array'])
  })
})
