import { basename, resolve } from 'pathe'
// @ts-expect-error missing types
import TimeFixPlugin from 'time-fix-plugin'
import type { Configuration } from 'webpack'
import { logger } from '@nuxt/kit'
import { DEFAULT_JS_FILE_EXTENSIONS, resolveAppEntry } from '@nuxt/kit/internal'
import { joinURL } from 'ufo'
import type { NuxtOptions } from '@nuxt/schema'
import { defu } from 'defu'
import type { WarningFilter } from '../plugins/warning-ignore.ts'
import WarningIgnorePlugin from '../plugins/warning-ignore.ts'
import { FriendlyErrorsPlugin } from '../plugins/friendly-errors.ts'
import type { WebpackConfigContext } from '../utils/config.ts'
import { applyPresets, fileName } from '../utils/config.ts'
import { resolveModuleDirs } from '../utils/module-dirs.ts'
import { getNuxtDefines, getTranspilePatterns, resolveVueRouterAlias } from '../utils/options.ts'
import { RollupCompatDynamicImportPlugin } from '../plugins/rollup-compat-dynamic-import.ts'
import { StripInvalidPureAnnotationsPlugin } from '../plugins/strip-invalid-pure-annotations.ts'

import { WebpackBarPlugin, builder, webpack } from '../builder.ts'

export async function base (ctx: WebpackConfigContext) {
  await applyPresets(ctx, [
    baseAlias,
    baseConfig,
    basePlugins,
    baseResolve,
    baseTranspile,
  ])
}

function baseConfig (ctx: WebpackConfigContext) {
  const rules: NonNullable<Configuration['module']>['rules'] = []
  if (builder === 'rspack') {
    rules.push({
      test: /\.m?js$/,
      resolve: {
        fullySpecified: false,
      },
    })
  }

  ctx.config = defu({}, {
    name: ctx.name,
    entry: { app: [resolveAppEntry(ctx.nuxt)] },
    module: {
      rules,
      // Nuxt resolves some virtual module exports lazily (e.g. `?inline` CSS), so missing exports
      // must not fail the build under Rspack.
      ...builder === 'rspack'
        ? { parser: { javascript: { exportsPresence: 'auto' as const } } }
        : {},
    },
    plugins: [],
    externals: [],
    optimization: {
      ...ctx.userConfig.optimization,
      minimizer: [],
    },
    experiments: {
      ...ctx.userConfig.experiments,
    },
    mode: ctx.isDev ? 'development' : 'production',
    cache: ctx.isDev ? undefined : false,
    output: getOutput(ctx),
    stats: statsMap[ctx.nuxt.options.logLevel] ?? statsMap.info,
    ...ctx.config,
  } satisfies Configuration)
}

function basePlugins (ctx: WebpackConfigContext) {
  ctx.config.plugins ||= []

  if (ctx.isDev && builder !== 'rspack') {
    ctx.config.plugins.push(new TimeFixPlugin())
  }

  ctx.config.plugins.push(...(ctx.userConfig.plugins || []))

  if (builder !== 'rspack') {
    ctx.config.plugins.push(new WarningIgnorePlugin(getWarningIgnoreFilter(ctx)))
  }

  ctx.config.plugins.push(new webpack.DefinePlugin(getEnv(ctx)))

  if (ctx.isDev && (ctx.isServer || ctx.userConfig.friendlyErrors)) {
    ctx.config.plugins.push(new FriendlyErrorsPlugin())
  }

  if (ctx.userConfig.profile) {
    // Webpackbar
    const colors = {
      client: 'green',
      server: 'orange',
      modern: 'blue',
    }
    ctx.config.plugins.push(new WebpackBarPlugin({
      name: ctx.name,
      color: colors[ctx.name as keyof typeof colors],
      reporters: ['stats'],
      // @ts-expect-error TODO: this is a valid option for Webpack.ProgressPlugin and needs to be declared for WebpackBar
      stats: !ctx.isDev,
      reporter: {
        reporter: {
          change: (_, { shortPath }) => {
            if (!ctx.isServer) {
              ctx.nuxt.callHook(`${builder}:change`, shortPath)
            }
          },
          done: (_, { stats }) => {
            if (stats.hasErrors()) {
              ctx.nuxt.callHook(`${builder}:error`)
            } else {
              logger.success(`Finished building ${stats.compilation.name ?? 'Nuxt app'}`)
            }
          },
          allDone: () => {
            ctx.nuxt.callHook(`${builder}:done`)
          },
          progress: ({ webpackbar }) => {
            ctx.nuxt.callHook(`${builder}:progress`, webpackbar.statesArray)
          },
        },
      },
    }))
  }

  // Emit explicit dynamic import statements for rollup compatibility
  if (ctx.isServer && !ctx.isDev) {
    ctx.config.plugins.push(new RollupCompatDynamicImportPlugin())
    ctx.config.plugins.push(new StripInvalidPureAnnotationsPlugin())
  }
}

