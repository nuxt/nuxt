import { describe, expectTypeOf, it } from 'vitest'
import type { NitroInstance, NitroInstanceOptions } from '@nuxt/kit'
import type { NuxtConfig, NuxtHooks, NuxtOptions, NuxtPage, NuxtRequestEvent, RequestEvent, RuntimeConfig, RouteRuleConfig as SchemaRouteRuleConfig, TSReference } from '@nuxt/schema'
import type { Nitro, NitroConfig, NitroOptions, NitroRouteConfig, NitroRuntimeConfig, NitroRuntimeHooks } from 'nitropack/types'
import type { NitroRuntimeHooks as NitropackRuntimeHooks } from 'nitropack'
import type { EventHandler, H3Event, getHeader } from 'h3'
import type { NuxtSSRContext } from '#app/types'

import type { NuxtNitropackEvent } from '../src/augments.ts'

describe('contributed nitro instance types', () => {
  it('resolves `NitroInstance` to the instance this builder constructs', () => {
    expectTypeOf<NitroInstance>().toEqualTypeOf<Nitro>()
    expectTypeOf<NitroInstanceOptions>().toEqualTypeOf<NitroOptions>()
  })

  it('exposes options that modules read off the instance', () => {
    expectTypeOf<NitroInstanceOptions['dev']>().toEqualTypeOf<boolean>()
    expectTypeOf<NitroInstanceOptions['_config']>().toEqualTypeOf<NitroOptions['_config']>()
    expectTypeOf<NitroInstanceOptions['handlers']>().toEqualTypeOf<NitroOptions['handlers']>()
  })
})

describe('contributed runtime config type', () => {
  it('is assignable to the runtime config Nuxt declares', () => {
    expectTypeOf<NitroRuntimeConfig>().toExtend<RuntimeConfig>()
    expectTypeOf<NitroRuntimeConfig['app']['buildAssetsDir']>().toEqualTypeOf<string>()
  })
})

describe('contributed request event type', () => {
  it('resolves `NuxtRequestEvent` to the event this builder hands to the app layer', () => {
    expectTypeOf<NuxtRequestEvent>().toEqualTypeOf<NuxtNitropackEvent>()
    expectTypeOf<NuxtSSRContext['event']>().toEqualTypeOf<NuxtNitropackEvent>()
  })

  it('is accepted by h3 v1 helpers and reads the web-standard request', () => {
    expectTypeOf<NuxtRequestEvent>().toExtend<Parameters<typeof getHeader>[0]>()
    expectTypeOf<NuxtRequestEvent>().toExtend<RequestEvent>()
    expectTypeOf<NuxtRequestEvent['req']['headers']['get']>().returns.toEqualTypeOf<string | null>()
    expectTypeOf<NuxtRequestEvent['url']>().toEqualTypeOf<URL>()
    expectTypeOf<NuxtRequestEvent['res']['headers']['set']>().toBeFunction()
    expectTypeOf<NuxtRequestEvent['node']>().toEqualTypeOf<H3Event['node']>()
  })

  it('hands render hooks the same event under both nitropack entries', () => {
    type RenderHook = 'render:html' | 'render:html:chunk' | 'render:html:close' | 'render:document' | 'render:route' | 'render:island'
    type HookEvent<Hooks extends Record<RenderHook, unknown>> = { [Name in RenderHook]: Hooks[Name] extends (arg: any, ctx: infer C extends { event: unknown }) => any ? C['event'] : never }
    type Expected = Record<RenderHook, NuxtNitropackEvent>
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    expectTypeOf<HookEvent<NitropackRuntimeHooks>>().toEqualTypeOf<Expected>()
    expectTypeOf<HookEvent<NitroRuntimeHooks>>().toEqualTypeOf<Expected>()
  })
})

describe('contributed configuration types', () => {
  it('resolves the config keys Nuxt declares to this builder\'s own types', () => {
    expectTypeOf<NuxtOptions['nitro']>().toExtend<NitroConfig>()
    expectTypeOf<NonNullable<NuxtConfig['nitro']>>().toExtend<NitroConfig>()
    expectTypeOf<NuxtOptions['nitro']['preset']>().toEqualTypeOf<NitroConfig['preset']>()
    expectTypeOf<NonNullable<NuxtOptions['nitro']['prerender']>['concurrency']>().toEqualTypeOf<NonNullable<NitroConfig['prerender']>['concurrency']>()
    expectTypeOf<NuxtOptions['routeRules']>().toEqualTypeOf<Record<string, NitroRouteConfig>>()
    expectTypeOf<NuxtOptions['tracingChannel']>().toEqualTypeOf<false | ({ nuxt?: boolean } & { srvx?: boolean, h3?: boolean, unstorage?: boolean })>()
  })

  it('resolves the route rules a page may declare', () => {
    expectTypeOf<NuxtPage['rules']>().toEqualTypeOf<NitroRouteConfig | undefined>()
  })
})

declare module '@nuxt/schema' {
  interface RouteRuleConfigExtensions {
    appLayout?: 'generated' | false
  }
}

describe('route rules Nuxt generates types for', () => {
  it('are configurable through the rules Nuxt resolves', () => {
    expectTypeOf<SchemaRouteRuleConfig['appLayout']>().toEqualTypeOf<'generated' | false | undefined>()
  })

  it('are configurable through the rules this builder resolves', () => {
    expectTypeOf<NitroRouteConfig['appLayout']>().toEqualTypeOf<'generated' | false | undefined>()
  })
})

describe('contributed hook signatures', () => {
  it('hands the builder\'s own config and instance to its hooks', () => {
    expectTypeOf<Parameters<NuxtHooks['nitro:config']>[0]>().toEqualTypeOf<NitroConfig>()
    expectTypeOf<Parameters<NuxtHooks['nitro:init']>[0]>().toEqualTypeOf<Nitro>()
    expectTypeOf<Parameters<NuxtHooks['nitro:build:before']>[0]>().toEqualTypeOf<Nitro>()
    expectTypeOf<Parameters<NuxtHooks['nitro:build:public-assets']>[0]>().toEqualTypeOf<Nitro>()
    expectTypeOf<Parameters<NuxtHooks['nitro:prepare:types']>[0]>().toEqualTypeOf<{ references: TSReference[], declarations: string[] }>()
    expectTypeOf<Parameters<NuxtHooks['server:devHandler']>[0]>().toEqualTypeOf<EventHandler>()
  })
})
