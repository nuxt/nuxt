import process from 'node:process'
import { defu } from 'defu'
import type { NuxtOptions } from '@nuxt/schema'

import { optionsDiagnostics } from '../diagnostics.ts'
import { isObject, objectOrEmpty, withDefaults } from '../validate.ts'
import type { RawConfig } from '../validate.ts'

export type BuilderOptions = Pick<NuxtOptions, 'vite' | 'webpack' | 'esbuild' | 'oxc' | 'rsbuild'>

type Resolved = Pick<NuxtOptions, 'dev' | 'builder' | 'vue' | 'build' | 'postcss' | 'experimental'>

export function resolveBuilders (input: RawConfig, resolved: Resolved): BuilderOptions {
  const esbuild = resolveEsbuild(input.esbuild, resolved)
  return {
    vite: resolveVite(input.vite),
    webpack: resolveWebpack(input.webpack, resolved, esbuild.options),
    esbuild,
    oxc: withDefaults('oxc', input.oxc, {
      transform: {
        options: {
          target: 'esnext',
          jsxFactory: 'h',
          jsxFragment: 'Fragment',
        },
      },
    }) as NuxtOptions['oxc'],
    rsbuild: isObject(input.rsbuild) ? input.rsbuild : {},
  }
}

function resolveEsbuild (value: unknown, resolved: Resolved): NuxtOptions['esbuild'] {
  const esbuild = objectOrEmpty(value)
  const options = withDefaults('esbuild.options', esbuild.options, { jsxFactory: 'h', jsxFragment: 'Fragment' })
  const decorators = resolved.experimental.decorators === true

  // Only lower to es2024 for non-vite builders (webpack/rspack) where esbuild handles decorator
  // lowering. The vite builder uses Babel instead.
  // https://github.com/vitejs/vite-plugin-vue/issues/528
  const target = typeof options.target === 'string'
    ? options.target
    : resolved.builder !== '@nuxt/vite-builder' && decorators ? 'es2024' : 'esnext'

  const tsconfigRaw = typeof options.tsconfigRaw === 'string' ? JSON.parse(options.tsconfigRaw) : objectOrEmpty(options.tsconfigRaw)

  return {
    ...esbuild,
    options: {
      ...options,
      target,
      // `experimentalDecorators` would select the legacy decorators transform
      tsconfigRaw: decorators ? defu({ compilerOptions: { experimentalDecorators: false } }, tsconfigRaw) : tsconfigRaw,
    },
  } as NuxtOptions['esbuild']
}

function resolveVite (value: unknown): NuxtOptions['vite'] {
  const vite = objectOrEmpty(value)
  if (vite.publicDir) {
    optionsDiagnostics.NUXT_B5014()
  }

  const viteVue = objectOrEmpty(vite.vue)
  const optimizeDeps = objectOrEmpty(vite.optimizeDeps)

  return {
    ...vite,
    plugins: arrayOrEmpty(vite.plugins),
    define: { ...objectOrEmpty(vite.define) },
    resolve: withDefaults('vite.resolve', vite.resolve, {}),
    vue: {
      ...viteVue,
      template: { ...objectOrEmpty(viteVue.template) },
      script: { ...objectOrEmpty(viteVue.script) },
    },
    optimizeDeps: {
      ...optimizeDeps,
      include: arrayOrEmpty(optimizeDeps.include),
      exclude: arrayOrEmpty(optimizeDeps.exclude),
    },
    build: { ...objectOrEmpty(vite.build) },
    server: { ...objectOrEmpty(vite.server) },
  } as NuxtOptions['vite']
}

function arrayOrEmpty (value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

const STYLE_LOADERS = ['css', 'cssModules', 'less', 'sass', 'scss', 'stylus', 'vueStyle'] as const
const CSS_LOADERS = ['css', 'cssModules'] as const

function resolveWebpack (value: unknown, resolved: Resolved, esbuildOptions: NuxtOptions['esbuild']['options']): NuxtOptions['webpack'] {
  const { dev, vue } = resolved
  const webpack = withDefaults('webpack', value, {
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
    devMiddleware: { stats: 'none' },
    hotMiddleware: {},
    friendlyErrors: true,
    warningIgnoreFilters: [],
    experiments: {},
  })

  const loaders = withDefaults('webpack.loaders', webpack.loaders, {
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
        : withDefaults(`webpack.loaders.${name}.url`, loader.url, {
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
  const vueLoader = objectOrEmpty(loaders.vue)
  loaders.esbuild = defu(objectOrEmpty(loaders.esbuild), esbuildOptions)
  loaders.vue = {
    ...vueLoader,
    transformAssetUrls: vueLoader.transformAssetUrls ?? vue.transformAssetUrls,
    compilerOptions: vueLoader.compilerOptions ?? vue.compilerOptions,
    propsDestructure: Boolean(vueLoader.propsDestructure ?? vue.propsDestructure),
  }

  const optimization = webpack.optimization === false
    ? false
    : withDefaults('webpack.optimization', webpack.optimization, {
        runtimeChunk: 'single',
      })
  const postcss = objectOrEmpty(webpack.postcss)
  const postcssOptions = objectOrEmpty(postcss.postcssOptions)

  return {
    ...webpack,
    analyze: defu(typeof webpack.analyze === 'boolean' ? { enabled: webpack.analyze } : objectOrEmpty(webpack.analyze), resolved.build.analyze),
    cssSourceMap: typeof webpack.cssSourceMap === 'boolean' ? webpack.cssSourceMap : dev,
    loaders,
    optimizeCSS: webpack.optimizeCSS === false || isObject(webpack.optimizeCSS) ? webpack.optimizeCSS : false,
    optimization: optimization && {
      ...optimization,
      minimize: typeof optimization.minimize === 'boolean' ? optimization.minimize : !dev,
      splitChunks: optimization.splitChunks === false
        ? false
        : withDefaults('webpack.optimization.splitChunks', optimization.splitChunks, {
            chunks: 'all',
            automaticNameDelimiter: '/',
            cacheGroups: {},
          }),
    },
    postcss: {
      ...postcss,
      postcssOptions: {
        ...postcssOptions,
        plugins: isObject(postcssOptions.plugins) ? postcssOptions.plugins : resolved.postcss.plugins,
      },
    },
  } as NuxtOptions['webpack']
}
