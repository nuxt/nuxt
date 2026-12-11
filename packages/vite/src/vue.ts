import { pathToFileURL } from 'node:url'
import type * as vite from 'vite'
import type { Nuxt } from '@nuxt/schema'
import vuePlugin from '@vitejs/plugin-vue'
import { resolveModulePath } from 'exsolve'
import { resolveVuePackages } from '@nuxt/kit/internal'

import type { ProblemSink } from './dev-errors.ts'
import type { resolveViteOptions } from './utils/options.ts'
import { InlinedVuePlugin } from './plugins/inlined-vue.ts'
import { VueJsxPlugin } from './plugins/vue-jsx.ts'
import { withIslandsV2NodeTransform } from './plugins/islands-v2/index.ts'

export interface VueIntegration {
  /** Plugins that resolve and compile Vue files. */
  plugins: vite.PluginOption[]
  /** Config merged into the defaults of the builder. */
  config: vite.UserConfig
  /** Plugins that report problems raised by the Vue compiler in dev to `sink`, given the final list of `plugins`. */
  problemPlugins: (plugins: vite.PluginOption[], sink: ProblemSink) => Promise<vite.Plugin[]>
}

/** The options of the Vue plugins, as the builder resolves them from the Nuxt options. */
export type VuePluginOptions = Pick<ReturnType<typeof resolveViteOptions>, 'vue' | 'vueJsx'>

/** The Vue plugins and config that the builder adds to its Vite config. */
export async function resolveVueIntegration (nuxt: Nuxt, options: VuePluginOptions): Promise<VueIntegration> {
  return {
    plugins: [
      InlinedVuePlugin(nuxt),
      vuePlugin(withIslandsV2NodeTransform(nuxt, await resolveVuePluginOptions(nuxt, options.vue))),
      ...VueJsxPlugin(nuxt, options.vueJsx),
    ],
    config: {
      resolve: {
        dedupe: ['vue'],
      },
      ssr: {
        noExternal: ['/__vue-jsx'],
      },
      environments: {
        client: {
          optimizeDeps: {
            // these ship ESM, and `exclude` is inert for a dependency that is not installed
            exclude: [
              'vue',
              '@vue/runtime-core',
              '@vue/runtime-dom',
              '@vue/reactivity',
              '@vue/shared',
              '@vue/devtools-api',
              '@vue/test-utils',
              'vue-router',
              'vue-demi',
              '@unhead/vue',
            ],
          },
        },
      },
    },
    async problemPlugins (plugins, sink) {
      const vue = (plugins as unknown[]).flat(Infinity).find((plugin): plugin is vite.Plugin => !!plugin && typeof plugin === 'object' && 'name' in plugin && plugin.name === 'vite:vue')
      if (!vue) {
        return []
      }
      const { VueCompilerWarningsPlugin } = await import('./vue-compiler-warnings.ts')
      return [VueCompilerWarningsPlugin(nuxt, vue, sink)]
    },
  }
}

/** The options for `@vitejs/plugin-vue`, compiling with the copy of Vue the app is built with. */
async function resolveVuePluginOptions (nuxt: Nuxt, options: VuePluginOptions['vue']) {
  if (options?.compiler) {
    return options
  }
  const vueDir = resolveVuePackages(nuxt).dirs.vue
  const compilerSfc = vueDir && resolveModulePath('vue/compiler-sfc', { from: vueDir + '/', try: true })
  return compilerSfc ? { ...options, compiler: await import(pathToFileURL(compilerSfc).href) } : options
}
