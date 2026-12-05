import process from 'node:process'
import { existsSync } from 'node:fs'
import { relative, resolve } from 'pathe'
import { defu } from 'defu'
import type { NuxtOptions } from '@nuxt/schema'

import { DEFAULT_JS_FILE_EXTENSIONS } from '../constants.ts'
import { optionsDiagnostics } from '../diagnostics.ts'
import { assign, isObject, objectOrEmpty, orEmpty, withDefaults } from '../validate.ts'
import type { RawConfig } from '../validate.ts'
import { defaultTransformAssetUrls } from './app.ts'
import { resolveBuildAnalyze, resolvePostcssPlugins } from './core.ts'

export type BuilderOptions = Pick<NuxtOptions, 'vite' | 'webpack' | 'esbuild' | 'oxc' | 'rsbuild'>

type Resolved = Pick<NuxtOptions, 'rootDir' | 'srcDir' | 'buildDir' | 'workspaceDir' | 'analyzeDir' | 'dev' | 'test' | 'debug' | 'builder' | 'vue' | 'app' | 'build' | 'postcss' | 'experimental'> & { compatibilityVersion: number }

export function resolveBuilders (input: RawConfig, resolved: Resolved): BuilderOptions {
  const esbuild = resolveEsbuild(input.esbuild, resolved)
  return {
    vite: resolveVite(input.vite, resolved),
    webpack: resolveWebpack(input.webpack, resolved, isObject(esbuild) ? esbuild.options : resolveEsbuildOptions(undefined, resolved)),
    esbuild,
    oxc: withDefaults(input.oxc, {
      transform: {
        options: {
          target: 'esnext',
          jsxFactory: 'h',
          jsxFragment: 'Fragment',
        },
      },
    }),
    rsbuild: isObject(input.rsbuild) ? input.rsbuild : {},
  }
}

function resolveEsbuild (value: unknown, resolved: Resolved): NuxtOptions['esbuild'] {
  return assign(value, { options: resolveEsbuildOptions(objectOrEmpty(value).options, resolved) })
}

function resolveEsbuildOptions (value: unknown, resolved: Resolved): NuxtOptions['esbuild']['options'] {
  const options = objectOrEmpty(value)
  const decorators = objectOrEmpty(resolved.experimental).decorators === true

  // Only lower to es2024 for non-vite builders (webpack/rspack) where esbuild handles decorator
  // lowering. The vite builder uses Babel instead.
  // https://github.com/vitejs/vite-plugin-vue/issues/528
  const target = typeof options.target === 'string'
    ? options.target
    : resolved.builder !== '@nuxt/vite-builder' && decorators ? 'es2024' : 'esnext'

  const tsconfigRaw = typeof options.tsconfigRaw === 'string' ? JSON.parse(options.tsconfigRaw) : objectOrEmpty(options.tsconfigRaw)

  return assign(withDefaults(value, { jsxFactory: 'h', jsxFragment: 'Fragment' }), {
    target,
    // `experimentalDecorators` would select the legacy decorators transform
    tsconfigRaw: decorators ? defu({ compilerOptions: { experimentalDecorators: false } }, tsconfigRaw) : tsconfigRaw,
  })
}

