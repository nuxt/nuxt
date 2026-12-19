import { existsSync } from 'node:fs'
import { resolve } from 'pathe'
import { addPlugin, addTemplate, addTypeTemplate, addVitePlugin, logger } from '@nuxt/kit'
import { assertSupportedRouteRuleKey, bundlerDiagnostics, hashBuildValue, setServerBuild, useServerBuild } from '@nuxt/kit/internal'
import { defu } from 'defu'
import { resolveModulePath } from 'exsolve'
import { joinURL } from 'ufo'
import type { Nuxt, NuxtServerBuilderMeta } from '@nuxt/schema'

import { distDir } from './dirs.ts'
import { setupSSR } from './ssr.ts'
import { SERVER_ONLY_RULES } from './route-rules.ts'
import { setupDevServer } from './dev.ts'
import { BuildEnvironmentsPlugin, DocumentPlugin, EntryImportMapPlugin, documentPath } from './document.ts'
import { servedDevServerHandlers, unservedServerHandlers } from './handlers.ts'
import { finishStaticOutput, writeStaticOutput } from './output.ts'
import { RUNTIME_CONFIG_ID, RuntimeConfigPlugin } from './runtime-config.ts'
import { SpaDocumentPlugins, rendersSpaDocument } from './spa-document.ts'
import { SpaCspPlugin } from './spa-csp.ts'
import { isPrerendering, manifestTimestamp, prerenderRoutes, writeAppManifest } from './prerender.ts'
import { DeployTargetPlugin } from './target.ts'

export const meta: NuxtServerBuilderMeta = {
  contract: 1,
  serverApis: ['nuxt'],
  serverBuild: 'environment',
}

/**
 * Experimental server builder implemented with Vite alone.
 *
 * It builds the client and emits a document for it: with `ssr: false` that is a complete
 * static SPA. With SSR enabled it also builds a server from the Nuxt SSR renderer, whose
 * entry exports a web-standard `{ fetch }` and, on node, serves the static output in
 * front of it.
 *
 * `nuxt generate` crawls that server at the end of the build, leaving the public directory
 * as the whole deployable.
 *
 * With SSR enabled, server handlers registered for the `nuxt` server API are served in front
 * of the renderer: in development, from the built server, and while prerendering.
 *
 * Features that need a server runtime are unsupported: server middleware, server handlers
 * without a `nuxt` variant, the `server/` directory, server plugins, route rules an HTTP
 * layer answers (caching, proxying, CORS), and composables that need more of a request than
 * the platform provides. Modules work to the extent that they do not require one:
 * `useNitro()` throws and the `nitro:config` / `nitro:init` hooks never fire.
 */
