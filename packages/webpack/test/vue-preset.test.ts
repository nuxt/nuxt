import { createHooks } from 'hookable'
import { describe, expect, it } from 'vitest'
import type { Nuxt, NuxtDebugOptions } from '@nuxt/schema'
import webpack from 'webpack'

import '../src/impl.ts'
import { vue } from '../src/presets/vue.ts'
import type { WebpackConfigContext } from '../src/utils/config.ts'

function applyVuePreset (options: { optionsApi: boolean, debug: NuxtDebugOptions }) {
  const hooks = createHooks()
  const nuxt = { options: { srcDir: '/app', vue: { optionsApi: options.optionsApi }, debug: options.debug }, hooks, hook: hooks.hook } as unknown as Nuxt
  const ctx = {
    nuxt,
    config: { plugins: [], module: { rules: [] } },
    userConfig: { loaders: { vue: {} } },
    isServer: true,
    isClient: false,
  } as unknown as WebpackConfigContext
  vue(ctx)
  return ctx.config.plugins!.filter(plugin => plugin instanceof webpack.DefinePlugin).map(plugin => plugin.definitions)
}

describe('vue preset', () => {
  it('defines the Vue feature flags', () => {
    expect(applyVuePreset({ optionsApi: true, debug: { hydration: true } })).toStrictEqual([{
      __VUE_OPTIONS_API__: true,
      __VUE_PROD_DEVTOOLS__: false,
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: true,
    }])
  })

  it('defines hydration mismatch details as a boolean for `debug` options without `hydration`', () => {
    expect(applyVuePreset({ optionsApi: false, debug: { templates: true } })).toStrictEqual([{
      __VUE_OPTIONS_API__: false,
      __VUE_PROD_DEVTOOLS__: false,
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
    }])
  })
})
