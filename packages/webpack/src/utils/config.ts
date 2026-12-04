import process from 'node:process'
import type { Configuration } from 'webpack'
import { defu } from 'defu'
import type { ConfigSchema, Nuxt, NuxtOptions } from '@nuxt/schema'
import { configDiagnostics } from '@nuxt/kit/internal'

type WebpackSchema = ConfigSchema['webpack']

/** The `webpack` options with the defaults of the webpack and rspack builders applied. */
export type WebpackOptions = Omit<WebpackSchema, 'devMiddleware' | 'hotMiddleware' | 'postcss'>
  & Partial<Pick<WebpackSchema, 'devMiddleware' | 'hotMiddleware' | 'postcss'>>

export interface WebpackConfigContext {
  nuxt: Nuxt
  options: NuxtOptions
  /** The `webpack` options, merged with `webpack.$client` or `webpack.$server` for the build being configured. */
  userConfig: WebpackOptions
  config: Configuration
  name: string
  isDev: boolean
  isServer: boolean
  isClient: boolean
  alias: { [index: string]: string | false | string[] }
  transpile: RegExp[]
}

type WebpackConfigPreset = (ctx: WebpackConfigContext) => void | Promise<void>

export function createWebpackConfigContext (nuxt: Nuxt, userConfig: WebpackOptions): WebpackConfigContext {
  return {
    nuxt,
    options: nuxt.options,
    userConfig,
    config: {},

    name: 'base',
    isDev: nuxt.options.dev,
    isServer: false,
    isClient: false,

    alias: {},
    transpile: [],
  }
}

export async function applyPresets (ctx: WebpackConfigContext, presets: WebpackConfigPreset[]) {
  for (const preset of presets) {
    await preset(ctx)
  }
}

export function fileName (ctx: WebpackConfigContext, key: string) {
  let fileName = ctx.userConfig.filenames[key]

  if (typeof fileName === 'function') {
    fileName = fileName(ctx)
  }

  if (typeof fileName === 'string' && ctx.options.dev) {
    const hash = /\[(chunkhash|contenthash|hash)(?::\d+)?\]/.exec(fileName)
    if (hash) {
      configDiagnostics.NUXT_B5006({ option: hash[1]! })
    }
  }

  return fileName
}

type RawOptions = Record<string, any>

function isPlainObject (value: unknown): value is RawOptions {
  if (!value || typeof value !== 'object') {
    return false
  }
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function objectOrEmpty (value: unknown): RawOptions {
  return value && typeof value === 'object' ? value : {}
}

/**
 * A copy of `value` with `defaults` filled in. Nested non-empty plain objects in `defaults` are merged
 * key by key, other defaults are used when the value is `undefined`.
 */
function withDefaults (value: unknown, defaults: RawOptions): RawOptions {
  if (!isPlainObject(value)) {
    return defaults
  }
  const result: RawOptions = { ...value }
  for (const key in defaults) {
    // a default named like one of these would set the prototype of `result` rather than a key on it
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      continue
    }
    if (isPlainObject(defaults[key]) && Object.keys(defaults[key]).length) {
      result[key] = withDefaults(value[key], defaults[key])
    } else if (result[key] === undefined) {
      result[key] = defaults[key]
    }
  }
  return result
}

function mergeCompilerOptions (base: RawOptions, options: RawOptions | undefined): RawOptions {
  if (!options) {
    return base
  }
  const nodeTransforms = [...new Set([...base.nodeTransforms ?? [], ...options.nodeTransforms ?? []])]
  return { ...base, ...options, ...nodeTransforms.length ? { nodeTransforms } : {} }
}

type AssetUrlOptions = Record<string, any>

/** Whether the options are a map of tags to attributes, as `@vue/compiler-sfc` tells them apart from `{ base, includeAbsolute, tags }`. */
function isTagConfig (options: unknown): options is AssetUrlOptions {
  if (!options || typeof options !== 'object') {
    return false
  }
  const values = Object.values(options)
  return !values.length || values.some(Array.isArray)
}

function mergeTransformAssetUrls (base: unknown, options: unknown): unknown {
  if (options === undefined) {
    return base
  }
  if (!base || typeof base !== 'object' || !options || typeof options !== 'object') {
    return options
  }
  const baseTags = isTagConfig(base)
  const overrideTags = isTagConfig(options)
  if (baseTags && overrideTags) {
    return { ...base, ...options }
  }
  const baseOptions = (baseTags ? { tags: base } : base) as AssetUrlOptions
  const overrides = (overrideTags ? { tags: options } : options) as AssetUrlOptions
  return { ...baseOptions, ...overrides, tags: { ...baseOptions.tags, ...overrides.tags } }
}

/**
 * The options of `vue-loader`: `loader` merged on top of the `vue.compilerOptions`, `vue.transformAssetUrls`
 * and `vue.propsDestructure` options.
 */
export function resolveVueLoaderOptions (vue: NuxtOptions['vue'], loader: unknown): RawOptions {
  const options = objectOrEmpty(loader)
  return {
    ...options,
    transformAssetUrls: mergeTransformAssetUrls(vue.transformAssetUrls, options.transformAssetUrls),
    compilerOptions: mergeCompilerOptions(vue.compilerOptions, options.compilerOptions),
    propsDestructure: options.propsDestructure ?? vue.propsDestructure,
  }
}

