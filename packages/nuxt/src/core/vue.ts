import { resolve } from 'pathe'
import { addBuildPlugin, addPluginTemplate, directoryToURL, ensureDependencyInstalled } from '@nuxt/kit'
import { configDiagnostics, resolveVuePackages } from '@nuxt/kit/internal'
import { readPackageJSON } from 'pkg-types'
import type { PackageJson } from 'pkg-types'
import { resolveModulePath } from 'exsolve'
import { satisfies } from 'verkit'
import type { Nuxt } from 'nuxt/schema'

import pagesModule from '../pages/module.ts'
import experimentalPagesModule from '../pages/experimental/module.ts'
import metaModule from '../head/module.ts'
import componentsModule from '../components/module.ts'
import islandsV2Module from '../islands-v2/module.ts'
import { toArray } from '../utils.ts'
import { addAppPlugin } from './builtins.ts'
import type { NuxtFramework } from './framework.ts'
import { checkPeerVersion } from './peer-version.ts'
import { checkVueVersion } from './vue-version.ts'
import { BundledVuePlugin } from './plugins/bundled-vue.ts'
import { VuePackagesBundlerPlugin, VuePackagesPlugin } from './plugins/vue-packages.ts'

export const vueFramework: NuxtFramework = {
  async extendOptions (options) {
    await ensureDependencyInstalled('vue', { rootDir: options.rootDir, searchPaths: [], dev: false })

    options._modules.push(options.experimental.experimentalRouter ? experimentalPagesModule : pagesModule, metaModule, componentsModule, islandsV2Module)

    options.alias['vue-demi'] = resolve(options.appDir, 'compat/vue-demi')
    options.alias['@vue/composition-api'] = resolve(options.appDir, 'compat/capi')
  },

  setup (nuxt) {
    const vuePackages = resolveVuePackages(nuxt)
    addBuildPlugin({
      vite: () => VuePackagesPlugin(vuePackages, { cache: !nuxt.options.dev }),
      webpack: () => VuePackagesBundlerPlugin(vuePackages),
      rspack: () => VuePackagesBundlerPlugin(vuePackages),
    })
    nuxt.hook('nitro:config', (config) => {
      config.rollupConfig ||= {}
      config.rollupConfig.plugins = [VuePackagesPlugin(vuePackages, { cache: !nuxt.options.dev }), ...toArray(config.rollupConfig.plugins || [])]
    })

    if (!nuxt.options.dev && !nuxt.options.vue.runtimeCompiler) {
      addBuildPlugin({ vite: () => BundledVuePlugin() }, { client: false })
      nuxt.hook('nitro:config', (config) => {
        config.rollupConfig ||= {}
        config.rollupConfig.plugins = [...toArray(config.rollupConfig.plugins || []), BundledVuePlugin()]
      })
    }
  },

  async afterModules (nuxt) {
    if (!nuxt.options._prepare) {
      await checkPeerVersion(nuxt, 'vue')
      checkVueVersion(nuxt)
    }

    if (nuxt.options.vue.vapor) {
      if (await vueSupportsVapor(nuxt)) {
        addAppPlugin(nuxt, 'vapor-interop.client')
      } else {
        nuxt.options.vue.vapor = false
        configDiagnostics.NUXT_B5024()
      }
    }

    if (nuxt.options.vue.config && Object.values(nuxt.options.vue.config).some(v => v !== null && v !== undefined)) {
      addPluginTemplate({
        filename: 'vue-app-config.mjs',
        dependsOn: [],
        getContents: () => `
import { defineNuxtPlugin } from '#app/nuxt'
export default defineNuxtPlugin({
  name: 'nuxt:vue-app-config',
  enforce: 'pre',
  setup (nuxtApp) {
    ${Object.keys(nuxt.options.vue.config!).map(k => `    nuxtApp.vueApp.config[${JSON.stringify(k)}] = ${JSON.stringify(nuxt.options.vue.config![k as 'idPrefix'])}`).join('\n')}
  }
})`,
      })
    }
  },
}

async function vueSupportsVapor (nuxt: Nuxt) {
  const path = resolveModulePath('vue/package.json', {
    from: [directoryToURL(nuxt.options.rootDir), directoryToURL(nuxt.options.workspaceDir), import.meta.url],
    try: true,
  })
  if (!path) { return false }
  const { version } = await readPackageJSON(path).catch(() => ({}) as PackageJson)
  return !!version && satisfies(version, '>=3.6.0-rc.6', { includePrerelease: true })
}
