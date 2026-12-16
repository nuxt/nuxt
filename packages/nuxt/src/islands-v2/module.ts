import { resolve } from 'pathe'
import { defineNuxtModule } from '@nuxt/kit'
import { configDiagnostics, getNitroMajor, getServerBuilderMeta } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import type { Plugin } from 'vite'
import type { Api } from '@vitejs/plugin-vue'

import { distDir } from '../dirs.ts'
import { isIslandsV2 } from './options.ts'

export default defineNuxtModule({
  meta: {
    name: 'nuxt:islands-v2',
  },
  async setup (_options, nuxt) {
    if (!isIslandsV2(nuxt.options.experimental.componentIslands)) {
      return
    }

    nuxt.options.alias['#islands-v2'] = resolve(distDir, 'islands-v2/runtime')

    if (nuxt.options.builder !== '@nuxt/vite-builder') {
      throw configDiagnostics.NUXT_B5047({ builder: typeof nuxt.options.builder === 'string' ? nuxt.options.builder : 'a custom builder' }, { method: 'error' })
    }

    // The server builder is loaded before modules, so its meta covers every way it was selected.
    const serverBuilderMeta = getServerBuilderMeta(nuxt)
    if (serverBuilderMeta && getNitroMajor(serverBuilderMeta) === 2) {
      throw configDiagnostics.NUXT_B5051({}, { method: 'error' })
    }

    const { IslandsV2Plugins, withIslandsV2NodeTransform } = await import('./plugins/index.ts')

    nuxt.hook('vite:extend', ({ config }) => {
      const plugins = config.plugins ||= []
      const index = plugins.findIndex(plugin => !!plugin && typeof plugin === 'object' && 'name' in plugin && plugin.name === 'vite:vue')
      if (index === -1) {
        throw new Error('[nuxt] [islands] islands v2 needs the `vite:vue` plugin of `@nuxt/vite-builder`.')
      }
      const vue = plugins[index] as Plugin & { api: Api }
      vue.api.options = withIslandsV2NodeTransform(nuxt, vue.api.options) as Api['options']
      plugins.splice(index + 1, 0, ...IslandsV2Plugins(nuxt))
    })
  },
})

export function resolveNuxtIslandPath (nuxt: Nuxt): string {
  return isIslandsV2(nuxt.options.experimental.componentIslands)
    ? resolve(distDir, 'islands-v2/runtime/nuxt-island')
    : resolve(nuxt.options.appDir, 'components/nuxt-island')
}
