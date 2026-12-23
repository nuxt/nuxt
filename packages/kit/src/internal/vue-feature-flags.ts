import type { Nuxt } from '@nuxt/schema'

export type VueFeatureFlag = '__VUE_OPTIONS_API__' | '__VUE_PROD_DEVTOOLS__' | '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__'

/**
 * The compile-time feature flags that the bundler builds of Vue read.
 *
 * @see https://vuejs.org/api/compile-time-flags
 * @internal
 */
export function getVueFeatureFlags (nuxt: Nuxt): Record<VueFeatureFlag, boolean> {
  return {
    __VUE_OPTIONS_API__: !!nuxt.options.vue.optionsApi,
    __VUE_PROD_DEVTOOLS__: false,
    __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: !!nuxt.options.debug && !!nuxt.options.debug.hydration,
  }
}
