import { addAppServerEnvironment, addRsbuildPlugin, addVitePlugin, defineNuxtModule, extendRsbuildConfig } from '@nuxt/kit'
import { join } from 'pathe'

const MARKER_ID = '#og-marker'

/**
 * Adds an `og` server environment that renders a component of the app to HTML,
 * the way a module rendering components to images would.
 */
export default defineNuxtModule({
  meta: { name: 'og' },
  setup (_options, nuxt) {
    const entry = join(nuxt.options.srcDir, 'og/entry.ts')
    const outDir = join(nuxt.options.buildDir, 'og')

    addAppServerEnvironment('og')

    // each builder only calls its own hooks
    addVitePlugin({
      name: 'og:environment',
      config () {
        return {
          environments: {
            og: {
              consumer: 'server',
              resolve: { noExternal: true },
              build: {
                outDir,
                emptyOutDir: true,
                rolldownOptions: {
                  input: { entry },
                  output: { entryFileNames: '[name].mjs' },
                },
              },
            },
          },
        }
      },
      // the server builder decides which environments it builds
      buildApp: {
        order: 'post',
        async handler (builder) {
          const og = builder.environments.og
          if (og && !og.isBuilt) {
            await builder.build(og)
          }
        },
      },
    })

    addVitePlugin({
      name: 'og:marker',
      resolveId: id => id === MARKER_ID ? '\0' + MARKER_ID : undefined,
      load: id => id === '\0' + MARKER_ID ? 'export default "only in og"' : undefined,
    }, { env: 'og' })

    extendRsbuildConfig((config) => {
      config.environments ||= {}
      config.environments.og = {
        source: { entry: { entry: { import: [entry], html: false } } },
        output: {
          target: 'node',
          module: true,
          minify: false,
          emitAssets: false,
          distPath: { root: outDir, js: '', jsAsync: '' },
          filename: { js: '[name].mjs' },
        },
        splitChunks: false,
      }
    })

    addRsbuildPlugin({
      name: 'og:marker',
      setup (api) {
        api.modifyEnvironmentConfig((config, { mergeEnvironmentConfig }) => mergeEnvironmentConfig(config, {
          resolve: { alias: { [MARKER_ID]: join(nuxt.options.srcDir, 'og/marker.ts') } },
        }))
      },
    }, { env: 'og' })
  },
})
