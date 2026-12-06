import { describe, expect, it, vi } from 'vitest'
import { applyDefaults as untypedApplyDefaults } from 'untyped'
import { NuxtConfigSchema as NuxtConfigSchemaV3 } from '@nuxt/schema-v3'
import { NuxtConfigSchema as NuxtConfigSchemaV4 } from '@nuxt/schema-v4'
import { applyDefaults } from '../src/loader/apply-defaults.ts'

const LAYER_SCHEMA_KEYS = ['srcDir', 'rootDir', 'serverDir', 'dir', 'future']

function normalizeForComparison (value: unknown): unknown {
  if (typeof value === 'function') {
    return { __fn: value.toString() }
  }
  if (value instanceof RegExp) {
    return { __regexp: value.toString() }
  }
  if (Array.isArray(value)) {
    return value.map(normalizeForComparison)
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>)) {
      const entry = (value as Record<string, unknown>)[key]
      out[key] = key === 'buildId' && typeof entry === 'string'
        ? '<buildId>'
        : normalizeForComparison(entry)
    }
    return out
  }
  return value
}

function createLayerSchema (schema: Record<string, any>): Record<string, any> {
  const layerSchema: Record<string, any> = Object.create(null)
  for (const key of LAYER_SCHEMA_KEYS) {
    if (key in schema) {
      layerSchema[key] = schema[key]
    }
  }
  return layerSchema
}

const configFixtures: Array<[string, () => Record<string, any>]> = [
  ['empty', () => ({})],
  ['rootDir only', () => ({ rootDir: '/tmp/nuxt-apply-defaults-fixture' })],
  ['srcDir, ssr and dev', () => ({ rootDir: '/tmp/nuxt-apply-defaults-fixture', srcDir: 'src', ssr: false, dev: true })],
  ['app, modules and runtimeConfig', () => ({
    rootDir: '/tmp/nuxt-apply-defaults-fixture',
    app: { baseURL: '/docs/', head: { title: 'Test' } },
    modules: ['@nuxt/ui'],
    runtimeConfig: { secret: 'x', public: { api: '/api' } },
  })],
  ['compatibilityVersion 4 with experimental and vite', () => ({
    rootDir: '/tmp/nuxt-apply-defaults-fixture',
    future: { compatibilityVersion: 4 },
    experimental: { payloadExtraction: false },
    vite: { server: { allowedHosts: ['example.com'] } },
  })],
  ['compatibilityVersion 3 with buildDir, alias and nitro', () => ({
    rootDir: '/tmp/nuxt-apply-defaults-fixture',
    future: { compatibilityVersion: 3 },
    buildDir: '.custom-nuxt',
    alias: { '#custom': '/tmp/custom' },
    nitro: { preset: 'node-server' },
  })],
  ['serverDir, dir, typescript and sourcemap', () => ({
    rootDir: '/tmp/nuxt-apply-defaults-fixture',
    serverDir: 'srv',
    dir: { pages: 'views', public: 'static' },
    typescript: { strict: false },
    sourcemap: { server: true, client: false },
  })],
]

describe('applyDefaults parity with `untyped`', () => {
  describe.each([
    ['@nuxt/schema@3.21.11', NuxtConfigSchemaV3 as Record<string, any>],
    ['@nuxt/schema@4.7.1', NuxtConfigSchemaV4 as Record<string, any>],
  ])('%s', (_label, schema) => {
    it.each(configFixtures)('matches `untyped` for full schema (%s)', async (_name, makeConfig) => {
      const localInput = makeConfig()
      const untypedInput = makeConfig()

      const localResult = await applyDefaults(schema, localInput)
      const untypedResult = await untypedApplyDefaults(schema, untypedInput)

      expect(localResult).toBe(localInput)
      expect(normalizeForComparison(localResult)).toStrictEqual(normalizeForComparison(untypedResult))
    })

    it.each(configFixtures)('matches `untyped` for layer schema subset (%s)', async (_name, makeConfig) => {
      const layerSchema = createLayerSchema(schema)
      const localInput = makeConfig()
      const untypedInput = makeConfig()

      const localResult = await applyDefaults(layerSchema, localInput)
      const untypedResult = await untypedApplyDefaults(layerSchema, untypedInput)

      expect(localResult).toBe(localInput)
      expect(normalizeForComparison(localResult)).toStrictEqual(normalizeForComparison(untypedResult))
    })
  })
})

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
    const untypedInput = structuredClone(input)

    const result = await applyDefaults(schema, input)
    const expected = await untypedApplyDefaults(schema, untypedInput)

    expect(result).toBe(input)
    expect(result).toStrictEqual(expected)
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
    const untypedInput = { doesNotExist: 'kept' }

    const result = await applyDefaults(schema, input)
    const expected = await untypedApplyDefaults(schema, untypedInput)

    expect(result).toStrictEqual(expected)
    expect(result).toStrictEqual({
      doesNotExist: 'kept',
      derived: '/base/app-/base',
      base: '/base',
      nested: { dir: 'app-/base' },
      missingRef: 'fallback',
    })
    expect(baseResolve).toHaveBeenCalledTimes(2)

    const customResult: Record<string, any> = await applyDefaults(schema, { base: '/custom' })
    const customExpected = await untypedApplyDefaults(schema, { base: '/custom' })
    expect(customResult).toStrictEqual(customExpected)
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
    const expected = await untypedApplyDefaults(schema, { group: { a: 10 } })

    expect(result).toStrictEqual(expected)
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
      untypedNode: {
        $resolve: () => undefined,
      },
    }

    const result = await applyDefaults(schema, {})
    const expected = await untypedApplyDefaults(schema, {})

    expect(result).toStrictEqual(expected)
    expect(result).toStrictEqual({
      typedString: undefined,
      typedObject: {},
      typedAny: {},
      untypedNode: {},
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
    const expected = await untypedApplyDefaults(schema, {})

    expect(result).toStrictEqual(expected)
    expect(result).toStrictEqual({ group: { label: 'legacy' } })
  })

  it('handles explicit `undefined`, `null` and boolean overrides on object nodes', async () => {
    const schema = {
      fromUndefined: { a: 1, b: 2 },
      disabled: { a: 1, b: 2 },
      nulled: { a: 1, b: 2 },
    }

    const input = { fromUndefined: undefined, disabled: false, nulled: null }
    const untypedInput = { fromUndefined: undefined, disabled: false, nulled: null }

    const result = await applyDefaults(schema, input)
    const expected = await untypedApplyDefaults(schema, untypedInput)

    expect(result).toStrictEqual(expected)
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
    const expected = await untypedApplyDefaults(schema, {})

    expect(result).toStrictEqual(expected)
  })

  it('ignores prototype-polluting schema keys', async () => {
    const schema = JSON.parse('{"group":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"safe":1}}')

    const result = await applyDefaults(schema, {})
    const expected = await untypedApplyDefaults(schema, {})

    expect(result).toStrictEqual(expected)
    expect(result).toStrictEqual({ group: { safe: 1 } })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})
