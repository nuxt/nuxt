import { resolveVuePackageImporter, resolveVuePackages, useServerBuild } from '@nuxt/kit/internal'
import { resolveModulePath } from 'exsolve'
import type { Plugin } from 'vite'
import type { Nuxt } from '@nuxt/schema'

/**
 * Resolves `vue` for the dev SSR environment.
 *
 * When Vue is inlined, use the bundler build because the module runner cannot
 * evaluate the CommonJS build re-exported by the Node entry point.
 */
export function InlinedVuePlugin (nuxt: Nuxt): Plugin {
  const vueImporter = nuxt.options.dev && nuxt.options.ssr && useServerBuild(nuxt).buildsSeparately
    ? resolveVuePackageImporter(resolveVuePackages(nuxt), 'vue')
    : undefined
  const nodeVue = vueImporter && resolveModulePath('vue', { from: vueImporter, conditions: ['node', 'import'], try: true })

  return {
    name: 'nuxt:inlined-vue',
    enforce: 'pre',
    apply: 'serve',
    applyToEnvironment: environment => environment.config.consumer === 'server',
    resolveId: {
      filter: { id: /^vue$/ },
      handler (_id, importer) {
        // The separate Node renderer initializes SSR directives on its own Vue instance.
        if (nodeVue) {
          return { id: nodeVue, external: 'absolute' }
        }
        const build = nuxt.options.vue.runtimeCompiler ? 'vue/dist/vue.esm-bundler.js' : 'vue/dist/vue.runtime.esm-bundler.js'
        return this.resolve(build, importer, { skipSelf: true })
      },
    },
  }
}
