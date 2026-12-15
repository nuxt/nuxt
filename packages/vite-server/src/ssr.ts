import { resolve } from 'pathe'
import { joinRelativeURL } from 'ufo'
import { addTemplate } from '@nuxt/kit'
import { getServerRuntime, isWithinDir, resolveSpaLoadingTemplate, useServerBuild } from '@nuxt/kit/internal'
import type { NuxtServerRuntime } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import { defu } from 'defu'
import type { Plugin, ViteDevServer } from 'vite'

import { distDir } from './dirs.ts'
import { isPrerendering } from './prerender.ts'
import { addRouteRulesTemplate } from './route-rules.ts'

/** The contract version this builder is written against. */
const SUPPORTED_SERVER_RUNTIME_VERSION = 1

/**
 * Stand up the SSR renderer for the vite server build: the modules it renders with, the
 * entry that creates it, and the environment configuration that compiles it.
 *
 * The server environment is the app build's own ssr environment, with its input replaced
 * by the generated entry: the renderer and the SSR app are bundled together, so the app's
 * entry is reached through the renderer rather than emitted on its own.
 */
export function setupSSR (nuxt: Nuxt, outputDir: string): { entry: string, handler: string, unsupported: string[] } {
  const prerender = isPrerendering(nuxt)

  // statuses whose error page is server-rendered at build time; the remaining fallbacks are
  // written out as an empty shell
  const errorPageOption = nuxt.options.experimental.prerenderErrorPages
  const errorPages = errorPageOption === true ? [404] : errorPageOption || []
  const noSSRRoutes = ['/index.html', '/200.html', '/404.html'].filter(route => !errorPages.includes(Number(route.slice(1, -'.html'.length))))

  const serverRuntime = getServerRuntime({
    phase: prerender ? 'prerender' : 'server',
    overrides: async () => ({
      spaTemplate: JSON.stringify(await resolveSpaLoadingTemplate(nuxt)),
      ...prerender
        ? {
            NUXT_PRERENDER_ERROR_PAGES: JSON.stringify(errorPages),
            NUXT_PRERENDER_NO_SSR_ROUTES: JSON.stringify(noSSRRoutes),
          }
        : {},
    }),
  }, nuxt)

  if (serverRuntime.version !== SUPPORTED_SERVER_RUNTIME_VERSION) {
    throw new Error(`[nuxt:vite-server] This builder renders with v${SUPPORTED_SERVER_RUNTIME_VERSION} of the Nuxt server runtime contract, and Nuxt provides v${serverRuntime.version}. Update \`@nuxt/vite-server\`.`)
  }

  const unsupported = disableUnsupported(nuxt)

  const serverDir = resolve(outputDir, 'server')
  const { entry, handler } = addServerEntry(nuxt, serverRuntime, prerender, addRouteRulesTemplate())

  nuxt.options.vite.plugins ||= []
  nuxt.options.vite.plugins.push(
    AppServerEnvironmentsPlugin(nuxt),
    ServerEnvironmentPlugin(nuxt, serverRuntime, entry, serverDir, prerender),
    BundledVuePlugin(nuxt),
    ServerRuntimeModulesPlugin(nuxt, serverRuntime),
    StaticAssetsURLPlugin(nuxt),
    HandlerImportLogPlugin(handler),
  )

  return { entry, handler, unsupported }
}

/**
 * Names every server environment as one that renders the app, so that the app's own
 * bundler plugins (the virtual file system behind `#build`, and everything else registered
 * with `addVitePlugin()`) apply there too. This builder brings no server runtime, so a
 * server environment a deploy target contributes is a build of the app rather than a
 * service beside it.
 */
function AppServerEnvironmentsPlugin (nuxt: Nuxt): Plugin {
  return {
    name: 'nuxt:vite-server:app-server-environments',
    enforce: 'pre',
    // resolved before any plugin container is created, and so before any scoping check
    configResolved (config) {
      nuxt._appServerEnvironments ??= new Set()
      for (const [name, environment] of Object.entries(config.environments)) {
        if (environment.consumer === 'server') {
          nuxt._appServerEnvironments.add(name)
        }
      }
    },
  }
}

/**
 * The modules the render is reached through. Everything they import is imported by absolute
 * path, so neither needs an alias of its own to resolve.
 *
 * The handler is the render and nothing else, importing no node built-in, so an environment
 * a deploy target owns can build it for whatever it runs on. The entry is what this
 * builder's own environment builds: the handler behind a node server that serves the static
 * output in front of it and listens when it is run as the main module.
 */