function baseAlias (ctx: WebpackConfigContext) {
  ctx.alias = {
    '#app': ctx.options.appDir,
    [basename(ctx.nuxt.options.dir.assets)]: resolve(ctx.nuxt.options.srcDir, ctx.nuxt.options.dir.assets),
    ...resolveVueRouterAlias(ctx.nuxt, ctx.isServer),
    ...ctx.options.alias,
    ...ctx.alias,
  }
  if (ctx.isClient) {
    ctx.alias['nitro/runtime-config'] = resolve(ctx.nuxt.options.buildDir, 'nitro.client.mjs')
    ctx.alias['nitropack/runtime'] = resolve(ctx.nuxt.options.buildDir, 'nitro.client.mjs')
  }
}

function baseResolve (ctx: WebpackConfigContext) {
  const { resolveModules, resolveLoaderModules } = resolveModuleDirs(ctx.options.modulesDir, import.meta.url)

  ctx.config.resolve = {
    extensions: ['.wasm', ...DEFAULT_JS_FILE_EXTENSIONS, '.json', '.vue'],
    modules: resolveModules,
    fullySpecified: false,
    ...ctx.config.resolve,
    alias: { ...ctx.alias, ...ctx.config.resolve?.alias },
  }

  ctx.config.resolveLoader = {
    modules: resolveLoaderModules,
    ...ctx.config.resolveLoader,
  }
}

function baseTranspile (ctx: WebpackConfigContext) {
  // `.vue.js` includes SFCs in node_modules
  ctx.transpile = [/\.vue\.js/i, ...getTranspilePatterns(ctx.nuxt, ctx), ...ctx.transpile]
}

function getOutput (ctx: WebpackConfigContext): Configuration['output'] {
  return {
    path: resolve(ctx.options.buildDir, 'dist', ctx.isServer ? 'server' : joinURL('client', ctx.options.app.buildAssetsDir)),
    filename: fileName(ctx, 'app'),
    chunkFilename: fileName(ctx, 'chunk'),
    publicPath: joinURL(ctx.options.app.baseURL, ctx.options.app.buildAssetsDir),
  }
}

function getWarningIgnoreFilter (ctx: WebpackConfigContext): WarningFilter {
  const filters: WarningFilter[] = [
    // Hide warnings about plugins without a default export (#1179)
    warn => warn.name === 'ModuleDependencyWarning' &&
      warn.message.includes('export \'default\'') &&
      warn.message.includes('nuxt_plugin_'),
    ...(ctx.userConfig.warningIgnoreFilters || []),
  ]

  return warn => !filters.some(ignoreFilter => ignoreFilter(warn))
}

function getEnv (ctx: WebpackConfigContext) {
  const _env: Record<string, string | boolean | InstanceType<typeof webpack.DefinePlugin>['definitions'][string]> = {
    'process.env.NODE_ENV': JSON.stringify(ctx.config.mode),
    ...getNuxtDefines(ctx.nuxt, ctx.isServer ? 'server' : 'client'),
  }

  if (ctx.userConfig.aggressiveCodeRemoval) {
    _env['typeof process'] = JSON.stringify(ctx.isServer ? 'object' : 'undefined')
    _env['typeof window'] = _env['typeof document'] = JSON.stringify(!ctx.isServer ? 'object' : 'undefined')
  }

  return _env
}

const statsMap: Record<NuxtOptions['logLevel'], Configuration['stats']> = {
  silent: 'none',
  info: 'normal',
  verbose: 'verbose',
}
