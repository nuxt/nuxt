import { withMatrix } from '../../matrix.ts'

export default withMatrix({
  pages: false,
  devtools: { enabled: false },
  compatibilityDate: 'latest',
  vite: {
    plugins: [{
      name: 'transformed-files',
      configureServer (server) {
        server.middlewares.use('/__transformed', (_req, res) => {
          const modules = [...server.environments.nitro?.moduleGraph.idToModuleMap.values() ?? []]
          res.end(JSON.stringify(modules.filter(module => module.transformResult).map(module => module.id)))
        })
      },
    }],
  },
})
