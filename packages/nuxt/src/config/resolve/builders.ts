import type { NuxtOptions } from '@nuxt/schema'

import { optionsDiagnostics } from '../diagnostics.ts'
import { isObject, isPlainObject, objectOrEmpty, warnInvalid, withDefaults } from '../validate.ts'
import type { RawConfig } from '../validate.ts'

export type BuilderOptions = Pick<NuxtOptions, 'vite' | 'webpack' | 'esbuild' | 'oxc' | 'rsbuild'>

export function resolveBuilders (input: RawConfig): BuilderOptions {
  return {
    vite: resolveVite(input.vite),
    webpack: resolveWebpack(input.webpack),
    esbuild: resolveEsbuild(input.esbuild),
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

function resolveEsbuild (value: unknown): NuxtOptions['esbuild'] {
  const esbuild = objectOrEmpty(value)
  return { ...esbuild, options: withDefaults('esbuild.options', esbuild.options, {}) } as NuxtOptions['esbuild']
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

const WEBPACK_LOADERS = ['esbuild', 'file', 'fontUrl', 'imgUrl', 'pugPlain', 'vue', 'css', 'cssModules', 'less', 'sass', 'scss', 'stylus', 'vueStyle'] as const

/** Removes `parent[key]` unless it is `undefined`, a plain object or one of `values`, with a warning unless it is `null`. */
function dropInvalidObject (path: string, parent: RawConfig, key: string, values: readonly unknown[] = []): void {
  const value = parent[key]
  if (value === undefined || values.includes(value) || isPlainObject(value)) {
    return
  }
  if (value !== null) {
    warnInvalid(`${path}.${key}`, value, 'an object')
  }
  delete parent[key]
}

/**
 * The `webpack` options as configured, with `plugins` and the loader objects that modules write into.
 * The webpack and rspack builders apply the defaults.
 */
function resolveWebpack (value: unknown): NuxtOptions['webpack'] {
  const webpack = withDefaults('webpack', value, {})
  const loaders = withDefaults('webpack.loaders', webpack.loaders, {})
  for (const name of WEBPACK_LOADERS) {
    loaders[name] = withDefaults(`webpack.loaders.${name}`, loaders[name], {})
  }
  dropInvalidObject('webpack.loaders.css', loaders.css, 'url', [true, false])
  dropInvalidObject('webpack.loaders.cssModules', loaders.cssModules, 'url', [true, false])
  dropInvalidObject('webpack.loaders.cssModules', loaders.cssModules, 'modules')
  dropInvalidObject('webpack.loaders.sass', loaders.sass, 'sassOptions')
  dropInvalidObject('webpack', webpack, 'filenames')
  dropInvalidObject('webpack', webpack, 'devMiddleware')
  dropInvalidObject('webpack', webpack, 'optimization', [false])
  if (webpack.optimization) {
    webpack.optimization = { ...webpack.optimization }
    dropInvalidObject('webpack.optimization', webpack.optimization, 'splitChunks', [false])
  }
  if (webpack.plugins != null && !Array.isArray(webpack.plugins)) {
    warnInvalid('webpack.plugins', webpack.plugins, 'an array')
  }
  return {
    ...webpack,
    plugins: Array.isArray(webpack.plugins) ? webpack.plugins : [],
    loaders,
  } as NuxtOptions['webpack']
}
