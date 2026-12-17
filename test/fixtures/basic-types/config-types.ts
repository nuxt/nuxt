import { describe, expectTypeOf, it } from 'vitest'

import type { NuxtConfig, NuxtOptions, RuntimeConfigSchema, RuntimeValue, SharedAppConfig, StandardSchemaWithJSONSchema, UpperSnakeCase } from 'nuxt/schema'
import { defineNuxtModule } from 'nuxt/kit'
import { defineNuxtConfig } from 'nuxt/config'
import { z } from 'zod'

describe('modules', () => {
  it('augments schema automatically', () => {
    defineNuxtConfig({ sampleModule: { enabled: false } })
    // @ts-expect-error we want to ensure we throw type error on invalid option
    defineNuxtConfig({ sampleModule: { other: false } })
    // @ts-expect-error we want to ensure we throw type error on invalid key
    defineNuxtConfig({ undeclaredKey: { other: false } })
  })

  it('augments schema with options of a module defined using `.with()`', () => {
    defineNuxtConfig({ withOptionsModule: { foo: 'qux', baz: 1 } })
    defineNuxtConfig({ withOptionsModule: { foo: 'qux' } })
    defineNuxtConfig({ withOptionsModule: false })
    // @ts-expect-error `baz` is a number
    defineNuxtConfig({ withOptionsModule: { baz: 'qux' } })
    // @ts-expect-error `other` is not an option of the module
    defineNuxtConfig({ withOptionsModule: { other: false } })
    expectTypeOf<NuxtOptions['withOptionsModule']>().toEqualTypeOf<{ foo?: string, baz: number } | false>()
  })

  it('augments schema with the input of a module schema', () => {
    defineNuxtConfig({ withSchemaModule: { enabled: false, timeout: '20' } })
    defineNuxtConfig({ withSchemaModule: { timeout: 20 } })
    defineNuxtConfig({ withSchemaModule: false })
    // @ts-expect-error `enabled` is a boolean
    defineNuxtConfig({ withSchemaModule: { enabled: 'yes' } })
    // @ts-expect-error `other` is not an option of the module
    defineNuxtConfig({ withSchemaModule: { other: false } })
    expectTypeOf<NuxtConfig['withSchemaModule']>().toEqualTypeOf<{ enabled?: boolean | undefined, timeout?: string | number | undefined } | false | undefined>()
    expectTypeOf<NuxtOptions['withSchemaModule']>().toEqualTypeOf<{ enabled?: boolean | undefined, timeout?: string | number | undefined } | false>()
  })

  it('preserves options in defineNuxtModule setup without `.with()`', () => {
    defineNuxtModule<{ foo?: string, baz: number }>({
      defaults: {
        baz: 100,
      },
      setup: (resolvedOptions) => {
        expectTypeOf(resolvedOptions).toEqualTypeOf<{ foo?: string, baz: number }>()
      },
    })
  })

  it('correctly typed resolved options in defineNuxtModule setup using `.with()`', () => {
    defineNuxtModule<{
      foo?: string
      baz: number
    }>().with({
      defaults: {
        foo: 'bar',
      },
      setup: (resolvedOptions) => {
        expectTypeOf(resolvedOptions).toEqualTypeOf<{
          foo: string
          baz?: number | undefined
        }>()
      },
    })
  })

  it('correctly types moduleDependencies', () => {
    defineNuxtModule({
      moduleDependencies: {
        'unknown': {
          overrides: {
            foo: 'bar',
          },
        },
        'with-schema-module': {
          defaults: { timeout: '20' },
          // @ts-expect-error `enabled` is a boolean
          overrides: { enabled: 'yes' },
        },
        // TODO: add back when we reenable @nuxt/devtools
        // '@nuxt/devtools': {
        //   defaults: {
        //     enabled: true,
        //     // @ts-expect-error not a valid option
        //     foo: 'bar',
        //   },
        // },
      },
    })
  })
})

