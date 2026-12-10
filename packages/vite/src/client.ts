import { resolve } from 'pathe'
import * as vite from 'vite'
import vuePlugin from '@vitejs/plugin-vue'
import { logger, recoverThrottledChanges } from '@nuxt/kit'
import { joinURL } from 'ufo'
import type { Nuxt, ViteConfig } from '@nuxt/schema'

import type { ViteBuildContext } from './vite.ts'
import { DevStyleSSRPlugin } from './plugins/dev-style-ssr.ts'
import { RuntimePathsPlugin } from './plugins/runtime-paths.ts'
import { VueJsxPlugin } from './plugins/vue-jsx.ts'
import { ModulePreloadPolyfillPlugin } from './plugins/client-entry-import.ts'
import { ViteNodePlugin } from './plugins/vite-node.ts'
import { createViteLogger } from './utils/logger.ts'
import { DevErrorsDevToolsPlugin, DevErrorsPlugin, DevRequestErrorsPlugin, getDevErrorReporter, reportTransformError } from './dev-errors.ts'
import { OptimizeDepsHintPlugin, optimizerCallbacks } from './plugins/optimize-deps-hint.ts'
import { StableEntryPlugin } from './plugins/stable-entry.ts'
import { CompileHintsPlugin } from './plugins/compile-hints.ts'
import { ClientChunksPlugin } from './plugins/client-chunks.ts'
import { AnalyzePlugin } from './plugins/analyze.ts'
import { DevServerPlugin } from './plugins/dev-server.ts'
import { TemplateHMRPlugin } from './plugins/template-hmr.ts'
import { VitePluginCheckerPlugin } from './plugins/vite-plugin-checker.ts'
import { clientEnvironment } from './shared/client.ts'

const resolvedClientBuild = new WeakMap<Nuxt, { outDir: string, manifest: string | boolean | undefined }>()

/**
 * The client `build` options as resolved by Vite, including any overrides applied
 * by a plugin `config`/`configEnvironment` hook. Available once the client build
 * has started.
 */
export function getResolvedClientBuild (nuxt: Nuxt) {
  return resolvedClientBuild.get(nuxt)
}

export async function buildClient (nuxt: Nuxt, ctx: ViteBuildContext) {
  const clientConfig: ViteConfig = vite.mergeConfig(ctx.config, vite.mergeConfig({
    configFile: false,
    base: nuxt.options.dev
      ? joinURL(nuxt.options.app.baseURL.replace(/^\.\//, '/') || '/', nuxt.options.app.buildAssetsDir)
      : './',
    // Vite leaves dev CSS sourcemaps off; `compatibilityVersion: 4` keeps Nuxt enabling them from `sourcemap.client`
    ...nuxt.options.future.compatibilityVersion < 5
      ? { dev: { sourcemap: { css: !!nuxt.options.sourcemap.client } } }
      : {},
    cacheDir: resolve(nuxt.options.rootDir, ctx.config.cacheDir ?? 'node_modules/.cache/vite', 'client'),
    plugins: [
      DevStyleSSRPlugin({
        srcDir: nuxt.options.srcDir,
        buildAssetsURL: joinURL(nuxt.options.app.baseURL, nuxt.options.app.buildAssetsDir),
      }),
      RuntimePathsPlugin(),
      ViteNodePlugin(nuxt),
      ModulePreloadPolyfillPlugin(),
      // ensure changes in chunks do not invalidate whole build
      StableEntryPlugin(nuxt),
      CompileHintsPlugin(nuxt),
      ClientChunksPlugin(nuxt),
      AnalyzePlugin(nuxt),
      DevServerPlugin(nuxt),
      TemplateHMRPlugin(nuxt),
      VitePluginCheckerPlugin(nuxt),
      OptimizeDepsHintPlugin(nuxt),
      {
        name: 'nuxt:capture-client-build',
        configResolved (config) {
          const build = config.environments.client?.build ?? config.build
          resolvedClientBuild.set(nuxt, { outDir: build.outDir, manifest: build.manifest })
        },
      },
    ],
    appType: 'custom',
    server: {
      warmup: {
        clientFiles: [ctx.entry],
      },
      middlewareMode: true,
    },
    ...clientEnvironment(nuxt, ctx.entry),
  } satisfies vite.InlineConfig, nuxt.options.vite.$client || {}))

  const callbacks = optimizerCallbacks.get(nuxt)
  const devErrors = getDevErrorReporter(nuxt)
  clientConfig.customLogger = createViteLogger(clientConfig, { onNewDeps: callbacks?.onNewDeps, onStaleDep: callbacks?.onStaleDep, onTransformError: reportTransformError(devErrors) })
  // the overlay and the reports it shows are served from the server the browser talks to
  if (devErrors) {
    const { CheckerBridgePlugin } = await import('./checker-bridge.ts')
    clientConfig.plugins!.push(DevErrorsPlugin(devErrors), DevRequestErrorsPlugin(devErrors), await DevErrorsDevToolsPlugin(nuxt, devErrors), CheckerBridgePlugin(devErrors))
  }

  await nuxt.callHook('vite:extendConfig', clientConfig, { isClient: true, isServer: false })

  const vue = vuePlugin(clientConfig.vue)
  clientConfig.plugins!.unshift(
    vue,
    VueJsxPlugin(clientConfig.vueJsx, nuxt.options.experimental.decorators),
  )
  if (devErrors) {
    const { VueCompilerWarningsPlugin } = await import('./vue-compiler-warnings.ts')
    clientConfig.plugins!.push(VueCompilerWarningsPlugin(nuxt, vue, devErrors))
  }

  await nuxt.callHook('vite:configResolved', clientConfig, { isClient: true, isServer: false })

  if (nuxt.options.dev) {
    // Dev
    const viteServer = await vite.createServer(clientConfig)
    ctx.clientServer = viteServer
    const disposeWatchRecovery = recoverThrottledChanges(viteServer.watcher)
    nuxt.hook('close', () => {
      disposeWatchRecovery()
      return viteServer.close()
    })
    await nuxt.callHook('vite:serverCreated', viteServer, { isClient: true, isServer: false })
  } else {
    // Build
    logger.restoreAll()
    try {
      await vite.build(clientConfig)
    } finally {
      logger.wrapAll()
    }
    await nuxt.callHook('vite:compiled')
  }
}