function addServerEntry (nuxt: Nuxt, serverRuntime: NuxtServerRuntime, prerender: boolean, routeRules: string): { entry: string, handler: string } {
  const baseURL = () => JSON.stringify(nuxt.options.app.baseURL || '/')

  const { dst: handler } = addTemplate({
    filename: 'vite-server/server-handler.mjs',
    write: true,
    getContents: () => [
      `import { createNuxtRenderer } from ${JSON.stringify(serverRuntime.entry)}`,
      `import { useRuntimeConfig } from ${JSON.stringify(useServerBuild(nuxt).runtime.runtimeConfig)}`,
      `import { createFetchHandler, createRendererOptions } from ${JSON.stringify(resolve(distDir, 'runtime/renderer'))}`,
      `import matchRouteRules from ${JSON.stringify(routeRules)}`,
      ...prerender ? [`import { createPrerenderOptions } from ${JSON.stringify(resolve(distDir, 'runtime/prerender'))}`] : [],
      '',
      `useRuntimeConfig()`,
      `const renderer = createNuxtRenderer(createRendererOptions(useRuntimeConfig, matchRouteRules, ${baseURL()}${prerender ? `, createPrerenderOptions({ sharedData: ${!!nuxt.options.experimental.sharedPrerenderData} })` : ''}))`,
      `export const fetch = createFetchHandler(renderer, matchRouteRules, ${baseURL()})`,
      `export default { fetch }`,
    ].join('\n'),
  })

  // The handler imports the renderer, whose plugins import `nuxt/server`, which resolves to this
  // module: a static import here closes that cycle.
  const loadFetch = `() => import(${JSON.stringify(handler)}).then(module => module.fetch)`

  addTemplate({
    filename: 'vite-server/server.mjs',
    write: true,
    getContents: () => [
      `import match from ${JSON.stringify(routeRules)}`,
      `import { createServerHelpers } from ${JSON.stringify(resolve(distDir, 'runtime/server'))}`,
      '',
      `export * from 'nuxt/internal/server-default'`,
      '',
      `const helpers = createServerHelpers(match, ${loadFetch}, ${baseURL()})`,
      `export const getRouteRules = helpers.getRouteRules`,
      `export const matchRouteRules = helpers.matchRouteRules`,
      `export const serverFetch = helpers.serverFetch`,
    ].join('\n'),
  })

  addTemplate({
    filename: 'vite-server/fetch.mjs',
    write: true,
    getContents: () => [
      `import { createAppFetch } from ${JSON.stringify(resolve(distDir, 'runtime/fetch'))}`,
      '',
      `export const fetch = createAppFetch(${loadFetch})`,
    ].join('\n'),
  })

  const { dst: entry } = addTemplate({
    filename: 'vite-server/server-entry.mjs',
    write: true,
    getContents: () => [
      `import { fetch } from ${JSON.stringify(handler)}`,
      `import { createNodeServer, listen } from ${JSON.stringify(resolve(distDir, 'runtime/node'))}`,
      '',
      `export { fetch }`,
      '',
      // the dev server hands the renderer the module graph its sourcemaps live in
      ...nuxt.options.dev
        ? [`export { setDevErrorContext } from ${JSON.stringify(resolve(distDir, 'runtime/dev-error'))}`, '']
        : [],
      `const server = import.meta.dev ? undefined : createNodeServer({ fetch, publicDir: new URL('../public/', import.meta.url), baseURL: ${baseURL()} })`,
      `export default server`,
      '',
      `if (server && import.meta.main) {`,
      `  listen(server)`,
      `}`,
    ].join('\n'),
  })

  return { entry, handler }
}

/**
 * Configures the environments that render: the defines the renderer must be compiled with,
 * everywhere it is compiled, and for this builder's own environment the server entry as
 * its only input and the output a deployable expects.
 *
 * The input is replaced rather than added to: the app entry the app build would give this
 * environment is reached through the renderer instead, so building it as an entry of its
 * own would emit a second copy of the app.
 *
 * A deploy target that builds its own module as the input keeps it, and reaches the render
 * through `#server-entry`; the environment then emits the target's artifact.
 */
