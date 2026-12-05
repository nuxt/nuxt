import process from 'node:process'
import { join, relative, resolve } from 'pathe'
import { defu } from 'defu'
import type { NuxtModule, NuxtOptions } from '@nuxt/schema'

import { DEFAULT_JS_FILE_EXTENSIONS } from '../constants.ts'
import { optionsDiagnostics } from '../diagnostics.ts'
import { template as loadingTemplate } from '../templates/loading.ts'
import { assign, isObject, objectOrEmpty, string, withDefaults } from '../validate.ts'
import type { RawConfig } from '../validate.ts'
import type { PathOptions, SharedDirOptions } from './paths.ts'
import type { EnvOptions } from './env.ts'

type CoreKeys =
  | 'appId' | 'modules' | 'extensions' | 'alias' | 'ignorePrefix' | 'ignore' | 'watch' | 'watchers' | 'appConfig'
  | 'components' | 'imports' | 'compiler' | 'devtools' | 'builder' | 'server' | 'sourcemap' | 'build' | 'optimization'
  | 'devServer' | 'typescript' | 'postcss' | 'router'

export type CoreOptions = Pick<NuxtOptions, CoreKeys>

const BUILDERS = {
  rsbuild: '@nuxt/rsbuild-builder',
  rspack: '@nuxt/rspack-builder',
  vite: '@nuxt/vite-builder',
  webpack: '@nuxt/webpack-builder',
} as const

// read once, when this module is first imported
const DEV_SERVER_PORT = Number(process.env.NUXT_PORT || process.env.NITRO_PORT || process.env.PORT || 3000)

const SERVER_BUILDERS = {
  nitro: '@nuxt/nitro-server',
  vite: '@nuxt/vite-server',
} as const

export function resolveCore (input: RawConfig, resolved: PathOptions & SharedDirOptions & EnvOptions & { compatibilityVersion: number }): CoreOptions {
  const { rootDir, srcDir, buildDir, serverDir, analyzeDir, dev, compatibilityVersion } = resolved

  const ignorePrefix = string('ignorePrefix', input.ignorePrefix, '-')

  return {
    appId: string('appId', input.appId, 'nuxt-app'),
    modules: resolveModules(input.modules),
    extensions: [
      ...DEFAULT_JS_FILE_EXTENSIONS,
      '.vue',
      ...Array.isArray(input.extensions) ? input.extensions.filter((item: unknown) => item && typeof item === 'string') : [],
    ],
    alias: {
      '~': withTrailingSlash(srcDir),
      '@': withTrailingSlash(srcDir),
      '~~': withTrailingSlash(rootDir),
      '@@': withTrailingSlash(rootDir),
      '#shared': withTrailingSlash(resolve(rootDir, resolved.sharedDir)),
      '#server': withTrailingSlash(serverDir),
      '#build': withTrailingSlash(buildDir),
      '#internal/nuxt/paths': resolve(buildDir, 'paths.mjs'),
      ...typeof input.alias === 'object' ? input.alias : {},
    },
    ignorePrefix,
    ignore: [...new Set([
      '**/*.stories.{js,cts,mts,ts,jsx,tsx}',
      '**/*.{spec,test}.{js,cts,mts,ts,jsx,tsx}',
      '**/*.d.{cts,mts,ts}',
      '**/*.d.vue.{cts,mts,ts}',
      '**/.{pnpm-store,vercel,netlify,wrangler,output,git,cache,data,direnv}',
      '/vendor',
      '**/node-compile-cache',
      '**/test-results',
      '**/*.sock',
      relative(rootDir, analyzeDir),
      relative(rootDir, buildDir),
      `**/${ignorePrefix}*.*`,
      ...Array.isArray(input.ignore) ? input.ignore.filter(Boolean) : [],
    ])],
    watch: Array.isArray(input.watch) ? input.watch.filter((item: unknown) => typeof item === 'string' || item instanceof RegExp) : [],
    watchers: withDefaults(input.watchers, {
      webpack: { aggregateTimeout: 1000 },
      chokidar: { ignoreInitial: true, ignorePermissionErrors: true },
    }),
    appConfig: withDefaults(input.appConfig, { nuxt: {} }),
    components: resolveComponents(input.components),
    imports: withDefaults(input.imports, {
      autoImport: true,
      scan: true,
      global: false,
      polyfills: true,
      dirs: [],
      imports: [],
      presets: [],
      transform: {},
    }),
    compiler: withDefaults(input.compiler, { scan: true }),
    devtools: input.devtools === undefined ? {} : input.devtools,
    builder: resolveBuilder(input.builder),
    server: assign(input.server, {
      builder: resolveServerBuilder(objectOrEmpty(input.server).builder),
    }),
    sourcemap: typeof input.sourcemap === 'boolean'
      ? { server: input.sourcemap, client: input.sourcemap }
      : { server: true, client: dev, ...typeof input.sourcemap === 'object' ? input.sourcemap : {} },
    build: resolveBuild(input.build, rootDir, analyzeDir),
    optimization: resolveOptimization(input.optimization, dev),
    devServer: resolveDevServer(input.devServer, input.vite),
    typescript: resolveTypeScript(input.typescript),
    postcss: resolvePostcss(input.postcss, dev, compatibilityVersion),
    router: resolveRouter(input.router, compatibilityVersion),
  }
}

