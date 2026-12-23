import { describe, expect, it } from 'vitest'
import type { Nuxt, NuxtDebugOptions } from '@nuxt/schema'

import { getVueFeatureFlags } from '../src/internal/vue-feature-flags.ts'

function createNuxt (options: { optionsApi?: boolean, debug?: NuxtDebugOptions } = {}) {
  return { options: { vue: { optionsApi: options.optionsApi }, debug: options.debug ?? false } } as unknown as Nuxt
}

describe('getVueFeatureFlags', () => {
  it('disables every flag by default', () => {
    expect(getVueFeatureFlags(createNuxt({ optionsApi: false }))).toStrictEqual({
      __VUE_OPTIONS_API__: false,
      __VUE_PROD_DEVTOOLS__: false,
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
    })
  })

  it('enables the Options API with `vue.optionsApi`', () => {
    expect(getVueFeatureFlags(createNuxt({ optionsApi: true })).__VUE_OPTIONS_API__).toBe(true)
  })

  it('enables hydration mismatch details with `debug.hydration`', () => {
    expect(getVueFeatureFlags(createNuxt({ debug: { hydration: true } })).__VUE_PROD_HYDRATION_MISMATCH_DETAILS__).toBe(true)
  })

  it.each([
    { name: 'an unset `vue.optionsApi`', options: {}, flag: '__VUE_OPTIONS_API__' },
    { name: '`debug` options without `hydration`', options: { debug: { templates: true } }, flag: '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__' },
  ] as const)('defines a boolean for $name', ({ options, flag }) => {
    expect(getVueFeatureFlags(createNuxt(options))[flag]).toBe(false)
  })
})
