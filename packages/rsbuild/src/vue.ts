import type { Nuxt, RsbuildOptions } from '@nuxt/schema'
import type { RsbuildPlugin } from '@rsbuild/core'
import { getVueFeatureFlags } from '@nuxt/kit/internal'
import { pluginVue } from '@rsbuild/plugin-vue'
import { defu } from 'defu'

import { VueSSRPlugin } from './plugins/vue.ts'

export interface VueIntegration {
  /** Plugins that compile Vue files and emit the client manifest. */
  plugins: RsbuildPlugin[]
  /** Constants replaced in the client and server builds. */
  define: Record<string, boolean>
}

/** The Vue plugins and constants that the builder adds to its Rsbuild config. */
export function resolveVueIntegration (nuxt: Nuxt, options?: RsbuildOptions['vue']): VueIntegration {
  return {
    plugins: [
      pluginVue({
        ...options,
        vueLoaderOptions: defu(options?.vueLoaderOptions, {
          compilerOptions: nuxt.options.vue.compilerOptions,
          transformAssetUrls: nuxt.options.vue.transformAssetUrls,
          propsDestructure: nuxt.options.vue.propsDestructure,
          // request SFC blocks with `?vue&type=` queries in both environments (as with vue-loader), which
          // the transforms of Nuxt rely on to process them in the same way in the client and server builds
          experimentalInlineMatchResource: false,
        }),
      }),
      VueSSRPlugin(nuxt),
    ],
    define: getVueFeatureFlags(nuxt),
  }
}
