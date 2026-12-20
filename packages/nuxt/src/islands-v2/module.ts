import { resolve } from 'pathe'
import { defineNuxtModule } from '@nuxt/kit'
import type { Nuxt, ViteConfig } from '@nuxt/schema'
import type { Plugin } from 'vite'
import type { Api } from '@vitejs/plugin-vue'

import { distDir } from '../dirs.ts'
import { isIslandsV2 } from './options.ts'

export default defineNuxtModule({
  meta: {
    name: 'nuxt:islands-v2',
  },
  async setup (_options, nuxt) {
    if (!isIslandsV2(nuxt.options)) {
      return
    }

    nuxt.options.alias['#islands-v2'] = resolve(distDir, 'islands-v2/runtime')

    const { IslandsV2Plugins, hasActiveIslands, setupIslandsV2NonVite, withIslandsV2CompilerOptions, withIslandsV2NodeTransform } = await import('./plugins/index.ts')

    nuxt.hook('build:before', () => {
      if (!hasActiveIslands(nuxt)) { return }
      withIslandsV2CompilerOptions(nuxt)
    })

    if (nuxt.options.builder === '@nuxt/vite-builder' && !nuxt.options.experimental.viteEnvironmentApi) {
      // The client and server builds each add their `vite:vue` plugin after this hook, from `config.vue`.
      // They share the plugins, as the server manifest reads the chunk paths of the client build.
      let plugins: Plugin[] | undefined
      nuxt.hook('vite:extendConfig', (config) => {
        if (!hasActiveIslands(nuxt)) { return }
        const mutable = config as ViteConfig
        mutable.vue = withIslandsV2NodeTransform(nuxt, mutable.vue)
        mutable.plugins ||= []
        mutable.plugins.push(...plugins ||= IslandsV2Plugins(nuxt))
      })
    } else if (nuxt.options.builder === '@nuxt/vite-builder') {
      nuxt.hook('vite:extend', ({ config }) => {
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
        for (const vue of vuePlugins) {
          vue.api.options = withIslandsV2NodeTransform(nuxt, vue.api.options) as Api['options']
        }
        plugins.splice(lastIndex + 1, 0, ...IslandsV2Plugins(nuxt))
      })
    } else {
      setupIslandsV2NonVite(nuxt)
    }
  },
})

export function resolveNuxtIslandPath (nuxt: Nuxt): string {
  return isIslandsV2(nuxt.options)
    ? resolve(distDir, 'islands-v2/runtime/nuxt-island')
    : resolve(nuxt.options.appDir, 'components/nuxt-island')
}
