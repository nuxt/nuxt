import { addVitePlugin, defineNuxtModule } from '@nuxt/kit'
import { withMatrix } from '../../matrix.ts'

// kept when the dev server restarts
const state = globalThis as { __templateCode?: string }
state.__templateCode ??= process.env.TEMPLATE_CODE ?? 'globalThis.__value = 0'

export default withMatrix({
  modules: [
    defineNuxtModule((_options, nuxt) => {
      const filename = 'global-polyfills.mjs'
      nuxt.hook('app:templates', (app) => {
        const template = app.templates.find(template => template.filename === filename)!
        template.getContents = () => state.__templateCode!
      })
      addVitePlugin({
        name: 'native-dev-runtime',
        configureServer (server) {
          server.middlewares.use('/__transformed', (_req, res) => {
            const { ssr, nitro } = server.environments
            const modules = [ssr, nitro].flatMap(environment => [...environment?.moduleGraph.idToModuleMap.values() ?? []])
            res.end(JSON.stringify(modules.filter(module => module.transformResult).map(module => module.id)))
          })
          server.middlewares.use('/__template', (req, res) => {
            state.__templateCode = decodeURIComponent(req.url!.slice('/?'.length))
            res.end()
            void nuxt.callHook('builder:generateApp', { filter: template => template.filename === filename })
          })
        },
      })
    }),
  ],
  pages: false,
  devtools: { enabled: false },
  compatibilityDate: 'latest',
})