const STYLE_LOADERS = ['css', 'cssModules', 'less', 'sass', 'scss', 'stylus', 'vueStyle'] as const
const CSS_LOADERS = ['css', 'cssModules'] as const

/**
 * The options of `esbuild-loader`: `webpack.loaders.esbuild` merged on top of `esbuild.options`.
 */
function resolveEsbuildLoaderOptions (nuxt: Nuxt, loader: unknown): RawOptions {
  const options = withDefaults(nuxt.options.esbuild.options, { jsxFactory: 'h', jsxFragment: 'Fragment' })
  const decorators = nuxt.options.experimental.decorators === true
  const tsconfigRaw = typeof options.tsconfigRaw === 'string' ? JSON.parse(options.tsconfigRaw) : objectOrEmpty(options.tsconfigRaw)

  return defu(objectOrEmpty(loader), {
    ...options,
    // with `esnext`, esbuild leaves decorators untransformed
    target: typeof options.target === 'string' ? options.target : decorators ? 'es2024' : 'esnext',
    // `experimentalDecorators` would select the legacy decorators transform
    tsconfigRaw: decorators ? defu({ compilerOptions: { experimentalDecorators: false } }, tsconfigRaw) : tsconfigRaw,
  })
}

/**
 * The `webpack` options of `nuxt.options`, with the defaults of the webpack and rspack builders, and
 * merged on top of the Nuxt options they extend (`build.analyze`, `esbuild.options` and `vue.*`).
 */
export function resolveWebpackOptions (nuxt: Nuxt): WebpackOptions {
  const { dev, vue, build } = nuxt.options
  const webpack = withDefaults(nuxt.options.webpack, {
    profile: process.argv.includes('--profile'),
    extractCSS: true,
    serverURLPolyfill: 'url',
    filenames: {
      app: ({ isDev }: { isDev: boolean }) => isDev ? '[name].js' : '[contenthash:7].js',
      chunk: ({ isDev }: { isDev: boolean }) => isDev ? '[name].js' : '[contenthash:7].js',
      css: ({ isDev }: { isDev: boolean }) => isDev ? '[name].css' : 'css/[contenthash:7].css',
      img: ({ isDev }: { isDev: boolean }) => isDev ? '[path][name].[ext]' : 'img/[name].[contenthash:7].[ext]',
      font: ({ isDev }: { isDev: boolean }) => isDev ? '[path][name].[ext]' : 'fonts/[name].[contenthash:7].[ext]',
      video: ({ isDev }: { isDev: boolean }) => isDev ? '[path][name].[ext]' : 'videos/[name].[contenthash:7].[ext]',
    },
    plugins: [],
    aggressiveCodeRemoval: false,
    friendlyErrors: true,
    warningIgnoreFilters: [],
    experiments: {},
  })

  const loaders = withDefaults(webpack.loaders, {
    file: { esModule: false, limit: 1000 },
    fontUrl: { esModule: false, limit: 1000 },
    imgUrl: { esModule: false, limit: 1000 },
    pugPlain: {},
    css: {
      importLoaders: 0,
      esModule: false,
    },
    cssModules: {
      importLoaders: 0,
      esModule: false,
      modules: {
        localIdentName: '[local]_[hash:base64:5]',
      },
    },
    less: {},
    sass: {
      sassOptions: {
        indentedSyntax: true,
      },
    },
    scss: {},
    stylus: {},
    vueStyle: {},
  })
  for (const name of CSS_LOADERS) {
    const loader = loaders[name]
    loaders[name] = {
      ...loader,
      url: typeof loader.url === 'boolean'
        ? loader.url
        : withDefaults(loader.url, {
            filter: (url: string, _resourcePath: string) => url[0] !== '/',
          }),
    }
  }
  for (const name of STYLE_LOADERS) {
    const loader = loaders[name]
    if (loader && loader.sourceMap === undefined) {
      loaders[name] = { ...loader, sourceMap: false }
    }
  }
  loaders.esbuild = resolveEsbuildLoaderOptions(nuxt, loaders.esbuild)
  loaders.vue = resolveVueLoaderOptions(vue, loaders.vue)

  const optimization = webpack.optimization === false
    ? false
    : withDefaults(webpack.optimization, {
        runtimeChunk: 'single',
      })

  return {
    ...webpack,
    analyze: defu(typeof webpack.analyze === 'boolean' ? { enabled: webpack.analyze } : objectOrEmpty(webpack.analyze), build.analyze),
    cssSourceMap: typeof webpack.cssSourceMap === 'boolean' ? webpack.cssSourceMap : dev,
    loaders,
    optimizeCSS: webpack.optimizeCSS === false || (webpack.optimizeCSS && typeof webpack.optimizeCSS === 'object') ? webpack.optimizeCSS : false,
    optimization: optimization && {
      ...optimization,
      minimize: typeof optimization.minimize === 'boolean' ? optimization.minimize : !dev,
      splitChunks: optimization.splitChunks === false
        ? false
        : withDefaults(optimization.splitChunks, {
            chunks: 'all',
            automaticNameDelimiter: '/',
            cacheGroups: {},
          }),
    },
  } as WebpackOptions
}