export function bundle (nuxt: Nuxt): Promise<void> {
  const outputDir = resolve(nuxt.options.rootDir, nuxt.options.nitro.output?.dir || '.output')

  // a deploy target resolves its own configuration file, and the paths written inside it,
  // from vite's root, and writes its artifact to the `build.outDir` the environments this
  // builder does not configure inherit; both of Nuxt's defaults for those are inside `srcDir`
  nuxt.options.vite.root ??= nuxt.options.rootDir
  nuxt.options.vite.build.outDir ||= outputDir
  const document = documentPath(nuxt.options.vite.root)

  let publicDir = resolve(outputDir, 'public')
  const ssr = nuxt.options.ssr !== false
  const prerender = isPrerendering(nuxt)
  const handler = ssr && !nuxt.options.dev ? resolve(outputDir, 'server/index.mjs') : undefined
  const deployTarget = ssr && !prerender ? DeployTargetPlugin(nuxt) : undefined

  setServerBuild({
    name: 'vite',
    label: ssr ? 'Vite server' : 'Vite SPA',
    target: () => deployTarget?.target(),
    targetLabel: 'deploy target',
    output: { dir: () => outputDir, publicDir: () => publicDir, serverDir: () => resolve(outputDir, 'server') },
    capabilities: { server: ssr && !prerender, dev: true },
    // neither `nitro` nor `nitro/runtime-config` resolves in a build without nitro
    runtime: {
      fetch: ssr ? resolve(nuxt.options.buildDir, 'vite-server/fetch.mjs') : resolve(distDir, 'runtime/fetch'),
      runtimeConfig: RUNTIME_CONFIG_ID,
      server: ssr ? resolve(nuxt.options.buildDir, 'vite-server/server.mjs') : undefined,
      // the emitted entry, which only exists once a build has run
      handler,
    },
    // read at preview time, so a project that has run both `nuxt build` and `nuxt generate`
    // previews whichever is on disk
    preview: {
      command: () => handler && existsSync(handler) ? 'node ./server/index.mjs' : undefined,
      staticDir: () => publicDir,
    },
    // the server output is the ssr environment's own, unless a deploy target builds it
    getServerBuildCacheKey: async (environment) => {
      if (environment.name !== 'ssr' || !handler || useServerBuild(nuxt).runtime.handler === undefined) {
        return undefined
      }
      const { define, resolve, build } = environment.config
      const { plugins: _plugins, ...rolldownOptions } = build.rolldownOptions
      const serverTemplates: Array<[string, string]> = []
      for (const id of Object.keys(nuxt.options._serverTemplates).sort()) {
        const template = nuxt.options._serverTemplates[id]!
        serverTemplates.push([id, typeof template === 'function' ? await template() : template])
      }
      return hashBuildValue({
        environment: { define, resolve, build: { ...build, rolldownOptions } },
        runtimeConfig: nuxt.options.runtimeConfig,
        serverTemplates,
        prerender,
      }, nuxt.options.buildDir)
    },
  }, nuxt)

  const server = ssr ? setupSSR(nuxt, outputDir) : undefined

  if (server) {
    addServerEntryAlias(nuxt, server.handler)
  }

  for (const key in nuxt.options.routeRules) {
    assertSupportedRouteRuleKey(key, 'any')
  }

  warnExperimental(nuxt, { ssr, unsupported: server?.unsupported ?? [] })

  setupAppManifest(nuxt, prerender)

  // Registered at the root rather than through `addVitePlugin`, which scopes plugins to
  // an environment, where an app-level `buildApp` hook is never called.
  nuxt.options.vite.plugins.push(BuildEnvironmentsPlugin(nuxt), RuntimeConfigPlugin(nuxt))
  if (deployTarget) {
    nuxt.options.vite.plugins.push(deployTarget.plugin)
  }

  if (rendersSpaDocument(nuxt)) {
    nuxt.options.vite.plugins.push(...SpaDocumentPlugins(nuxt))
  }

  if (!nuxt.options.dev) {
    // the document is a real HTML build input, so vite links the entry chunk, injects its
    // stylesheets and module preloads, and runs the `transformIndexHtml` hook of every
    // configured plugin over it
    //
    // the client build writes straight into the public directory of the output, so that a
    // target reading the client environment's `outDir` finds the deployable assets there
    const client = defu(nuxt.options.vite.$client, {
      build: {
        outDir: publicDir,
        emptyOutDir: true,
        rolldownOptions: { input: { index: document } },
      },
    })

    // the client output directory belongs to the build rather than to the project: it is
    // the directory `output.publicDir()` reports and the one the output is finished in
    // place from, so a configured value is reported and replaced rather than merged
    if (resolve(nuxt.options.rootDir, client.build.outDir) !== publicDir) {
      if (buildsOrServes(nuxt)) {
        bundlerDiagnostics.NUXT_B7024({ outDir: client.build.outDir, publicDir })
      }
      client.build.outDir = publicDir
    }

    // an input that is not a set of named inputs replaces the document rather than adding
    // to it, and takes the app entry with it, so it is reported and replaced too
    const input = client.build.rolldownOptions.input
    if (typeof input !== 'object' || Array.isArray(input)) {
      if (buildsOrServes(nuxt)) {
        bundlerDiagnostics.NUXT_B7025({ input: JSON.stringify(input) })
      }
      client.build.rolldownOptions.input = { index: document }
    }

    nuxt.options.vite.$client = client
    // Deployment plugins can redirect client output during Vite config resolution.
    // Finalize the resolved assets instead of a stale default output directory, unless
    // Nuxt's own node server serves them from `../public/` next to itself.
    nuxt.options.vite.plugins.push({
      name: 'nuxt:vite-server:client-output',
      enforce: 'post',
      configResolved (config) {
        if (useServerBuild(nuxt).runtime.handler !== undefined) { return }
        const outDir = config.environments?.client?.build?.outDir
        if (outDir) {
          publicDir = resolve(config.root, outDir)
        }
      },
    })
    addVitePlugin(() => [
      DocumentPlugin(nuxt, document),
      EntryImportMapPlugin(),
      ...(!ssr && nuxt.options.csp && nuxt.options.csp.enabled ? [SpaCspPlugin(nuxt, () => publicDir)] : []),
    ], { server: false })
  }

  if (nuxt.options.dev) {
    addPlugin(resolve(nuxt.options.appDir, 'plugins/dev-error-overlay.client'))
    setupDevServer(nuxt, document, server?.entry)
  } else {
    nuxt.hook('build:done', async () => {
      await writeStaticOutput(nuxt, publicDir, { ssr })
      if (!prerender || !handler) { return }

      const routes = await prerenderRoutes(nuxt, { publicDir, handler })
      if (nuxt.options.experimental.appManifest) {
        await writeAppManifest(nuxt, publicDir, routes)
      }
      await finishStaticOutput(outputDir)
    })
  }

  return Promise.resolve()
}

