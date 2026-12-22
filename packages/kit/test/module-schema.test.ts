import { rm } from 'node:fs/promises'
import type { InferInput, InferOutput, ModuleOptions, Nuxt, NuxtModule, StandardJSONSchema, StandardSchema, StandardSchemaWithJSONSchema } from '@nuxt/schema'
import { afterAll, afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { join } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { z } from 'zod'
import * as v from 'valibot'
import { toStandardJsonSchema } from '@valibot/to-json-schema'
import { type } from 'arktype'

import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
import { kitDiagnostics } from '../src/diagnostics/kit-api.ts'
import { defineNuxtModule, loadNuxt } from '../src/index.ts'
import { writeFiles } from './utils.ts'

function fakeNuxt (options: Record<string, unknown> = {}) {
  return { options } as unknown as Nuxt
}

const schemas = {
  zod: z.object({
    enabled: z.boolean().default(true),
    timeout: z.coerce.number().default(1000),
    mode: z.enum(['a', 'b']).default('a'),
  }),
  valibot: v.object({
    enabled: v.optional(v.boolean(), true),
    timeout: v.optional(v.pipe(v.union([v.number(), v.string()]), v.transform(Number), v.number()), 1000),
    mode: v.optional(v.picklist(['a', 'b']), 'a'),
  }),
  arktype: type({
    enabled: 'boolean = true',
    timeout: type('number | string.numeric.parse').default(1000),
    mode: '"a" | "b" = "a"',
  }),
}

describe('defineNuxtModule with a Standard Schema', () => {
  describe.each(Object.entries(schemas))('%s', (_, schema) => {
    const module = defineNuxtModule({
      meta: { name: 'schema-module', configKey: 'schemaModule' },
      schema,
      defaults: { timeout: 50 },
    })

    it('applies schema defaults to missing options', async () => {
      await expect(module.getOptions!(undefined, fakeNuxt({ schemaModule: { timeout: 50 } }))).resolves.toMatchObject({ enabled: true, timeout: 50, mode: 'a' })
    })

    it('prefers inline options, then `nuxt.config`, then `defaults`, then the schema', async () => {
      await expect(module.getOptions!(undefined, fakeNuxt())).resolves.toMatchObject({ enabled: true, timeout: 50, mode: 'a' })
      await expect(module.getOptions!(undefined, fakeNuxt({ schemaModule: { timeout: 20 } }))).resolves.toMatchObject({ enabled: true, timeout: 20, mode: 'a' })
      await expect(module.getOptions!({ timeout: 10 }, fakeNuxt({ schemaModule: { timeout: 20, mode: 'b' } }))).resolves.toMatchObject({ enabled: true, timeout: 10, mode: 'b' })
    })

    it('returns the output of the schema', async () => {
      await expect(module.getOptions!(undefined, fakeNuxt({ schemaModule: { timeout: '20' } }))).resolves.toMatchObject({ timeout: 20 })
    })

    it('throws a diagnostic listing every issue', async () => {
      await withDiagnosticsAsync(async () => {
        const error = await module.getOptions!(undefined, fakeNuxt({ schemaModule: { enabled: 'yes', mode: 'c' } })).catch(error => error)
        expect(error).toBeInstanceOf(Error)
        expect(error.code).toBe('NUXT_B8026')
        expect(error.message).toContain('The options for module `schema-module` do not match its schema:')
        expect(error.message).toMatch(/\n {2}- `enabled`: .+/)
        expect(error.message).toMatch(/\n {2}- `mode`: .+/)
        expect(error.fix).toContain('Update `schemaModule` in `nuxt.config`')
      }, 'NUXT_B8026')
    })
  })

  it('removes unknown keys with Zod and Valibot objects, and keeps them with ArkType', async () => {
    const options = { schemaModule: { extra: 1 } }
    const resolve = (schema: typeof schemas[keyof typeof schemas]) => defineNuxtModule({ meta: { configKey: 'schemaModule' }, schema }).getOptions!(undefined, fakeNuxt(options))
    await expect(resolve(schemas.zod)).resolves.not.toHaveProperty('extra')
    await expect(resolve(schemas.valibot)).resolves.not.toHaveProperty('extra')
    await expect(resolve(schemas.arktype)).resolves.toHaveProperty('extra', 1)
  })

  it('reports nested paths and issues without a path', async () => {
    await withDiagnosticsAsync(async () => {
      const module = defineNuxtModule({
        meta: { name: 'nested-module' },
        schema: z.object({ nested: z.object({ items: z.array(z.string()) }) }).refine(() => false, 'is never valid'),
      })
      const error = await module.getOptions!({ nested: { items: ['a', 1 as any] } }, fakeNuxt()).catch(error => error)
      expect(error.message).toContain('- `nested.items.1`: ')
      const root = await module.getOptions!({ nested: { items: [] } }, fakeNuxt()).catch(error => error)
      expect(root.message).toContain('- is never valid')
      expect(root.fix).toContain('Update `nested-module` in `nuxt.config`')
    }, ['NUXT_B8026', 'NUXT_B8026'])
  })

  it('names the inline options when the module has no config key', async () => {
    await withDiagnosticsAsync(async () => {
      const module = defineNuxtModule({ schema: z.object({ enabled: z.boolean() }) })
      const error = await module.getOptions!({}, fakeNuxt()).catch(error => error)
      expect(error.message).toContain('The options for module `module` do not match its schema:')
      expect(error.fix).toContain('Update the inline options passed with the module to match the schema.')
    }, 'NUXT_B8026')
  })

  it('supports asynchronous validation', async () => {
    await withDiagnosticsAsync(async () => {
      const module = defineNuxtModule({
        meta: { configKey: 'asyncModule' },
        schema: z.object({ token: z.string().refine(value => Promise.resolve(value === 'valid'), 'must be valid') }),
      })
      await expect(module.getOptions!(undefined, fakeNuxt({ asyncModule: { token: 'valid' } }))).resolves.toEqual({ token: 'valid' })
      await expect(module.getOptions!(undefined, fakeNuxt({ asyncModule: { token: 'invalid' } }))).rejects.toThrow('- `token`: must be valid')
    }, 'NUXT_B8026')
  })

  it('passes the output of the schema to `onUpgrade`', async () => {
    const onUpgrade = vi.fn()
    const module = defineNuxtModule({
      meta: { configKey: 'upgradedModule' },
      schema: schemas.zod,
      onUpgrade,
    })
    const nuxt = fakeNuxt({ upgradedModule: { mode: 'b' } })
    await module.onUpgrade!(nuxt, { timeout: '20' }, '0.1.0')
    expect(onUpgrade).toHaveBeenCalledWith(nuxt, { enabled: true, timeout: 20, mode: 'b' }, '0.1.0')
  })

  it('passes the merged options to the schema', async () => {
    const validate = vi.fn((value: unknown) => ({ value: { validated: value } }))
    const module = defineNuxtModule({
      meta: { configKey: 'customModule' },
      schema: { '~standard': { version: 1, vendor: 'custom', validate } },
      defaults: () => ({ fromDefaults: true }),
    })
    await expect(module.getOptions!({ inline: true }, fakeNuxt({ customModule: { fromConfig: true } }))).resolves.toEqual({
      validated: { inline: true, fromConfig: true, fromDefaults: true },
    })
    expect(validate).toHaveBeenCalledOnce()
  })
})

describe('defineNuxtModule with an `untyped` schema', () => {
  const legacySchema = {
    enabled: { $default: true },
    timeout: { $resolve: (value: unknown) => typeof value === 'number' ? value : 1000 },
  }

  let warn: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    warn = vi.spyOn(kitDiagnostics, 'NUXT_B8027').mockImplementation(() => undefined as any)
  })
  afterEach(() => {
    warn.mockRestore()
  })

  const v5 = { future: { compatibilityVersion: 5 } }

  it('applies it and warns once per module', async () => {
    const module = defineNuxtModule({
      meta: { name: 'legacy-module', configKey: 'legacyModule' },
      // @ts-expect-error `untyped` schemas are not accepted by the types
      schema: legacySchema,
    })
    await expect(module.getOptions!(undefined, fakeNuxt({ ...v5, legacyModule: { timeout: 'slow' } }))).resolves.toEqual({ enabled: true, timeout: 1000 })
    await expect(module.getOptions!(undefined, fakeNuxt({ ...v5, legacyModule: { enabled: false, timeout: 20 } }))).resolves.toEqual({ enabled: false, timeout: 20 })
    expect(warn).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledWith({ name: 'legacy-module' })

    const other = defineNuxtModule({
      meta: { name: 'other-legacy-module' },
      // @ts-expect-error `untyped` schemas are not accepted by the types
      schema: legacySchema,
    })
    await other.getOptions!({}, fakeNuxt(v5))
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenLastCalledWith({ name: 'other-legacy-module' })
  })

  it('applies it without a warning before `compatibilityVersion: 5`', async () => {
    const module = defineNuxtModule({
      meta: { name: 'legacy-module', configKey: 'legacyModule' },
      // @ts-expect-error `untyped` schemas are not accepted by the types
      schema: legacySchema,
    })
    await expect(module.getOptions!(undefined, fakeNuxt({ legacyModule: { timeout: 'slow' } }))).resolves.toEqual({ enabled: true, timeout: 1000 })
    await expect(module.getOptions!(undefined, fakeNuxt({ future: { compatibilityVersion: 4 } }))).resolves.toEqual({ enabled: true, timeout: 1000 })
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('installing a module with a Standard Schema', { concurrent: false }, () => {
  let nuxt: Nuxt | undefined
  let tempDir: string

  afterEach(async () => {
    await nuxt?.close()
    nuxt = undefined
  })

  afterAll(async () => {
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  const setup = vi.fn()
  const module = defineNuxtModule({
    meta: { name: 'installed-schema-module', configKey: 'installedSchemaModule' },
    schema: z.object({ timeout: z.coerce.number().default(1000) }),
    setup,
  })

  async function load (overrides: Record<string, unknown>) {
    tempDir ||= join(await findWorkspaceDir(), 'node_modules/.temp/kit-module-schema')
    await writeFiles(tempDir, { '.keep': '' })
    setup.mockClear()
    nuxt = await loadNuxt({ cwd: tempDir, overrides: { ...overrides, modules: [module] } })
    return nuxt
  }

  it('passes the validated options to `setup` and keeps the raw ones in `nuxt.options`', async () => {
    await load({ installedSchemaModule: { timeout: '20' } })
    expect(setup).toHaveBeenCalledOnce()
    expect(setup.mock.calls[0]![0]).toEqual({ timeout: 20 })
    expect((nuxt!.options as unknown as Record<string, unknown>).installedSchemaModule).toEqual({ timeout: '20' })
  })

  it('does not validate the options of a disabled module', async () => {
    await load({ installedSchemaModule: false })
    expect(setup).not.toHaveBeenCalled()
  })

  it('fails to start with invalid options', async () => {
    await withDiagnosticsAsync(async () => {
      await expect(load({ installedSchemaModule: { timeout: 'slow' } })).rejects.toThrow('The options for module `installed-schema-module` do not match its schema')
    }, 'NUXT_B8026')
  })
})

describe('module option types', () => {
  it('passes the output of the schema to `setup`, `onUpgrade` and `getOptions`', () => {
    const zodModule = defineNuxtModule({
      schema: z.object({
        enabled: z.boolean().default(true),
        timeout: z.union([z.number(), z.string()]).transform(Number).default(1000),
        mode: z.enum(['a', 'b']).default('a'),
        name: z.string().optional(),
      }),
      onUpgrade (_nuxt, options) {
        expectTypeOf(options).toEqualTypeOf<{ enabled: boolean, timeout: number, mode: 'a' | 'b', name?: string | undefined }>()
      },
      setup (options) {
        expectTypeOf(options).toEqualTypeOf<{ enabled: boolean, timeout: number, mode: 'a' | 'b', name?: string | undefined }>()
      },
    })
    expectTypeOf(zodModule.getOptions!).returns.resolves.toEqualTypeOf<{ enabled: boolean, timeout: number, mode: 'a' | 'b', name?: string | undefined }>()

    defineNuxtModule({
      schema: v.object({
        enabled: v.optional(v.boolean(), true),
        timeout: v.optional(v.pipe(v.union([v.number(), v.string()]), v.transform(Number)), 1000),
        name: v.optional(v.string()),
      }),
      setup (options) {
        expectTypeOf(options).toEqualTypeOf<{ enabled: boolean, timeout: number, name?: string | undefined }>()
      },
    })

    defineNuxtModule({
      schema: type({ 'enabled': 'boolean = true', 'timeout': type('number | string.numeric.parse').default(1000), 'name?': 'string' }),
      setup (options) {
        expectTypeOf(options.enabled).toEqualTypeOf<boolean>()
        expectTypeOf(options.timeout).toEqualTypeOf<number>()
        expectTypeOf(options.name).toEqualTypeOf<string | undefined>()
      },
    })
  })

  it('accepts the input of the schema as options', () => {
    const module = defineNuxtModule({
      schema: z.object({
        enabled: z.boolean().default(true),
        timeout: z.union([z.number(), z.string()]).transform(Number).default(1000),
      }),
      defaults: { timeout: '20' },
    })
    expectTypeOf(module).toEqualTypeOf<NuxtModule<
      { enabled: boolean, timeout: number },
      Partial<{ enabled: boolean, timeout: number }> & { '~input': Partial<{ enabled?: boolean | undefined, timeout?: string | number | undefined }> },
      false
    >>()
    expectTypeOf(module).toExtend<NuxtModule<any, any, boolean>>()
    expectTypeOf(module.getOptions!).parameter(0).toEqualTypeOf<Partial<{ enabled?: boolean | undefined, timeout?: string | number | undefined }> | undefined>()
    expectTypeOf(module.onUpgrade!).parameter(1).toEqualTypeOf<Partial<{ enabled?: boolean | undefined, timeout?: string | number | undefined }> | undefined>()

    defineNuxtModule({
      schema: z.object({ timeout: z.union([z.number(), z.string()]).transform(Number) }),
      defaults: nuxt => ({ timeout: nuxt.options.dev ? '20' : 20 }),
    })
  })

  it('requires the schema input of `.with()` modules to match their options', () => {
    defineNuxtModule<{ timeout: number }>().with({
      schema: z.object({ timeout: z.number().default(1000) }),
    })
    defineNuxtModule<{ timeout: number }>().with({
      // @ts-expect-error `timeout` accepts a string
      schema: z.object({ timeout: z.union([z.number(), z.string()]).transform(Number) }),
    })
  })

  it('types options as `ModuleOptions` when the schema declares no types', () => {
    const module = defineNuxtModule({
      schema: { '~standard': { version: 1, vendor: 'custom', validate: (value: unknown) => ({ value }), types: undefined } },
      defaults: { timeout: 20 },
      setup (options) {
        expectTypeOf(options).toEqualTypeOf<ModuleOptions>()
      },
    })
    expectTypeOf(module).toEqualTypeOf<NuxtModule<ModuleOptions, Partial<ModuleOptions> & { '~input': Partial<ModuleOptions> }, false>>()
  })

  it('rejects invalid defaults and schemas', () => {
    defineNuxtModule({
      schema: z.object({ timeout: z.number().default(1000) }),
      // @ts-expect-error `timeout` is a number
      defaults: { timeout: 'slow' },
    })
    defineNuxtModule({
      schema: z.object({ timeout: z.number().default(1000) }),
      // @ts-expect-error `other` is not an option
      defaults: { other: 1 },
    })
    defineNuxtModule({
      // @ts-expect-error options must be an object
      schema: z.string(),
    })
  })

  it('types modules without a schema as before', () => {
    const module = defineNuxtModule<{ foo?: string, baz: number }>({
      defaults: { baz: 100 },
      setup (options) {
        expectTypeOf(options).toEqualTypeOf<{ foo?: string, baz: number }>()
      },
    })
    expectTypeOf(module).toEqualTypeOf<NuxtModule<{ foo?: string, baz: number }, { foo?: string, baz: number }, false>>()

    const inferred = defineNuxtModule({
      defaults: nuxt => ({ dev: nuxt.options.dev }),
      setup (options) {
        expectTypeOf(options).toEqualTypeOf<{ dev: boolean }>()
      },
    })
    expectTypeOf(inferred).toEqualTypeOf<NuxtModule<{ dev: boolean }, { dev: boolean }, false>>()

    const withDefaults = defineNuxtModule<{ foo?: string, baz: number }>().with({
      defaults: { foo: 'bar' },
      setup (options) {
        expectTypeOf(options).toEqualTypeOf<{ foo: string, baz?: number | undefined }>()
      },
    })
    expectTypeOf(withDefaults).toEqualTypeOf<NuxtModule<{ foo?: string, baz: number }, { foo: string }, true>>()

    expectTypeOf(defineNuxtModule((options) => {
      expectTypeOf(options).toEqualTypeOf<ModuleOptions>()
    })).toEqualTypeOf<NuxtModule<ModuleOptions, ModuleOptions, false>>()
  })

  it('declares Standard Schema interfaces that schema libraries and runtime config schemas satisfy', () => {
    expectTypeOf(schemas.zod).toExtend<StandardSchema & StandardJSONSchema>()
    expectTypeOf(schemas.valibot).toExtend<StandardSchema>()
    expectTypeOf(toStandardJsonSchema(schemas.valibot)).toExtend<StandardSchema & StandardJSONSchema>()
    expectTypeOf(schemas.arktype).toExtend<StandardSchema & StandardJSONSchema>()
    expectTypeOf<InferOutput<typeof schemas.zod>>().toEqualTypeOf<{ enabled: boolean, timeout: number, mode: 'a' | 'b' }>()
    expectTypeOf<InferInput<typeof schemas.zod>>().toEqualTypeOf<{ enabled?: boolean | undefined, timeout?: unknown, mode?: 'a' | 'b' | undefined }>()

    expectTypeOf<StandardSchemaWithJSONSchema<unknown, number>>().toExtend<StandardSchema<unknown, number>>()
    expectTypeOf<StandardSchema<unknown, number> & StandardJSONSchema<unknown, number>>().toExtend<StandardSchemaWithJSONSchema<unknown, number>>()
  })
})