function resolveVite (value: unknown, resolved: Resolved): NuxtOptions['vite'] {
  const { rootDir, srcDir, buildDir, workspaceDir, dev, test, debug } = resolved
  const vue = resolved.vue as RawConfig | undefined
  const vite = objectOrEmpty(value)
  if (vite.publicDir) {
    optionsDiagnostics.NUXT_B5014()
  }

  const viteVue = objectOrEmpty(vite.vue)
  const template = objectOrEmpty(viteVue.template)
  const script = objectOrEmpty(viteVue.script)
  const features = objectOrEmpty(viteVue.features)
  const vueJsx = objectOrEmpty(vite.vueJsx)
  const build = objectOrEmpty(vite.build)
  const server = objectOrEmpty(vite.server)
  const fs = objectOrEmpty(server.fs)

  return assign(withDefaults(value, {
    resolve: {
      extensions: [...DEFAULT_JS_FILE_EXTENSIONS, '.vue', '.json'],
    },
    clearScreen: true,
  }), {
    root: typeof vite.root === 'string' ? vite.root : srcDir,
    mode: typeof vite.mode === 'string' ? vite.mode : (dev ? 'development' : 'production'),
    define: {
      '__VUE_OPTIONS_API__': Boolean(vue!.optionsApi),
      '__VUE_PROD_DEVTOOLS__': false,
      '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': Boolean(debug && debug.hydration),
      'process.dev': dev,
      'import.meta.dev': dev,
      'process.test': test,
      'import.meta.test': test,
      ...objectOrEmpty(vite.define),
    },
    plugins: Array.isArray(vite.plugins) ? vite.plugins : [],
    // missing from the `vite` types so that it is not configured directly
    publicDir: false as never,
    vue: assign(vite.vue, {
      isProduction: typeof viteVue.isProduction === 'boolean' ? viteVue.isProduction : !dev,
      template: assign(viteVue.template, {
        compilerOptions: orEmpty(template.compilerOptions ?? vue!.compilerOptions),
        transformAssetUrls: orEmpty(template.transformAssetUrls ?? vue!.transformAssetUrls),
      }),
      script: assign(viteVue.script, {
        hoistStatic: orEmpty(typeof script.hoistStatic === 'boolean' ? script.hoistStatic : vue!.compilerOptions?.hoistStatic),
      }),
      features: assign(viteVue.features, {
        propsDestructure: typeof features.propsDestructure === 'boolean'
          ? features.propsDestructure
          : Boolean((vue || {}).script?.propsDestructure ?? (vue || {}).propsDestructure),
      }),
    }),
    vueJsx: {
      // TODO: investigate type divergence between types for @vue/compiler-core and @vue/babel-plugin-jsx
      isCustomElement: vue!.compilerOptions?.isCustomElement as undefined | ((tag: string) => boolean),
      defineComponentName: [...new Set([...vueJsx.defineComponentName ?? ['defineComponent'], 'defineNuxtComponent'])],
      ...vueJsx,
    },
    optimizeDeps: assign(vite.optimizeDeps, {
      exclude: [...Array.isArray(objectOrEmpty(vite.optimizeDeps).exclude) ? vite.optimizeDeps.exclude : [], 'vue-demi'],
    }),
    build: assign(withDefaults(vite.build, { emptyOutDir: false }), {
      assetsDir: orEmpty(typeof build.assetsDir === 'string' ? build.assetsDir : (resolved.app as RawConfig).buildAssetsDir?.replace(/^\/+/, '')),
    }),
    server: assign(vite.server, {
      fs: assign(server.fs, {
        allow: [...new Set([buildDir, srcDir, rootDir, workspaceDir, ...Array.isArray(fs.allow) ? fs.allow : []])],
      }),
    }),
    cacheDir: typeof vite.cacheDir === 'string' ? vite.cacheDir : resolveViteCacheDir(rootDir, workspaceDir),
  })
}

function resolveViteCacheDir (rootDir: string, workspaceDir: string): string {
  if (existsSync(resolve(rootDir, 'node_modules'))) {
    return resolve(rootDir, 'node_modules/.cache/vite')
  }
  const relativeRoot = relative(workspaceDir, rootDir)
  if (!relativeRoot || relativeRoot.startsWith('..')) {
    return resolve(rootDir, 'node_modules/.cache/vite')
  }
  return resolve(workspaceDir, 'node_modules/.cache/vite', relativeRoot)
}

// read once, when this module is first imported
const WEBPACK_PROFILE = process.argv.includes('--profile')

const STYLE_LOADERS = ['css', 'cssModules', 'less', 'sass', 'scss', 'stylus', 'vueStyle'] as const