function ServerEnvironmentPlugin (nuxt: Nuxt, serverRuntime: NuxtServerRuntime, entry: string, serverDir: string, prerender: boolean): Plugin {
  return {
    name: 'nuxt:vite-server:server-environment',
    applyToEnvironment: environment => environment.config.consumer === 'server',
    configEnvironment (name, config) {
      if (config.consumer === 'client') { return }

      // `import.meta.prerender` reaching the runtime undefined silently disables payload
      // extraction, so the renderer's defines take precedence over a configured value
      config.define = { ...config.define, ...serverRuntime.defines }

      // a target's environment is built with its own input, output and conditions
      if (name !== 'ssr') { return }

      // the app build's entry is in Nuxt's app directory, and a repeated resolution pass sees
      // the entry substituted below; anything else belongs to a target, whose input vite
      // merges with the app's
      const input = config.build?.rolldownOptions?.input
      const targetEntries = input && typeof input === 'object' && !Array.isArray(input)
        ? Object.entries(input).filter(([, value]) => value !== entry && !isWithinDir(value, nuxt.options.appDir))
        : []

      // server runtimes provide `navigator`; the other browser globals stay `undefined`, which
      // the app relies on and which is what a runtime without them reports
      if (targetEntries.length > 0) {
        delete config.define.navigator
      }

      // only this builder's own environment emits the handler it describes
      if (nuxt.options.dev) { return }

      // mutated rather than returned: vite merges what a plugin returns, and the app
      // entry has to be dropped from the input rather than merged with
      config.build ||= {}
      config.build.outDir = serverDir
      config.build.emptyOutDir = true
      config.build.rolldownOptions ||= {}

      config.build.rolldownOptions.input = targetEntries.length > 0 ? Object.fromEntries(targetEntries) : { index: entry }
      // `nuxt preview` runs `server/index.mjs`, so the entry name is not configurable
      config.build.rolldownOptions.output = {
        ...defu({ chunkFileNames: '_chunks/[name]-[hash].mjs' }, config.build.rolldownOptions.output),
        entryFileNames: 'index.mjs',
      }

      // the output is the deployable: nothing traces `node_modules` into it afterwards, so
      // every dependency is bundled and only node builtins are left as imports
      config.resolve ||= {}
      config.resolve.noExternal = true
      config.resolve.external = []
      // the app builder leaves the specifiers a nitro build resolves for itself external;
      // there is no nitro here to resolve them, and they all resolve through an alias, so
      // the bundle takes them too
      config.build.rolldownOptions.external = []
    },
    // a target can also set the input from a later `configEnvironment` hook
    configResolved (config) {
      if (nuxt.options.dev) { return }
      const input = config.environments.ssr?.build.rolldownOptions.input
      if ((typeof input === 'object' ? Object.values(input) : [input]).some(value => value !== entry)) {
        if (prerender) {
          throw new Error('[nuxt:vite-server] `nuxt generate` cannot prerender through a deploy target: the target owns the server environment and its output is not a node handler. Remove the target, or run `nuxt build`.')
        }
        useServerBuild(nuxt).runtime.handler = undefined
      }
    },
  }
}

/**
 * Drops the report that the handler's dynamic imports leave it in the chunk of its static
 * importer. They break the import cycle through `nuxt/server` rather than split the handler out.
 */
function HandlerImportLogPlugin (handler: string): Plugin {
  let handlerId: string | undefined
  return {
    name: 'nuxt:vite-server:handler-import-log',
    apply: 'build',
    applyToEnvironment: environment => environment.config.consumer === 'server',
    async buildStart () {
      handlerId = (await this.resolve(handler))?.id
    },
    onLog (_level, log) {
      if (log.code === 'INEFFECTIVE_DYNAMIC_IMPORT' && log.id === handlerId) {
        return false
      }
    },
  }
}

const ASSETS_URL_RE = /^(?:globalThis\.)?__(build|public)AssetsURL\(("(?:[^"\\]|\\.)*")\)$/

/**
 * Resolves the asset URLs of the server build at build time, from the `app` runtime config
 * known to the build, so each URL is a constant.
 */
function StaticAssetsURLPlugin (nuxt: Nuxt): Plugin {
  return {
    name: 'nuxt:vite-server:static-assets-url',
    apply: 'build',
    config: {
      order: 'post',
      handler (config) {
        const renderBuiltUrl = config.experimental?.renderBuiltUrl
        if (!renderBuiltUrl) { return }

        config.experimental!.renderBuiltUrl = (filename, context) => {
          const result = renderBuiltUrl(filename, context)
          const match = context.ssr && result && typeof result === 'object' && 'runtime' in result && result.runtime?.match(ASSETS_URL_RE)
          if (!match) { return result }

          const { cdnURL, baseURL, buildAssetsDir } = nuxt.options.runtimeConfig.app
          const path: string = JSON.parse(match[2]!)
          return match[1] === 'build'
            ? joinRelativeURL(cdnURL || baseURL, buildAssetsDir, path)
            : joinRelativeURL(cdnURL || baseURL, path)
        }
      },
    },
  }
}

