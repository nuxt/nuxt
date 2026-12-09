import { describe, expectTypeOf, it } from 'vitest'

import type { NuxtRequestContext as AliasNuxtRequestContext, NuxtTracingChannelOptions as AliasNuxtTracingChannelOptions, SSRSourceMaps as AliasSSRSourceMaps } from '@nuxt/nitro-server/augments'
import type { NuxtRequestContext as BuilderNuxtRequestContext, NuxtTracingChannelOptions as BuilderNuxtTracingChannelOptions, SSRSourceMaps as BuilderSSRSourceMaps } from '@nuxt/nitropack-server/augments'
import type { RequestBodyOf as AliasRequestBodyOf, RequestQueryOf as AliasRequestQueryOf } from '@nuxt/nitro-server/request-types'
import type { RequestBodyOf as BuilderRequestBodyOf, RequestQueryOf as BuilderRequestQueryOf } from '@nuxt/nitropack-server/request-types'
import type { NuxtTracingChannelOptions as AliasIndexNuxtTracingChannelOptions } from '@nuxt/nitro-server'
import type { NuxtTracingChannelOptions as BuilderIndexNuxtTracingChannelOptions } from '@nuxt/nitropack-server'

describe('the @nuxt/nitro-server alias package, in types', () => {
  it('re-exports the request types of `@nuxt/nitropack-server/request-types`', () => {
    expectTypeOf<AliasRequestBodyOf<() => void>>().toEqualTypeOf<BuilderRequestBodyOf<() => void>>()
    expectTypeOf<AliasRequestQueryOf<() => void>>().toEqualTypeOf<BuilderRequestQueryOf<() => void>>()
  })

  it('re-exports the augmentations of `@nuxt/nitropack-server/augments`', () => {
    expectTypeOf<AliasNuxtTracingChannelOptions>().toEqualTypeOf<BuilderNuxtTracingChannelOptions>()
    expectTypeOf<AliasSSRSourceMaps>().toEqualTypeOf<BuilderSSRSourceMaps>()
    expectTypeOf<AliasNuxtRequestContext>().toEqualTypeOf<BuilderNuxtRequestContext>()
  })

  it('re-exports the types of `@nuxt/nitropack-server`', () => {
    expectTypeOf<AliasIndexNuxtTracingChannelOptions>().toEqualTypeOf<BuilderIndexNuxtTracingChannelOptions>()
  })
})