function withTrailingSlash (path: string): string {
  return path.replace(/\/?$/, '/')
}

function resolveModules (value: unknown): NuxtOptions['modules'] {
  const modules: Array<string | NuxtModule | [NuxtModule | string, Record<string, any>]> = []
  if (Array.isArray(value)) {
    for (const mod of value) {
      if (mod && (typeof mod === 'string' || typeof mod === 'function' || (Array.isArray(mod) && mod[0]))) {
        modules.push(mod)
      }
    }
  }
  return modules
}

function resolveComponents (value: unknown): NuxtOptions['components'] {
  if (Array.isArray(value)) {
    return { dirs: value }
  }
  if (value === false) {
    return { dirs: [] }
  }
  return {
    dirs: [{ path: '~/components/global', global: true }, '~/components'],
    ...typeof value === 'object' ? value : {},
  }
}

function resolveBuilder (value: unknown): NuxtOptions['builder'] {
  if (isObject(value) && 'bundle' in value) {
    return value as Extract<NuxtOptions['builder'], object>
  }
  if (typeof value === 'string' && value in BUILDERS) {
    return BUILDERS[value as keyof typeof BUILDERS]
  }
  return BUILDERS.vite
}

function resolveServerBuilder (value: unknown): NuxtOptions['server']['builder'] {
  if (typeof value === 'string') {
    return SERVER_BUILDERS[value as keyof typeof SERVER_BUILDERS] ?? value
  }
  if (isObject(value) && 'bundle' in value) {
    return value as Extract<NuxtOptions['server']['builder'], object>
  }
  return SERVER_BUILDERS.nitro
}

function resolveBuild (value: unknown, rootDir: string, analyzeDir: string): NuxtOptions['build'] {
  const build = objectOrEmpty(value)
  const transpile: NuxtOptions['build']['transpile'] = []
  if (Array.isArray(build.transpile)) {
    for (const pattern of build.transpile) {
      if (pattern && (typeof pattern === 'string' || typeof pattern === 'function' || pattern instanceof RegExp)) {
        transpile.push(pattern)
      }
    }
  }
  return assign(value, {
    transpile,
    templates: build.templates === undefined ? [] : build.templates,
    analyze: resolveBuildAnalyze(build.analyze, rootDir, analyzeDir),
  })
}

export function resolveBuildAnalyze (value: unknown, rootDir: string, analyzeDir: string): NuxtOptions['build']['analyze'] {
  return {
    template: 'treemap',
    projectRoot: rootDir,
    filename: join(analyzeDir, '{name}.html'),
    ...typeof value === 'boolean' ? { enabled: value } : typeof value === 'object' ? value : {},
  }
}

function resolveOptimization (value: unknown, dev: boolean): NuxtOptions['optimization'] {
  const optimization = objectOrEmpty(value)
  const treeShake = objectOrEmpty(optimization.treeShake)
  const composables = objectOrEmpty(treeShake.composables)
  const composablesFor = (value: unknown) => typeof value === 'object' ? value as Record<string, string[]> || {} : {}
  return assign(withDefaults(value, {
    asyncTransforms: {
      asyncFunctions: ['defineNuxtPlugin', 'defineNuxtRouteMiddleware'],
      objectDefinitions: {
        defineNuxtComponent: ['asyncData', 'setup'],
        defineNuxtPlugin: ['setup'],
        definePageMeta: ['middleware', 'validate'],
      },
    },
  }), {
    keyedComposables: [
      { name: 'callOnce', argumentLength: 3, source: '#app/composables/once' },
      { name: 'defineNuxtComponent', argumentLength: 2, source: '#app/composables/component' },
      { name: 'useState', argumentLength: 2, source: '#app/composables/state' },
      { name: 'useFetch', argumentLength: 3, source: '#app/composables/fetch' },
      { name: 'useAsyncData', argumentLength: 3, source: '#app/composables/asyncData' },
      { name: 'useLazyAsyncData', argumentLength: 3, source: '#app/composables/asyncData' },
      { name: 'useLazyFetch', argumentLength: 3, source: '#app/composables/fetch' },
      ...Array.isArray(optimization.keyedComposables) ? optimization.keyedComposables : [],
    ].filter(Boolean),
    keyedComposableFactories: [
      { name: 'createUseFetch', source: '#app/composables/fetch', argumentLength: 3 },
      { name: 'createUseAsyncData', source: '#app/composables/asyncData', argumentLength: 3 },
      ...Array.isArray(optimization.keyedComposableFactories) ? optimization.keyedComposableFactories : [],
    ].filter(Boolean),
    treeShake: assign(optimization.treeShake, {
      composables: assign(treeShake.composables, {
        server: defu(composablesFor(composables.server), dev
          ? {}
          : {
              'vue': ['onMounted', 'onUpdated', 'onUnmounted', 'onBeforeMount', 'onBeforeUpdate', 'onBeforeUnmount', 'onRenderTracked', 'onRenderTriggered', 'onActivated', 'onDeactivated'],
              '#app': ['definePayloadReviver', 'definePageMeta'],
            }),
        client: defu(composablesFor(composables.client), dev
          ? {}
          : {
              'vue': ['onRenderTracked', 'onRenderTriggered', 'onServerPrefetch'],
              '#app': ['definePayloadReducer', 'definePageMeta', 'onPrehydrate'],
            }),
      }),
    }),
  })
}

