import { describe, expect, it, vi } from 'vitest'
import { applyDefaults } from '../src/loader/apply-defaults.ts'

describe('applyDefaults behaviour', () => {
  it('applies primitives, nested objects, cloned arrays and `$default`', async () => {
    const defaultItems = ['a', 'b']
    const schema = {
      name: 'default',
      count: { $default: 42 },
      enabled: { $default: true },
      items: defaultItems,
      nested: {
        a: 1,
        b: { $default: 'two' },
      },
    }

    const input: Record<string, any> = {
      count: 0,
      enabled: false,
      nested: { a: 10 },
    }

    const result = await applyDefaults(schema, input)

    expect(result).toBe(input)
    expect(result).toStrictEqual({
      name: 'default',
      count: 0,
      enabled: false,
      items: ['a', 'b'],
      nested: { a: 10, b: 'two' },
    })

    result.items.push('c')
    expect(defaultItems).toEqual(['a', 'b'])
  })

  it('resolves `$resolve` with cached `get()` lookups across sibling and nested keys', async () => {
    const baseResolve = vi.fn((val: unknown) => typeof val === 'string' ? val : '/base')
    const schema = {
      derived: {
        $resolve: async (val: unknown, get: (key: string) => Promise<any>) => {
          return val ?? `${await get('base')}/${await get('nested.dir')}`
        },
      },
      base: {
        $resolve: baseResolve,
      },
      nested: {
        dir: {
          $default: 'app',
          $resolve: async (val: unknown, get: (key: string) => Promise<any>) => {
            return `${val}-${await get('base')}`
          },
        },
      },
      missingRef: {
        $resolve: async (_val: unknown, get: (key: string) => Promise<any>) => {
          return (await get('doesNotExist')) ?? 'fallback'
        },
      },
    }

    const input = { doesNotExist: 'kept' }

    const result = await applyDefaults(schema, input)

    expect(result).toStrictEqual({
      doesNotExist: 'kept',
      derived: '/base/app-/base',
      base: '/base',
      nested: { dir: 'app-/base' },
      missingRef: 'fallback',
    })
    expect(baseResolve).toHaveBeenCalledTimes(1)

    const customResult: Record<string, any> = await applyDefaults(schema, { base: '/custom' })
    expect(customResult.derived).toBe('/custom/app-/custom')
  })

  it('resolves children before running a parent `$resolve`', async () => {
    const schema = {
      group: {
        a: 1,
        b: { $default: 2 },
        $resolve: (val: Record<string, number>) => ({ ...val, sum: val.a! + val.b! }),
      },
    }

    const result = await applyDefaults(schema, { group: { a: 10 } })

    expect(result).toStrictEqual({ group: { a: 10, b: 2, sum: 12 } })
  })

  it('matches `$schema.type` handling when `$resolve` returns `undefined`', async () => {
    const schema = {
      typedString: {
        $schema: { type: 'string' },
        $resolve: () => undefined,
      },
      typedObject: {
        $schema: { type: 'object' },
        $resolve: () => undefined,
      },
      typedAny: {
        $schema: { type: 'any' },
        $resolve: () => undefined,
      },
      plainNode: {
        $resolve: () => undefined,
      },
    }

    const result = await applyDefaults(schema, {})

    expect(result).toStrictEqual({
      typedString: undefined,
      typedObject: {},
      typedAny: {},
      plainNode: {},
    })
  })

  it('preserves defaults from `$schema.properties`', async () => {
    const schema = {
      group: {
        $schema: {
          type: 'object',
          properties: {
            label: { type: 'string', default: 'legacy' },
            optional: { type: 'number' },
          },
        },
      },
    }

    const result = await applyDefaults(schema, {})

    expect(result).toStrictEqual({ group: { label: 'legacy' } })
  })

  it('handles explicit `undefined`, `null` and boolean overrides on object nodes', async () => {
    const schema = {
      fromUndefined: { a: 1, b: 2 },
      disabled: { a: 1, b: 2 },
      nulled: { a: 1, b: 2 },
    }

    const input = { fromUndefined: undefined, disabled: false, nulled: null }

    const result = await applyDefaults(schema, input)

    expect(result).toStrictEqual({
      fromUndefined: { a: 1, b: 2 },
      disabled: false,
      nulled: null,
    })
  })

  it('does not loop on cyclic `get()` references', async () => {
    const schema = {
      a: {
        $resolve: async (_val: unknown, get: (key: string) => Promise<any>) => (await get('b')) ?? 'from-a',
      },
      b: {
        $resolve: async (_val: unknown, get: (key: string) => Promise<any>) => (await get('a')) ?? 'from-b',
      },
    }

    const result = await applyDefaults(schema, {})

    expect(result).toStrictEqual({ a: 'from-b', b: 'from-b' })
  })

  it('ignores prototype-polluting schema keys', async () => {
    const schema = JSON.parse('{"group":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"safe":1}}')

    const result = await applyDefaults(schema, {})

    expect(result).toStrictEqual({ group: { safe: 1 } })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})