describe('runtimeConfig', () => {
  it('provides hints on overriding these values', () => {
    const val = defineNuxtConfig({
      runtimeConfig: {
        public: {
          // @ts-expect-error this should be a number
          testConfig: 'test',
          ids: [1, 2],
        },
      },
    })
    type Plain<T> = Exclude<NonNullable<T>, StandardSchemaWithJSONSchema<any>>
    const runtimeConfig = val.runtimeConfig as Plain<typeof val.runtimeConfig>
    const publicConfig = runtimeConfig.public as Plain<typeof runtimeConfig.public>
    expectTypeOf(publicConfig.testConfig).toEqualTypeOf<undefined | RuntimeValue<number, 'You can override this value at runtime with NUXT_PUBLIC_TEST_CONFIG'> | StandardSchemaWithJSONSchema<unknown, number>>()
    expectTypeOf(runtimeConfig.privateConfig).toEqualTypeOf<undefined | RuntimeValue<string, 'You can override this value at runtime with NUXT_PRIVATE_CONFIG'> | StandardSchemaWithJSONSchema<unknown, string>>()
    expectTypeOf(runtimeConfig.baseURL).toEqualTypeOf<undefined | RuntimeValue<string, 'You can override this value at runtime with NUXT_BASE_URL'> | StandardSchemaWithJSONSchema<unknown, string>>()
    expectTypeOf(runtimeConfig.baseAPIToken).toEqualTypeOf<undefined | RuntimeValue<string, 'You can override this value at runtime with NUXT_BASE_API_TOKEN'> | StandardSchemaWithJSONSchema<unknown, string>>()
    expectTypeOf(publicConfig.ids).toEqualTypeOf<undefined | RuntimeValue<(1 | 2 | 3)[], 'You can override this value at runtime with NUXT_PUBLIC_IDS'> | StandardSchemaWithJSONSchema<unknown, (1 | 2 | 3)[]>>()
    expectTypeOf(runtimeConfig.unknown).toEqualTypeOf<unknown>()
  })

  it('keeps `RuntimeConfigSchema` as a deprecated alias', () => {
    expectTypeOf<RuntimeConfigSchema<number>>().toEqualTypeOf<StandardSchemaWithJSONSchema<unknown, number>>()
  })

  it('correctly converts different kinds of names to snake case', () => {
    expectTypeOf<UpperSnakeCase<'testAppName'>>().toEqualTypeOf<'TEST_APP_NAME'>()
    expectTypeOf<UpperSnakeCase<'TEST_APP_NAME'>>().toEqualTypeOf<'TEST_APP_NAME'>()
    expectTypeOf<UpperSnakeCase<'test_APP_NAME'>>().toEqualTypeOf<'TEST_APP_NAME'>()
    expectTypeOf<UpperSnakeCase<'test_app_NAME'>>().toEqualTypeOf<'TEST_APP_NAME'>()
    expectTypeOf<UpperSnakeCase<'testAppNAME'>>().toEqualTypeOf<'TEST_APP_NAME'>()
    expectTypeOf<UpperSnakeCase<'testApp123NAME'>>().toEqualTypeOf<'TEST_APP123NAME'>()
    expectTypeOf<UpperSnakeCase<'testAPPName'>>().toEqualTypeOf<'TEST_APP_NAME'>()
    expectTypeOf<UpperSnakeCase<'testAPP_Name'>>().toEqualTypeOf<'TEST_APP_NAME'>()
    expectTypeOf<UpperSnakeCase<'test_APP_Name'>>().toEqualTypeOf<'TEST_APP_NAME'>()
    expectTypeOf<UpperSnakeCase<'TESTAppName'>>().toEqualTypeOf<'TEST_APP_NAME'>()
    expectTypeOf<UpperSnakeCase<'t'>>().toEqualTypeOf<'T'>()
    expectTypeOf<UpperSnakeCase<'T'>>().toEqualTypeOf<'T'>()
  })
})