/**
 * Resolves Vue to its bundler builds for the server bundle.
 *
 * Bundling every dependency means resolving Vue ourselves: its `node` export condition is
 * the CommonJS full build, which carries the template compiler the SSR app never calls
 * (~700kB of it, between `vue` and `vue/server-renderer`) and cannot be tree-shaken
 * through cjs interop. The bundler builds are the same runtime without the compiler.
 */
function BundledVuePlugin (nuxt: Nuxt): Plugin {
  const BUNDLER_BUILDS: Record<string, string> = {
    'vue': 'vue/dist/vue.runtime.esm-bundler.js',
    'vue/server-renderer': '@vue/server-renderer/dist/server-renderer.esm-bundler.js',
  }

  return {
    name: 'nuxt:vite-server:bundled-vue',
    // dev resolves Vue through node, and inlining it into the module graph breaks that
    apply: 'build',
    applyToEnvironment: environment => environment.config.consumer === 'server',
    resolveId: {
      order: 'pre',
      filter: { id: /^vue(?:\/server-renderer)?$/ },
      handler (id, importer) {
        if (nuxt.options.vue.runtimeCompiler) { return }
        return this.resolve(BUNDLER_BUILDS[id]!, importer, { skipSelf: true })
      },
    },
  }
}

/**
 * Resolves the modules of the server runtime for the environment that renders.
 *
 * Every specifier comes from the record, so this plugin never names one: the set is Nuxt's
 * to change. Each body is read when the environment loads it, so a body the renderer
 * derives from the client build is read once the client environment has built.
 *
 * In development, a module registered with `addServerTemplate()` is reloaded when the app
 * templates are regenerated and its contents have changed.
 */
export function ServerRuntimeModulesPlugin (nuxt: Nuxt, serverRuntime: NuxtServerRuntime): Plugin {
  const prefix = '\0nuxt-server-runtime:'
  /** The contents each environment loaded for each server template, by environment name. */
  const loadedTemplates = new Map<string, Map<string, string>>()
  let server: ViteDevServer | undefined

  if (nuxt.options.dev) {
    nuxt.hook('app:templatesGenerated', async () => {
      for (const [name, templates] of loadedTemplates) {
        const environment = server?.environments[name]
        if (!environment) { continue }
        for (const [specifier, loaded] of templates) {
          const code = await serverRuntime.modules[specifier]!.code()
          if (code === loaded) { continue }
          templates.set(specifier, code)
          const module = environment.moduleGraph.getModuleById(prefix + specifier)
          if (module) {
            await environment.reloadModule(module)
          }
        }
      }
    })
  }

  return {
    name: 'nuxt:vite-server:server-runtime',
    applyToEnvironment: environment => environment.config.consumer === 'server',
    configureServer (devServer) {
      server = devServer
    },
    resolveId: {
      order: 'pre',
      handler: id => id in serverRuntime.modules ? prefix + id : undefined,
    },
    load: {
      order: 'pre',
      async handler (id) {
        if (!id.startsWith(prefix)) { return }
        const specifier = id.slice(prefix.length)
        const module = serverRuntime.modules[specifier]
        if (!module) { return }
        const code = await module.code()
        if (nuxt.options.dev && Object.hasOwn(nuxt.options._serverTemplates, specifier)) {
          const { name } = this.environment
          const templates = loadedTemplates.get(name) ?? new Map<string, string>()
          loadedTemplates.set(name, templates.set(specifier, code))
        }
        return { code, map: null }
      },
    },
  }
}

/**
 * Turn off what this build cannot render with, and report it for the builder's warning.
 */
function disableUnsupported (nuxt: Nuxt): string[] {
  const unsupported: string[] = []

  // TODO: the styles map is only final in the ssr environment's `generateBundle`, after
  // the renderer's module for it has been loaded in the same build
  if (nuxt.options.features.inlineStyles) {
    nuxt.options.features.inlineStyles = false
    if (nuxt.options._layers?.some(layer => layer.config.features?.inlineStyles)) {
      unsupported.push('inlined styles (stylesheets are linked instead)')
    }
  }
  if (nuxt.options.experimental.componentIslands && nuxt.options.experimental.componentIslands !== 'auto') {
    unsupported.push('server components and islands')
  }

  return unsupported
}