function resolveWebpackLoaders (value: unknown, resolved: Resolved, esbuildOptions: NuxtOptions['esbuild']['options']): RawConfig {
  if (value !== undefined && !isObject(value)) {
    return {}
  }
  const input = objectOrEmpty(value)
  const vue = resolved.vue as RawConfig | undefined
  const vueLoader = objectOrEmpty(input.vue)
  const loaders = assign(withDefaults(value, {
    file: { esModule: false, limit: 1000 },
    fontUrl: { esModule: false, limit: 1000 },
    imgUrl: { esModule: false, limit: 1000 },
    pugPlain: {},
    css: {
      importLoaders: 0,
      url: {
        filter: (url: string, _resourcePath: string) => url[0] !== '/',
      },
      esModule: false,
    },
    cssModules: {
      importLoaders: 0,
      url: {
        filter: (url: string, _resourcePath: string) => url[0] !== '/',
      },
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
  }), {
    esbuild: defu(objectOrEmpty(input.esbuild), esbuildOptions),
    vue: assign(input.vue, {
      transformAssetUrls: vueLoader.transformAssetUrls ?? (isObject(vue) ? vue.transformAssetUrls : defaultTransformAssetUrls()),
      compilerOptions: vueLoader.compilerOptions ?? (isObject(vue) ? vue.compilerOptions : {}),
      // `vue.propsDestructure` has never applied to this option, and reading it here would change existing webpack builds
      propsDestructure: Boolean(vueLoader.propsDestructure ?? true),
    }),
  })
  for (const name of STYLE_LOADERS) {
    const loader = loaders[name]
    if (isObject(loader) && loader.sourceMap === undefined) {
      loaders[name] = assign(loader, { sourceMap: false })
    }
  }
  return loaders
}

function resolveWebpack (value: unknown, resolved: Resolved, esbuildOptions: NuxtOptions['esbuild']['options']): NuxtOptions['webpack'] {
  const { dev } = resolved
  const webpack = objectOrEmpty(value)
  const optimization = objectOrEmpty(webpack.optimization)
  const postcssOptions = objectOrEmpty(objectOrEmpty(webpack.postcss).postcssOptions)
  const buildAnalyze = isObject(resolved.build) ? resolved.build.analyze : resolveBuildAnalyze(undefined, resolved.rootDir, resolved.analyzeDir)
  const postcssPlugins = isObject(resolved.postcss) ? resolved.postcss.plugins : resolvePostcssPlugins(undefined, dev, resolved.compatibilityVersion)

  return assign(withDefaults(value, {
    profile: WEBPACK_PROFILE,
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
    devMiddleware: { stats: 'none' },
    hotMiddleware: {},
    friendlyErrors: true,
    warningIgnoreFilters: [],
    experiments: {},
  }), {
    analyze: defu(typeof webpack.analyze === 'boolean' ? { enabled: webpack.analyze } : objectOrEmpty(webpack.analyze), buildAnalyze),
    cssSourceMap: typeof webpack.cssSourceMap === 'boolean' ? webpack.cssSourceMap : dev,
    loaders: resolveWebpackLoaders(webpack.loaders, resolved, esbuildOptions),
    optimizeCSS: webpack.optimizeCSS === false || isObject(webpack.optimizeCSS) ? webpack.optimizeCSS : false,
    optimization: assign(withDefaults(webpack.optimization, {
      runtimeChunk: 'single',
      splitChunks: {
        chunks: 'all',
        automaticNameDelimiter: '/',
        cacheGroups: {},
      },
    }), {
      minimize: typeof optimization.minimize === 'boolean' ? optimization.minimize : !dev,
    }),
    postcss: assign(webpack.postcss, {
      postcssOptions: assign(objectOrEmpty(webpack.postcss).postcssOptions, {
        plugins: isObject(postcssOptions.plugins) ? postcssOptions.plugins : postcssPlugins,
      }),
    }),
  })
}