function resolveDevServer (value: unknown, vite: unknown): NuxtOptions['devServer'] {
  const devServer = objectOrEmpty(value)
  const host = typeof devServer.host === 'string' && devServer.host
    ? devServer.host
    : process.env.NUXT_HOST || process.env.NITRO_HOST || process.env.HOST || undefined

  const viteAllowedHosts = objectOrEmpty(objectOrEmpty(vite).server).allowedHosts
  let allowedHosts: true | string[] = true
  if (devServer.allowedHosts !== true && viteAllowedHosts !== true) {
    const hosts = [
      ...Array.isArray(devServer.allowedHosts) ? devServer.allowedHosts : [],
      ...Array.isArray(viteAllowedHosts) ? viteAllowedHosts : [],
      host,
    ]
    allowedHosts = [...new Set(hosts.filter((h): h is string => typeof h === 'string' && !!h))]
  }

  return assign(withDefaults(value, {
    https: false,
    port: DEV_SERVER_PORT,
    url: 'http://localhost:3000',
    loadingTemplate,
    errorChannel: '/__nuxt_dev__/error',
    cors: {
      origin: [/^https?:\/\/(?:(?:[^:]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/],
    },
  }), { host, allowedHosts })
}

const TYPESCRIPT_BUILDERS = ['vite', 'webpack', 'rsbuild', 'rspack', 'shared'] as const

const HOISTED_TYPES = [
  '@unhead/vue',
  '@nuxt/devtools',
  'vue',
  '@vue/runtime-core',
  '@vue/compiler-sfc',
  'vue-router',
  'vue-router/auto-routes',
  '@nuxt/schema',
  'nuxt',
]

function resolveTypeScript (value: unknown): NuxtOptions['typescript'] {
  const { builder, hoist } = objectOrEmpty(value)
  return assign(withDefaults(value, {
    strict: true,
    includeWorkspace: false,
    typeCheck: false,
    tsConfig: {},
    shim: false,
  }), {
    builder: TYPESCRIPT_BUILDERS.includes(builder) ? builder : builder === false ? false : null,
    hoist: hoist === false ? [] : Array.isArray(hoist) ? hoist.concat(HOISTED_TYPES) : [...HOISTED_TYPES],
  })
}

const ensureItemIsLast = (item: string) => (arr: string[]) => {
  const index = arr.indexOf(item)
  if (index !== -1) {
    arr.splice(index, 1)
    arr.push(item)
  }
  return arr
}

const orderPresets = {
  cssnanoLast: ensureItemIsLast('cssnano'),
  autoprefixerLast: ensureItemIsLast('autoprefixer'),
  autoprefixerAndCssnanoLast (names: string[]) {
    return orderPresets.cssnanoLast(orderPresets.autoprefixerLast(names))
  },
}

function resolvePostcssOrder (value: unknown): NuxtOptions['postcss']['order'] {
  if (typeof value === 'string') {
    if (!(value in orderPresets)) {
      throw optionsDiagnostics.NUXT_B5015({ preset: value }, { method: 'error' })
    }
    return orderPresets[value as keyof typeof orderPresets]
  }
  if (typeof value === 'function' || Array.isArray(value)) {
    return value as NuxtOptions['postcss']['order']
  }
  return orderPresets.autoprefixerAndCssnanoLast
}

function resolvePostcss (value: unknown, dev: boolean, compatibilityVersion: number): NuxtOptions['postcss'] {
  const postcss = objectOrEmpty(value)
  return assign(value, {
    order: resolvePostcssOrder(postcss.order),
    plugins: resolvePostcssPlugins(postcss.plugins, dev, compatibilityVersion),
  })
}

export function resolvePostcssPlugins (value: unknown, dev: boolean, compatibilityVersion: number): NuxtOptions['postcss']['plugins'] {
  const { autoprefixer, cssnano } = objectOrEmpty(value)
  return assign(value, {
    autoprefixer: autoprefixer || autoprefixer === false ? autoprefixer : compatibilityVersion >= 5 ? false : {},
    cssnano: cssnano || cssnano === false ? cssnano : dev || compatibilityVersion >= 5 ? false : {},
  })
}

function resolveRouter (value: unknown, compatibilityVersion: number): NuxtOptions['router'] {
  const options = objectOrEmpty(objectOrEmpty(value).options)
  return assign(value, {
    options: assign(withDefaults(objectOrEmpty(value).options, { hashMode: false, scrollBehaviorType: 'auto' }), {
      sensitive: typeof options.sensitive === 'boolean' ? options.sensitive : compatibilityVersion >= 5,
    }),
  })
}
