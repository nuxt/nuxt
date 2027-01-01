import { resolve } from 'pathe'
import { defineNuxtModule } from '@nuxt/kit'
import type { Plugin } from 'vite'
import type { Api } from '@vitejs/plugin-vue'

import { distDir } from '../dirs.ts'

export default defineNuxtModule({
  meta: {
    name: 'nuxt:islands-v2',
  },
  async setup (_options, nuxt) {
    if (!nuxt.options.experimental.componentIslands) {
      return
    }

    nuxt.options.alias['#islands-v2'] = resolve(distDir, 'islands-v2/runtime')

    // Captured before `build:before` points SSR compilation at the islands runtime.
    const ssrRuntimeModuleNameBeforeIslands = nuxt.options.vue.compilerOptions.ssrRuntimeModuleName

    const { IslandsV2Plugins, hasActiveIslands, islandsV2NodeTransforms, setupIslandsV2NonVite, withIslandsV2CompilerOptions, withIslandsV2NodeTransform } = await import('./plugins/index.ts')

    nuxt.hook('build:before', () => {
      if (!hasActiveIslands(nuxt)) { return }
      withIslandsV2CompilerOptions(nuxt)
    })

    if (nuxt.options.builder === '@nuxt/vite-builder') {
      nuxt.hook('vite:extend', async ({ config }) => {
        if (!hasActiveIslands(nuxt)) { return }
        const plugins = config.plugins ||= []
        const vuePlugins: Array<Plugin & { api: Api }> = []
        let lastIndex = -1
        const collect = (items: unknown[], topIndex: number) => {
          for (let i = 0; i < items.length; i++) {
            const plugin = items[i]
            if (Array.isArray(plugin)) {
              collect(plugin, topIndex === -1 ? i : topIndex)
            } else if (plugin && typeof plugin === 'object' && 'name' in plugin && plugin.name === 'vite:vue') {
              vuePlugins.push(plugin as Plugin & { api: Api })
              lastIndex = topIndex === -1 ? i : topIndex
            }
          }
        }
        collect(plugins, -1)
        if (vuePlugins.length === 0) {
          throw new Error('[nuxt] [islands] islands v2 needs the `vite:vue` plugin of `@nuxt/vite-builder`.')
        }
        // Server routes render Vue with `vue/server-renderer`, which does not pass the `_push`
        // parameter the islands slot transform adds. The nitro environment keeps Vue's own SSR helpers.
        const serverVue = [...vuePlugins].reverse().find(vue => appliesOutsideClient(vue))
        // Loaded here so the published kit bundle does not pull in Vite.
        const { default: vuePlugin } = await import('@vitejs/plugin-vue')
        const nitroVue = serverVue && vuePlugin(withoutIslandsCompiler(serverVue.api.options, ssrRuntimeModuleNameBeforeIslands, islandsV2NodeTransforms(nuxt)))
        for (const vue of vuePlugins) {
          vue.api.options = withIslandsV2NodeTransform(nuxt, vue.api.options) as Api['options']
          const previous = vue.applyToEnvironment
          vue.applyToEnvironment = function (environment) {
            if (environment.name === 'nitro') {
              return false
            }
            return previous ? previous.call(this, environment) : true
          }
        }
        if (nitroVue) {
          nitroVue.applyToEnvironment = environment => environment.name === 'nitro'
          plugins.splice(lastIndex + 1, 0, nitroVue, ...IslandsV2Plugins(nuxt))
        } else {
          plugins.splice(lastIndex + 1, 0, ...IslandsV2Plugins(nuxt))
        }
      })
    } else {
      setupIslandsV2NonVite(nuxt)
    }
  },
})

type NodeTransform = NonNullable<NonNullable<NonNullable<Api['options']['template']>['compilerOptions']>['nodeTransforms']>[number]

function withoutIslandsCompiler (options: Api['options'], ssrRuntimeModuleName: string | undefined, islandsTransforms: NodeTransform[]): Api['options'] {
  const compilerOptions = options.template?.compilerOptions
  if (!compilerOptions) {
    return options
  }
  return {
    ...options,
    template: {
      ...options.template,
      compilerOptions: {
        ...compilerOptions,
        nodeTransforms: compilerOptions.nodeTransforms?.filter(transform => !islandsTransforms.includes(transform)),
        ssrRuntimeModuleName,
      },
    },
  }
}

function appliesOutsideClient (plugin: Plugin): boolean {
  const apply = plugin.applyToEnvironment
  if (!apply) {
    return true
  }
  // The builder's split plugins answer synchronously. An async answer is treated as applying.
  const result = typeof apply === 'function' ? apply({ name: 'ssr' } as never) : true
  return result !== false
}

export const nuxtIslandPath = resolve(distDir, 'islands-v2/runtime/nuxt-island')
