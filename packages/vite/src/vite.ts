import { existsSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'
import { createBuilder, createServer, mergeConfig, resolveConfig } from 'vite'
import type * as vite from 'vite'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'pathe'
import type { Nuxt, NuxtBuilder, ViteConfig } from '@nuxt/schema'
import { createIsIgnored, getLayerDirectories, logger, recoverThrottledChanges, resolvePath, tryUseNitro } from '@nuxt/kit'
import type { PreRenderedAsset } from 'rolldown'
import { joinURL, withTrailingSlash, withoutLeadingSlash, withoutTrailingSlash } from 'ufo'
import { filename } from 'pathe/utils'
import { resolveModulePath } from 'exsolve'
import type { Plugin as PostcssPlugin } from 'postcss'
import { resolveAppEntry, resolvePostcssPlugins, useServerBuild } from '@nuxt/kit/internal'

import { ssr, ssrEnvironment } from './shared/server.ts'
import { clientEnvironment } from './shared/client.ts'
import { createViteLogger, logLevelMap } from './utils/logger.ts'
import { MANIFESTS_GLOB } from './utils/native-manifest.ts'
import { DevErrorsDevToolsPlugin, DevErrorsPlugin, DevRequestErrorsPlugin, createDevErrorReporter, isTransformError } from './dev-errors.ts'
import { createSourcemapIgnoreList, getAncestorModulesDirs, removeNestedDirs, sanitizeFilePath } from './utils/index.ts'
import { resolveViteOptions } from './utils/options.ts'
import { OptimizeDepsHintPlugin, optimizerCallbacks, userOptimizeDepsInclude } from './plugins/optimize-deps-hint.ts'
import { resolveVueIntegration } from './vue.ts'

import { SSRStylesPlugin } from './plugins/ssr-styles.ts'
import { ParallelBuildPlugin } from './plugins/parallel-build.ts'
import { PublicDirsPlugin } from './plugins/public-dirs.ts'
import { ReplacePlugin } from './plugins/replace.ts'
import { OptimizeDepsPlugin } from './plugins/optimize-deps.ts'
import { distDir } from './dirs.ts'
import { DevStyleSSRPlugin } from './plugins/dev-style-ssr.ts'
import { DecoratorsPlugin } from './plugins/decorators.ts'
import { RuntimePathsPlugin } from './plugins/runtime-paths.ts'
import { ModulePreloadPolyfillPlugin } from './plugins/client-entry-import.ts'
import { StableEntryPlugin } from './plugins/stable-entry.ts'
import { CompileHintsPlugin } from './plugins/compile-hints.ts'
import { ClientChunksPlugin } from './plugins/client-chunks.ts'
import { VitePluginCheckerPlugin } from './plugins/vite-plugin-checker.ts'
import { AnalyzePlugin } from './plugins/analyze.ts'
import { DevListenerPlugin, DevServerPlugin } from './plugins/dev-server.ts'
import { NativeRuntimePlugin, getNativeWarmup } from './plugins/native-runtime.ts'
import { TemplateHMRPlugin } from './plugins/template-hmr.ts'
import { EnvironmentsPlugin } from './plugins/environments.ts'
import { ServerEntryPlugin } from './plugins/server-entry.ts'
import { ClientManifestPlugin } from './plugins/client-manifest.ts'
import { ResolveDeepImportsPlugin } from './plugins/resolve-deep-imports.ts'
import { ResolveExternalsPlugin } from './plugins/resolved-externals.ts'
import { ServerPreTransformPlugin } from './plugins/server-pre-transform.ts'
import { SSRExternalResolvePlugin } from './plugins/ssr-external-resolve.ts'
import { PerfPlugin } from './plugins/perf.ts'
import { BuildReportPlugin } from './plugins/build-report.ts'
import { TransformCachePlugin } from './plugins/transform-cache.ts'
import { isNavigationRequest, warmupViteServer } from './utils/warmup.ts'

export const bundle: NuxtBuilder['bundle'] = async (nuxt) => {
  nuxt.options.modulesDir.push(distDir)

  const nitro = nuxt.options.dev ? tryUseNitro() : undefined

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

  const { $client, $server } = nuxt.options.vite
  const viteConfig = resolveViteOptions(nuxt)

  const [entry, vue, postcssPlugins, fsDeny] = await Promise.all([
    resolvePath(resolveAppEntry(nuxt)),
    resolveVueIntegration(nuxt, viteConfig),
    resolvePostcssPlugins<PostcssPlugin>(nuxt),
    nuxt.options.dev
      ? (async () => {
          // a configured `server.fs.deny` replaces Vite's defaults
          const defaultDeny = viteConfig.server?.fs?.deny ? [] : (await resolveConfig({ configFile: false, envDir: false, logLevel: 'silent' }, 'serve')).server.fs.deny
          return [...defaultDeny, '**/app-secret', MANIFESTS_GLOB, ...getServerOutputDeny(nuxt, nitro?.options.output)]
        })()
      : Promise.resolve(undefined),
  ])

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
    mergeConfig({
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
      // `nitro/vite`'s plugin runs the build process, including prerendering + asset copying
      ...!useServerBuild(nuxt).buildsSeparately
        ? {}
        : {
            builder: {
              async buildApp (builder) {
                // run serially to preserve the order of client, server builds
                const environments = Object.values(builder.environments)
                for (const environment of environments) {
                  const { input, build } = environment.config
                  if (!input && !build.rolldownOptions.input && !build.lib && typeof build.ssr !== 'string') {
                    continue
                  }
                  await builder.build(environment)
                  await nuxt.callHook('vite:compiled')
                }
              },
            },
          },
      environments: {
        client: {
          consumer: 'client',
          keepProcessEnv: false,
          dev: {
            warmup: warmupEntries(nuxt, entry),
          },
          ...clientEnvironment(nuxt, entry, viteConfig),
        },
        ssr: {
          consumer: 'server',
          dev: {
            warmup: warmupEntries(nuxt, serverEntry),
          },
          ...ssrEnvironment(nuxt, serverEntry, viteConfig),
        },
      },
      ssr: ssr(nuxt),
      resolve: {
        alias: {
          [basename(nuxt.options.dir.assets)]: resolve(nuxt.options.srcDir, nuxt.options.dir.assets),
          ...nuxt.options.alias,
          '#app': nuxt.options.appDir,
          'web-streams-polyfill/ponyfill/es2018': mockEmpty,
          // Cannot destructure property 'AbortController' of ..
          'abort-controller': mockEmpty,
        },
      },
      css: {
        postcss: {
          plugins: postcssPlugins,
        },
      },
      define: {
        __NUXT_VERSION__: JSON.stringify(nuxt._version),
        __NUXT_ASYNC_CONTEXT__: nuxt.options.features.asyncContext,
      },
      build: {
        copyPublicDir: false,
        reportCompressedSize: reportsBuild ? false : undefined,
        // TODO: drop once https://github.com/vitejs/vite-plugin-vue/pull/906 is released
        ...(!nuxt.options.dev && !useServerBuild(nuxt).buildsSeparately && nuxt.options.sourcemap.server
          ? { sourcemap: nuxt.options.sourcemap.server === 'nosource' ? true : nuxt.options.sourcemap.server }
          : {}),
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
        SSRExternalResolvePlugin(nuxt),
        ServerPreTransformPlugin(nuxt),
        NativeRuntimePlugin(nuxt),
        ...vue.plugins,
        ClientManifestPlugin(nuxt),
        ServerEntryPlugin(nuxt, serverEntry),
        DevListenerPlugin(nuxt),
        DevServerPlugin(nuxt),
        TemplateHMRPlugin(nuxt),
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
        EnvironmentsPlugin(nuxt),
        // Add type-checking
        VitePluginCheckerPlugin(nuxt),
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
        TransformCachePlugin(nuxt),
        ParallelBuildPlugin(nuxt),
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
    } satisfies ViteConfig, vue.config),
    mergeConfig(viteConfig, {
      environments: {
        ssr: $server,
        client: $client,
      },
    }),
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

  userOptimizeDepsInclude.set(nuxt, [...(config.optimizeDeps?.include || [])])

  const ctx = { nuxt, entry, config: config as ViteConfig }
  await nuxt.callHook('vite:extend', ctx)

  const callbacks = optimizerCallbacks.get(nuxt)
  const devErrors = nuxt.options.dev ? createDevErrorReporter(nuxt, { print: rendered => logger.log(rendered) }) : undefined
  config.customLogger = createViteLogger(config, {
    onNewDeps: callbacks?.onNewDeps,
    onStaleDep: callbacks?.onStaleDep,
    onTransformError: devErrors
      ? (error) => {
          if (!isTransformError(error)) {
            return false
          }
          devErrors.report(error).catch(() => {})
          return true
        }
      : undefined,
  })
  config.configFile = false
  if (devErrors) {
    const { CheckerBridgePlugin } = await import('./checker-bridge.ts')
    config.plugins!.push(DevErrorsPlugin(devErrors), DevRequestErrorsPlugin(devErrors), await DevErrorsDevToolsPlugin(nuxt, devErrors), CheckerBridgePlugin(devErrors))
    config.plugins!.push(...await vue.problemPlugins(config.plugins!, devErrors))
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
    startWarmup(nuxt, server, entry, serverEntry)
  }, 'Vite dev server built')
  nuxt._perf?.endPhase('vite:dev-server')
}

const WARMUP_MAX_MODULES = 5000
const WARMUP_MAX_DURATION = 20_000
// the part of that budget kept for the client crawl, so a slow server graph does not leave the client graph cold.
// It only has to reach the app entry: vite pre-transforms the static imports of each module it transforms,
// so in either graph the budget only limits what is imported dynamically.
const WARMUP_CLIENT_MIN_DURATION = 2_000

function warmupEntries (nuxt: Nuxt, entry: string) {
  return nuxt.options.vite.warmupEntry === false ? [] : [entry]
}

function startWarmup (nuxt: Nuxt, server: vite.ViteDevServer, entry: string, serverEntry: string) {
  if (nuxt.options.test || nuxt.options.vite.warmupEntry === false) { return }

  let stop = false
  let inFlight = 0
  const observer: vite.Connect.ServerStackItem = {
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
  }
  server.middlewares.stack.unshift(observer)

  nuxt.hook('close', () => { stop = true })

  const crawl = async (label: string, environment: vite.DevEnvironment, entries: string[], maxDuration: number) => {
    try {
      const { modules, visited, duration, stopped } = await warmupViteServer(environment, entries, {
        root: server.config.root,
        base: server.config.base,
        ...await getNativeWarmup(environment),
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
      // the first visitor waits on the document before the browser asks for any
      // client module, so the server graph is warmed first
      await crawl('server', server.environments.ssr, [serverEntry], WARMUP_MAX_DURATION - WARMUP_CLIENT_MIN_DURATION)
      if (!stop) {
        // transforms still in flight when the server crawl stops can overrun it, and do not count against the client's part
        await crawl('client', server.environments.client, [entry], Math.max(WARMUP_CLIENT_MIN_DURATION, deadline - performance.now()))
      }
    } finally {
      const index = server.middlewares.stack.indexOf(observer)
      if (index !== -1) {
        server.middlewares.stack.splice(index, 1)
      }
    }
  }

  // we do not await the crawl so we don't block the dev server
  nuxt.hooks.hookOnce('build:done', () => { void run() })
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

async function withLogs (fn: () => Promise<unknown>, message: string) {
  const start = performance.now()
  await fn()
  const duration = performance.now() - start
  logger.success(`${message} in ${Math.round(duration)}ms`)
}
