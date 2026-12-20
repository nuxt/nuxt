import { existsSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { createBuilder, createServer, mergeConfig, resolveConfig } from 'vite'
import type * as vite from 'vite'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'pathe'
import type { Nuxt, NuxtBuilder, ViteConfig } from '@nuxt/schema'
import { createIsIgnored, getLayerDirectories, logger, recoverThrottledChanges, resolvePath, tryUseNitro } from '@nuxt/kit'
import type { PreRenderedAsset } from 'rolldown'
import vuePlugin from '@vitejs/plugin-vue'
import { joinURL, withTrailingSlash, withoutLeadingSlash, withoutTrailingSlash } from 'ufo'
import { filename } from 'pathe/utils'
import { resolveModulePath } from 'exsolve'
import { resolveAppEntry, resolveVuePackages, useServerBuild } from '@nuxt/kit/internal'

import { buildClient } from './client.ts'
import { buildServer } from './server.ts'
import { ssr, ssrEnvironment } from './shared/server.ts'
import { clientEnvironment } from './shared/client.ts'
import { resolveCSSOptions } from './css.ts'
import { createViteLogger, logLevelMap } from './utils/logger.ts'
import { DevErrorsDevToolsPlugin, DevErrorsPlugin, DevRequestErrorsPlugin, createDevErrorReporter, getDevErrorReporter, reportTransformError, setDevErrorReporter } from './dev-errors.ts'
import { createSourcemapIgnoreList, getAncestorModulesDirs, removeNestedDirs, sanitizeFilePath } from './utils/index.ts'
import { OptimizeDepsHintPlugin, optimizerCallbacks, userOptimizeDepsInclude } from './plugins/optimize-deps-hint.ts'

import { SSRStylesPlugin } from './plugins/ssr-styles.ts'
import { buildConcurrently, needsBuild } from './parallel-build.ts'
import { VueJsxPlugin } from './plugins/vue-jsx.ts'
import { PublicDirsPlugin } from './plugins/public-dirs.ts'
import { ReplacePlugin } from './plugins/replace.ts'
import { OptimizeDepsPlugin } from './plugins/optimize-deps.ts'
import { distDir } from './dirs.ts'
import { SourcemapPreserverPlugin } from './plugins/sourcemap-preserver.ts'
import { TransformCachePlugin } from './plugins/transform-cache.ts'
import { trackSfcDeps } from './utils/sfc-deps.ts'
import { cacheSfcParse } from './utils/sfc-parse-cache.ts'
import { DevStyleSSRPlugin } from './plugins/dev-style-ssr.ts'
import { DecoratorsPlugin } from './plugins/decorators.ts'
import { RuntimePathsPlugin } from './plugins/runtime-paths.ts'
import { ModulePreloadPolyfillPlugin } from './plugins/client-entry-import.ts'
import { StableEntryPlugin } from './plugins/stable-entry.ts'
import { CompileHintsPlugin } from './plugins/compile-hints.ts'
import { ClientChunksPlugin } from './plugins/client-chunks.ts'
import { VitePluginCheckerPlugin } from './plugins/vite-plugin-checker.ts'
import { AnalyzePlugin } from './plugins/analyze.ts'
import { DevServerPlugin } from './plugins/dev-server.ts'
import { TemplateHMRPlugin } from './plugins/template-hmr.ts'
import { EnvironmentsPlugin } from './plugins/environments.ts'
import { ViteNodePlugin } from './plugins/vite-node.ts'
import { ServerEntryPlugin } from './plugins/server-entry.ts'
import { ClientManifestPlugin } from './plugins/client-manifest.ts'
import { ResolveDeepImportsPlugin } from './plugins/resolve-deep-imports.ts'
import { ResolveExternalsPlugin } from './plugins/resolved-externals.ts'
import { InlinedVuePlugin } from './plugins/inlined-vue.ts'
import { PerfPlugin } from './plugins/perf.ts'
import { BuildReportPlugin } from './plugins/build-report.ts'
import { isNavigationRequest, warmupViteServer } from './utils/warmup.ts'

export const bundle: NuxtBuilder['bundle'] = async (nuxt) => {
  nuxt.options.modulesDir.push(distDir)

  const nitro = nuxt.options.dev ? tryUseNitro() : undefined
  if (nitro) {
    nitro.options.alias['#vite-node'] = resolve(distDir, 'vite-node')
  }

  const allowDirs = nuxt.options.dev
    ? removeNestedDirs([
        nuxt.options.appDir,
        nuxt.options.workspaceDir,
        ...nuxt.options.modulesDir,
        ...getAncestorModulesDirs(nuxt.options.rootDir),
        ...getLayerDirectories(nuxt).map(d => d.root),
        ...Object.values(nuxt.apps).flatMap(app => [
          ...app.components.map(c => dirname(c.filePath)),
          ...app.plugins.map(p => dirname(p.src)),
          ...app.middleware.map(m => dirname(m.path)),
          ...Object.values(app.layouts || {}).map(l => dirname(l.file)),
          dirname(nuxt.apps.default!.rootComponent!),
          dirname(nuxt.apps.default!.errorComponent!),
        ]),
      ]).filter(d => existsSync(d))
    : []

  const { $client, $server, ...viteConfig } = nuxt.options.vite

  const vueDir = resolveVuePackages(nuxt).dirs.vue
  const compilerSfc = !viteConfig.vue?.compiler && vueDir
    ? resolveModulePath('vue/compiler-sfc', { from: vueDir + '/', try: true })
    : undefined

  const [entry, compiler, css, fsDeny] = await Promise.all([
    resolvePath(resolveAppEntry(nuxt)),
    compilerSfc ? import(pathToFileURL(compilerSfc).href) : viteConfig.vue?.compiler,
    resolveCSSOptions(nuxt),
    nuxt.options.dev
      ? (async () => {
          // a configured `server.fs.deny` replaces Vite's defaults
          const defaultDeny = viteConfig.server?.fs?.deny ? [] : await resolveDefaultFsDeny(nuxt.options.rootDir)
          return [...defaultDeny, '**/app-secret', ...getServerOutputDeny(nuxt, nitro?.options.output)]
        })()
      : Promise.resolve(undefined),
  ])
  if (compiler) {
    viteConfig.vue = { ...viteConfig.vue, compiler: cacheSfcParse(nuxt, trackSfcDeps(nuxt, compiler)) }
  }

  const mockEmpty = resolveModulePath('mocked-exports/empty', { from: import.meta.url })

  const helper = nuxt.options.nitro.imports !== false ? '' : 'globalThis.'

  const isIgnored = createIsIgnored(nuxt)
  const serverEntry = nuxt.options.ssr ? entry : await resolvePath(resolve(nuxt.options.appDir, 'entry-spa'))

  // https://github.com/vitejs/vite/blob/main/packages/vite/src/node/build.ts#L464-L478
  const assetFileNames = nuxt.options.dev
    ? undefined
    : (chunk: PreRenderedAsset) => withoutLeadingSlash(join(nuxt.options.app.buildAssetsDir, `${sanitizeFilePath(filename(chunk.names[0]!))}.[hash].[ext]`))

  // production bundles are reported through the `build:environment:*` hooks, so Vite only
  // prints warnings and errors unless the project sets a level itself
  const reportsBuild = !nuxt.options.dev && nuxt.options.logLevel !== 'silent' && !viteConfig.logLevel

  const config: vite.InlineConfig = mergeConfig(
    {
      base: nuxt.options.dev
        ? joinURL(nuxt.options.app.baseURL.replace(/^\.\//, '/') || '/', nuxt.options.app.buildAssetsDir)
        : undefined,
      logLevel: reportsBuild ? 'warn' : logLevelMap[nuxt.options.logLevel] ?? logLevelMap.info,
      experimental: {
        renderBuiltUrl: (filename, { type, hostType, ssr }) => {
          if (hostType !== 'js') {
            // In CSS we only use relative paths until we craft a clever runtime CSS hack
            return { relative: true }
          }
          if (!ssr) {
            if (type === 'asset') {
              return { relative: true }
            }
            return { runtime: `globalThis.__publicAssetsURL(${JSON.stringify(filename)})` }
          }
          if (type === 'public') {
            return { runtime: `${helper}__publicAssetsURL(${JSON.stringify(filename)})` }
          }
          if (type === 'asset') {
            const relativeFilename = filename.replace(withTrailingSlash(withoutLeadingSlash(nuxt.options.app.buildAssetsDir)), '')
            return { runtime: `${helper}__buildAssetsURL(${JSON.stringify(relativeFilename)})` }
          }
        },
      },
      ...nuxt.options.experimental.viteEnvironmentApi
        ? {
            builder: {
              async buildApp (builder) {
                const { client, ssr } = builder.environments
                if (!nuxt.options.dev && nuxt.options.experimental.parallelBuild && client && ssr && needsBuild(client) && needsBuild(ssr)) {
                  await buildConcurrently(nuxt, builder, client, ssr)
                }

                // run serially to preserve the order of client, server builds
                const environments = Object.values(builder.environments)
                for (const environment of environments) {
                  if (!needsBuild(environment)) { continue }
                  logger.restoreAll()
                  try {
                    await builder.build(environment)
                  } finally {
                    logger.wrapAll()
                  }
                  await nuxt.callHook('vite:compiled')
                }
              },
            },
            environments: {
              client: {
                consumer: 'client',
                keepProcessEnv: false,
                dev: {
                  warmup: warmupEntries(nuxt, entry),
                  ...nuxt.options.future.compatibilityVersion < 5
                    ? { sourcemap: { css: !!nuxt.options.sourcemap.client } }
                    : {},
                },
                ...clientEnvironment(nuxt, entry),
              },
              ssr: {
                consumer: 'server',
                dev: {
                  warmup: warmupEntries(nuxt, serverEntry),
                },
                ...ssrEnvironment(nuxt, serverEntry),
              },
            },
            ssr: ssr(nuxt),
          }
        : {},
      resolve: {
        alias: {
          [basename(nuxt.options.dir.assets)]: resolve(nuxt.options.srcDir, nuxt.options.dir.assets),
          ...nuxt.options.alias,
          '#app': nuxt.options.appDir,
          'web-streams-polyfill/ponyfill/es2018': mockEmpty,
          // Cannot destructure property 'AbortController' of ..
          'abort-controller': mockEmpty,
        },
        dedupe: [
          'vue',
        ],
      },
      css,
      define: {
        __NUXT_VERSION__: JSON.stringify(nuxt._version),
        __NUXT_ASYNC_CONTEXT__: nuxt.options.experimental.asyncContext,
      },
      build: {
        copyPublicDir: false,
        reportCompressedSize: reportsBuild ? false : undefined,
        rolldownOptions: {
          output: {
            sourcemapIgnoreList: createSourcemapIgnoreList(nuxt.options.buildDir),
            sanitizeFileName: sanitizeFilePath,
            assetFileNames,
          },
        },

        // TODO: https://github.com/rolldown/rolldown/issues/5799 for ignored fn
        watch: { exclude: [...nuxt.options.ignore, /[\\/]node_modules[\\/]/] },
      },
      worker: {
        rolldownOptions: {
          output: {
            // matching the main build ensures assets shared with workers are emitted only once
            assetFileNames,
            sanitizeFileName: sanitizeFilePath,
          },
        },
      },
      plugins: [
        // per-plugin timing when profiling is enabled
        PerfPlugin(nuxt),
        BuildReportPlugin(nuxt),
        // add resolver for modules used in virtual files
        ResolveDeepImportsPlugin(nuxt),
        ResolveExternalsPlugin(nuxt),
        ...nuxt.options.experimental.viteEnvironmentApi
          ? [
              InlinedVuePlugin(nuxt),
              vuePlugin(viteConfig.vue),
              VueJsxPlugin(viteConfig.vueJsx, nuxt.options.experimental.decorators),
              ClientManifestPlugin(nuxt),
              // After ClientManifestPlugin so its dev `clientManifest` override wins.
              ViteNodePlugin(nuxt),
              DevServerPlugin(nuxt),
              TemplateHMRPlugin(nuxt),
            ]
          : [],
        // lower decorators after Vue SFC compilation and TypeScript stripping
        DecoratorsPlugin(nuxt),
        // add resolver for files in public assets directories
        PublicDirsPlugin({
          dev: nuxt.options.dev,
          baseURL: nuxt.options.app.baseURL,
        }),
        ReplacePlugin(),
        OptimizeDepsPlugin(nuxt),
        SSRStylesPlugin(nuxt),
        ServerEntryPlugin(nuxt, serverEntry),
        EnvironmentsPlugin(nuxt),
        TransformCachePlugin(nuxt),
        ...nuxt.options.experimental.viteEnvironmentApi
          ? [
              // Add type-checking
              VitePluginCheckerPlugin(nuxt),

              // tell rollup's nitro build about the original sources of the generated vite server build
              SourcemapPreserverPlugin(nuxt),

              // client-only plugins
              DevStyleSSRPlugin({
                srcDir: nuxt.options.srcDir,
                buildAssetsURL: joinURL(nuxt.options.app.baseURL, nuxt.options.app.buildAssetsDir),
              }),
              RuntimePathsPlugin(),
              ModulePreloadPolyfillPlugin(),
              // ensure changes in chunks do not invalidate whole build
              StableEntryPlugin(nuxt),
              CompileHintsPlugin(nuxt),
              ClientChunksPlugin(nuxt),
              AnalyzePlugin(nuxt),
              OptimizeDepsHintPlugin(nuxt),
            ]
          : [],
      ],
      appType: 'custom',
      server: {
        middlewareMode: true,
        allowedHosts: nuxt.options.devServer.allowedHosts,
        watch: { ...nuxt.options.watchers.chokidar, ignored: [isIgnored, /[\\/]node_modules[\\/]/] },
        fs: {
          allow: allowDirs,
          deny: fsDeny,
        },
      },
    } satisfies ViteConfig,
    nuxt.options.experimental.viteEnvironmentApi
      ? mergeConfig(viteConfig, {
          environments: {
            ssr: $server,
            client: $client,
          },
        })
      : viteConfig,
  )

  if (Array.isArray(config.server?.allowedHosts)) {
    config.server.allowedHosts = [...new Set(config.server.allowedHosts)]
  }

  // In build mode we explicitly override any vite options that vite is relying on
  // to detect whether to inject production or development code (such as HMR code)
  if (!nuxt.options.dev) {
    config.server!.watch = undefined
    config.build!.watch = undefined
  }

  userOptimizeDepsInclude.set(nuxt, [...((config.optimizeDeps?.include as string[]) || [])])

  if (nuxt.options.dev) {
    setDevErrorReporter(nuxt, createDevErrorReporter(nuxt, { print: rendered => logger.log(rendered) }))
  }

  const ctx = { nuxt, entry, config: config as ViteConfig }
  await nuxt.callHook('vite:extend', ctx)

  if (nuxt.options.experimental.viteEnvironmentApi) {
    await handleEnvironments(nuxt, config, entry, serverEntry)
  } else {
    await handleSerialBuilds(nuxt, ctx)
  }
}

async function handleEnvironments (nuxt: Nuxt, config: vite.InlineConfig, entry: string, serverEntry: string) {
  const callbacks = optimizerCallbacks.get(nuxt)
  const devErrors = getDevErrorReporter(nuxt)
  config.customLogger = createViteLogger(config, {
    onNewDeps: callbacks?.onNewDeps,
    onStaleDep: callbacks?.onStaleDep,
    onTransformError: reportTransformError(devErrors),
  })
  config.configFile = false
  if (devErrors) {
    const { CheckerBridgePlugin } = await import('./checker-bridge.ts')
    config.plugins!.push(DevErrorsPlugin(devErrors), DevRequestErrorsPlugin(devErrors), await DevErrorsDevToolsPlugin(nuxt, devErrors), CheckerBridgePlugin(devErrors))
    const vue = (config.plugins as unknown[]).flat(Infinity).find((plugin): plugin is vite.Plugin => !!plugin && typeof plugin === 'object' && 'name' in plugin && plugin.name === 'vite:vue')
    if (vue) {
      const { VueCompilerWarningsPlugin } = await import('./vue-compiler-warnings.ts')
      config.plugins!.push(VueCompilerWarningsPlugin(nuxt, vue, devErrors))
    }
  }

  for (const environment of ['client', 'ssr']) {
    const environments = { [environment]: config.environments![environment]! }
    const strippedConfig = { ...config, environments } as ViteConfig
    const ctx = { isServer: environment === 'ssr', isClient: environment === 'client' }
    await nuxt.hooks.callHook('vite:extendConfig', strippedConfig, ctx)
    await nuxt.hooks.callHook('vite:configResolved', strippedConfig, ctx)
  }

  if (!nuxt.options.dev) {
    const builder = await createBuilder(config)
    await builder.buildApp()
    return
  }

  nuxt._perf?.startPhase('vite:dev-server')
  await withLogs(async () => {
    const server = await createServer(config)
    const disposeWatchRecovery = recoverThrottledChanges(server.watcher)
    nuxt.hook('close', () => {
      disposeWatchRecovery()
      return server.close()
    })
    await server.environments.ssr.pluginContainer.buildStart({})
    startWarmup(nuxt, server, [
      { label: 'server', environment: server.environments.ssr as vite.DevEnvironment, entries: [serverEntry] },
      { label: 'client', environment: server.environments.client as vite.DevEnvironment, entries: [entry] },
    ])
  }, 'Vite dev server built')
  nuxt._perf?.endPhase('vite:dev-server')
}

export interface ViteBuildContext {
  nuxt: Nuxt
  config: ViteConfig
  entry: string
  clientServer?: vite.ViteDevServer
  ssrServer?: vite.ViteDevServer
}

async function handleSerialBuilds (nuxt: Nuxt, ctx: ViteBuildContext) {
  nuxt._perf?.startPhase(`vite:client`)
  await withLogs(() => buildClient(nuxt, ctx), 'Vite client built', nuxt.options.dev)
  nuxt._perf?.endPhase(`vite:client`)
  nuxt._perf?.startPhase(`vite:server`)
  await withLogs(() => buildServer(nuxt, ctx), 'Vite server built', nuxt.options.dev)
  nuxt._perf?.endPhase(`vite:server`)

  if (ctx.clientServer && ctx.ssrServer) {
    startWarmup(nuxt, ctx.clientServer, [
      { label: 'server', environment: ctx.ssrServer.environments.ssr as vite.DevEnvironment, entries: [ctx.entry] },
      { label: 'client', environment: ctx.clientServer.environments.client as vite.DevEnvironment, entries: [ctx.entry] },
    ])
  }
}

const WARMUP_MAX_MODULES = 5000
const WARMUP_MAX_DURATION = 20_000
// the part of that budget kept for the client crawl, so a slow server graph does not leave the client graph cold.
// It only has to reach the app entry: vite pre-transforms the static imports of each module it transforms.
const WARMUP_CLIENT_MIN_DURATION = 2_000

function warmupEntries (nuxt: Nuxt, entry: string) {
  return nuxt.options.vite.warmupEntry === false ? [] : [entry]
}

interface WarmupCrawl {
  label: string
  environment: vite.DevEnvironment
  entries: string[]
}

/**
 * Crawl `crawls` in order after the build, stopping on the first navigation request seen by
 * `server` (whose middleware stack must receive dev requests) and pausing while other requests are in flight.
 */
function startWarmup (nuxt: Nuxt, server: vite.ViteDevServer, crawls: WarmupCrawl[]) {
  if (nuxt.options.test || nuxt.options.vite.warmupEntry === false) { return }

  let stop = false
  let inFlight = 0
  const observer = {
    route: '',
    handle: (req: IncomingMessage, res: ServerResponse, next: (err?: unknown) => void) => {
      if (isNavigationRequest(req)) {
        stop = true
      } else {
        inFlight++
        res.on('close', () => { inFlight-- })
      }
      next()
    },
  } as (typeof server.middlewares.stack)[number]
  server.middlewares.stack.unshift(observer)

  nuxt.hook('close', () => { stop = true })

  const crawl = async ({ label, environment, entries }: WarmupCrawl, maxDuration: number) => {
    try {
      const { modules, visited, duration, stopped } = await warmupViteServer(environment, entries, {
        root: environment.config.root,
        base: environment.config.base,
        maxModules: WARMUP_MAX_MODULES,
        maxDuration,
        shouldStop: () => stop,
        shouldPause: () => inFlight > 0,
      })
      logger.debug(`Vite ${label} warmed up ${modules} of ${visited} modules in ${Math.round(duration)}ms${stopped ? ' (abandoned)' : ''}`)
    } catch (error) {
      logger.debug(`Vite ${label} warmup failed with:`, error)
    }
  }

  const run = async () => {
    // both crawls share one budget so speculative work cannot outlive it twice over
    const deadline = performance.now() + WARMUP_MAX_DURATION
    try {
      for (let i = 0; i < crawls.length; i++) {
        if (stop) { break }
        const isLast = i === crawls.length - 1
        const remaining = deadline - performance.now()
        // keep `WARMUP_CLIENT_MIN_DURATION` for the final (client) crawl; transforms still in flight
        // when an earlier crawl stops can overrun it and do not count against the client's part
        const maxDuration = isLast
          ? Math.max(WARMUP_CLIENT_MIN_DURATION, remaining)
          : Math.max(0, remaining - WARMUP_CLIENT_MIN_DURATION)
        await crawl(crawls[i]!, maxDuration)
      }
    } finally {
      const index = server.middlewares.stack.indexOf(observer)
      if (index !== -1) {
        server.middlewares.stack.splice(index, 1)
      }
    }
  }

  // we hook to avoid blocking nitro's build, and do not await crawl so we don't block the dev server
  const nitro = !useServerBuild(nuxt).buildsSeparately ? undefined : tryUseNitro()
  if (nitro) {
    nitro.hooks.hookOnce('compiled', () => { void run() })
  } else {
    nuxt.hooks.hookOnce('build:done', () => { void run() })
  }
}

/**
 * Globs matching server bundles written by Nitro, which can inline private runtime config.
 */
function getServerOutputDeny (nuxt: Nuxt, output?: { dir?: string, serverDir?: string }) {
  const deny: string[] = []
  const configured = nuxt.options.nitro.output
  const dirs = [
    '.output',
    configured?.dir,
    configured?.serverDir,
    output?.dir,
    output?.serverDir,
    resolve(nuxt.options.buildDir, 'prerender'),
    'node_modules/.cache/nuxt/.nuxt/prerender',
  ]
  const projectDirs = [nuxt.options.rootDir, nuxt.options.srcDir, nuxt.options.buildDir]
  for (const dir of dirs) {
    if (!dir || dir.includes('{{')) {
      continue
    }
    const resolved = resolve(nuxt.options.rootDir, dir)
    if (!projectDirs.some(d => isPathInside(d, resolved))) {
      deny.push(`${escapeGlob(withoutTrailingSlash(resolved))}/**`)
    }
  }
  return [...new Set(deny)]
}

function isPathInside (path: string, dir: string) {
  const rel = relative(dir, path)
  return !rel.startsWith('..') && !isAbsolute(rel)
}

const GLOB_SPECIAL_CHARS_RE = /[\\*?[\]{}()!+@|]/g

function escapeGlob (path: string) {
  return path.replace(GLOB_SPECIAL_CHARS_RE, '\\$&')
}

async function resolveDefaultFsDeny (root: string) {
  const resolved = await resolveConfig({ root, configFile: false, envDir: false, logLevel: 'silent' }, 'serve')
  return resolved.server.fs.deny
}

async function withLogs (fn: () => Promise<unknown>, message: string, enabled = true) {
  if (!enabled) { return fn() }

  const start = performance.now()
  await fn()
  const duration = performance.now() - start
  logger.success(`${message} in ${Math.round(duration)}ms`)
}
