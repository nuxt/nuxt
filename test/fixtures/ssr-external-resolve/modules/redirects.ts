import { addVitePlugin, createResolver, defineNuxtModule } from 'nuxt/kit'

const VIRTUAL_ID = '\0redirect-virtual'

export default defineNuxtModule({
  setup (_options, nuxt) {
    const { resolve } = createResolver(nuxt.options.rootDir)
    const redirects: Record<string, string> = {
      'redirect-to-project': resolve('redirects/project.ts'),
      'redirect-to-esm-package': resolve('node_modules/redirect-target-esm/index.js'),
      'redirect-to-cjs-package': resolve('node_modules/redirect-target-cjs/index.js'),
      'redirect-to-same-package': resolve('node_modules/redirect-to-same-package/redirected.js'),
      'redirect-to-virtual': VIRTUAL_ID,
    }
    addVitePlugin({
      name: 'redirects',
      enforce: 'pre',
      resolveId (id) {
        return redirects[id]
      },
      load (id) {
        if (id === VIRTUAL_ID) {
          return `export const value = 'virtual module'`
        }
      },
    }, { client: false })
  },
})