describe('head', () => {
  it('correctly types nuxt.config options', () => {
    // @ts-expect-error invalid head option
    defineNuxtConfig({ app: { head: { titleTemplate: () => 'test' } } })
    defineNuxtConfig({
      app: {
        head: {
          meta: [{ key: 'key', name: 'description', content: 'some description ' }],
          titleTemplate: 'test %s',
        },
      },
    })
  })
})

describe('app config', () => {
  it('types inline and schema shared app config but not app-context `app.config` files', () => {
    expectTypeOf<SharedAppConfig['fromNuxtConfig']>().toEqualTypeOf<boolean>()
    expectTypeOf<SharedAppConfig['userConfig']>().toEqualTypeOf<123 | 456>()
    expectTypeOf<SharedAppConfig['theme']>().toEqualTypeOf<{ primary: string, dark: boolean }>()
    expectTypeOf<SharedAppConfig['someThing']>().toEqualTypeOf<{ value: string | false }>()
    expectTypeOf<SharedAppConfig['fromLayer']>().toEqualTypeOf<unknown>()
  })

  it('accepts schemas in `appConfig`', () => {
    defineNuxtConfig({ appConfig: { theme: { primary: 'red' } } })
    defineNuxtConfig({ appConfig: { theme: z.object({ primary: z.string(), dark: z.boolean() }) } })
    defineNuxtConfig({ appConfig: z.object({ extra: z.string() }) })
    defineNuxtConfig({ appConfig: { optionalTheme: { primary: 'blue' } } })
    defineNuxtConfig({ appConfig: { optionalTheme: { primary: z.string() } } })
    // @ts-expect-error the schema describes a different type
    defineNuxtConfig({ appConfig: { theme: z.string() } })
  })

  it('types `nuxt.options.appConfig` with the shared app config', () => {
    expectTypeOf<NuxtOptions['appConfig']>().toEqualTypeOf<SharedAppConfig>()
    expectTypeOf<NuxtOptions['appConfig']['fromNuxtConfig']>().toEqualTypeOf<boolean>()
  })
})

describe('extends type declarations', () => {
  it('correctly adds references to tsconfig', () => {
    expectTypeOf<import('bing').BingInterface>().toEqualTypeOf<{ foo: 'bar' }>()
  })
})

describe('kit utilities', () => {
  it('addTypeTemplate', () => {
    // @ts-expect-error Fromage is 'cheese'
    const _fake: Fromage = 'babybel'

    const _fromage: Fromage = 'cheese'
  })
})

describe('server builder config', () => {
  it('types the keys the server builder contributes to', () => {
    defineNuxtConfig({
      nitro: { compressPublicAssets: true },
      routeRules: { '/spa': { ssr: false, noScripts: true } },
      serverHandlers: [{ route: '/api/handler', handler: '~/server/handler.ts' }],
      devServerHandlers: [],
      tracingChannel: { nuxt: true, h3: true },
    })
    // @ts-expect-error not a valid nitro option
    defineNuxtConfig({ nitro: { unknownNitroKey: true } })
    // @ts-expect-error not a valid route rule
    defineNuxtConfig({ routeRules: { '/spa': { unknownRule: true } } })
    // @ts-expect-error not a valid tracing channel
    defineNuxtConfig({ tracingChannel: { unknownChannel: true } })
  })

  it('resolves the same keys on `nuxt.options`', () => {
    expectTypeOf<NuxtOptions['nitro']['scanDirs']>().toEqualTypeOf<string[] | undefined>()
    expectTypeOf<NonNullable<NuxtOptions['routeRules']>[string]['ssr']>().toEqualTypeOf<boolean | undefined>()
    expectTypeOf<NuxtOptions['serverHandlers'][number]['route']>().toEqualTypeOf<string | undefined>()
  })
})