/**
 * Resolves `#server-entry` to the render as a module for a deploy target's own environment
 * to build, so that the app is compiled with that target's export conditions and nothing
 * spells a path inside the build directory. In development, the target's environment runs it
 * from its own module graph.
 */
function addServerEntryAlias (nuxt: Nuxt, entry: string): void {
  nuxt.options.alias['#server-entry'] = entry

  addTypeTemplate({
    filename: 'types/server-entry.d.ts',
    getContents: () => [
      `declare module '#server-entry' {`,
      `  export const fetch: (request: Request) => Promise<Response>`,
      `  const handler: { fetch: typeof fetch }`,
      `  export default handler`,
      `}`,
      '',
    ].join('\n'),
  }, { nuxt: true, node: true, shared: true })
}

/**
 * The manifest is a static asset naming the prerendered routes, so the client knows which
 * of them have a payload file. A build that does not prerender has nothing to put in it.
 */
function setupAppManifest (nuxt: Nuxt, prerender: boolean): void {
  if (!prerender || !nuxt.options.experimental.appManifest) {
    nuxt.options.experimental.appManifest = false
    nuxt.options.alias['#app-manifest'] = resolveModulePath('mocked-exports/empty', { from: import.meta.url })
    return
  }

  const buildId = nuxt.options.runtimeConfig.app.buildId || nuxt.options.buildId
  nuxt.options.runtimeConfig.app = { ...nuxt.options.runtimeConfig.app, buildId }

  // the bundle inlines an empty list: the crawl that discovers the routes runs afterwards
  const { dst } = addTemplate({
    filename: 'vite-server/app-manifest.json',
    write: true,
    getContents: () => JSON.stringify({ id: buildId, timestamp: manifestTimestamp(nuxt), prerendered: [] }),
  })
  nuxt.options.alias['#app-manifest'] = dst

  nuxt.options.prerender.ignore ||= []
  nuxt.options.prerender.ignore.push(joinURL(nuxt.options.app.baseURL, nuxt.options.app.buildAssetsDir, 'builds'))
}

/**
 * Whether this load builds or serves the project. `nuxt prepare` only generates types, and
 * `@nuxt/test-utils` loads a project to read its Vite config, so neither should report the shape
 * of a build.
 */
function buildsOrServes (nuxt: Nuxt): boolean {
  return !nuxt.options._prepare && !nuxt.options.test
}

function warnExperimental (nuxt: Nuxt, build: { ssr: boolean, unsupported: string[] }) {
  if (!buildsOrServes(nuxt)) { return }

  const unsupported = [...build.unsupported]

  unsupported.push(...unservedServerHandlers(nuxt, build.ssr))
  const routeRules = Object.values(nuxt.options.routeRules || {})
  const ignoredRules = [...new Set(routeRules.flatMap(rules => Object.keys(rules || {}).filter(key => SERVER_ONLY_RULES.has(key))))]
  if (ignoredRules.length) {
    unsupported.push(`route rules needing an HTTP layer (${ignoredRules.sort().map(rule => `\`${rule}\``).join(', ')})`)
  }
  const wantsPrerender = nuxt.options.prerender.routes?.length
    || nuxt.options.prerender.crawlLinks
    || routeRules.some(rules => rules?.prerender)
  if (!isPrerendering(nuxt) && wantsPrerender) {
    unsupported.push('prerendering (run `nuxt generate` for a prerendered build)')
  }
  if (nuxt.options.dev && nuxt.options.devServerHandlers.length > servedDevServerHandlers(nuxt).length) {
    unsupported.push('dev server handlers')
  }

  const what = !build.ssr
    ? 'builds a static SPA and ships no server'
    : isPrerendering(nuxt)
      ? 'prerenders with the Nuxt SSR renderer and ships no server'
      : 'renders with the Nuxt SSR renderer and brings no server runtime of its own'

  logger.warn([
    `\`@nuxt/vite-server\` is experimental. It ${what}.`,
    unsupported.length ? ` Unsupported in this build, and ignored: ${unsupported.join(', ')}.` : '',
  ].join(''))
}
