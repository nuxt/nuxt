import { addVitePlugin, defineNuxtModule } from '@nuxt/kit'
import { withMatrix } from '../../matrix.ts'

const templates: Record<string, string> = {
  zero: 'globalThis.__value = 0',
  one: 'globalThis.__value = 1',
  two: 'globalThis.__value = 2',
  broken: 'throw new Error("broken")',
}

// kept when the dev server restarts
const state = globalThis as { __template?: string }
state.__template ??= process.env.TEMPLATE ?? 'zero'

export default withMatrix({
  modules: [
    defineNuxtModule((_options, nuxt) => {
      const filename = 'global-polyfills.mjs'
      nuxt.hook('app:templates', (app) => {
        const template = app.templates.find(template => template.filename === filename)!
        template.getContents = () => templates[state.__template!]!
      })
      addVitePlugin({
        name: 'native-dev-runtime',
        configureServer (server) {
          const id = crypto.randomUUID()
          server.middlewares.use('/__server', (_req, res) => { res.end(id) })
          server.middlewares.use('/__transformed', (_req, res) => {
            const { ssr, nitro } = server.environments
            const modules = [ssr, nitro].flatMap(environment => [...environment?.moduleGraph.idToModuleMap.values() ?? []])
            res.end(JSON.stringify(modules.filter(module => module.transformResult).map(module => module.id)))
          })
          server.middlewares.use('/__template', (req, res) => {
            const name = req.url!.slice('/'.length)
            if (!Object.hasOwn(templates, name)) {
              res.statusCode = 404
              res.end()
              return
            }
            state.__template = name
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
