import { describe, expect, it } from 'vitest'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import { resolveNuxtOptions } from 'nuxt/config'

import { resolveWebpackOptions } from '../src/utils/config.ts'

function resolve (config: NuxtConfig = {}, setup?: (nuxt: Nuxt) => void) {
  const nuxt = { options: resolveNuxtOptions({ rootDir: '/project', dev: false, ...config }) } as Nuxt
  setup?.(nuxt)
  return resolveWebpackOptions(nuxt)
}

describe('resolveWebpackOptions', () => {
  it('applies the defaults', () => {
    const options = resolve()
    expect(options).toMatchObject({
      extractCSS: true,
      cssSourceMap: false,
      serverURLPolyfill: 'url',
      plugins: [],
      aggressiveCodeRemoval: false,
      friendlyErrors: true,
      optimizeCSS: false,
      optimization: { runtimeChunk: 'single', minimize: true, splitChunks: { chunks: 'all', automaticNameDelimiter: '/', cacheGroups: {} } },
      analyze: { template: 'treemap' },
    })
    expect(options.loaders).toMatchObject({
      file: { esModule: false, limit: 1000 },
      css: { importLoaders: 0, esModule: false, sourceMap: false, url: { filter: expect.any(Function) } },
      cssModules: { modules: { localIdentName: '[local]_[hash:base64:5]' }, url: { filter: expect.any(Function) } },
      sass: { sassOptions: { indentedSyntax: true }, sourceMap: false },
      esbuild: { target: 'esnext', jsxFactory: 'h', jsxFragment: 'Fragment', tsconfigRaw: {} },
      vue: { compilerOptions: {}, propsDestructure: true, transformAssetUrls: { img: ['src'] } },
    })
    expect(resolve({ dev: true })).toMatchObject({ cssSourceMap: true, optimization: { minimize: false } })
  })

  it.each([true, false])('keeps `url: %s` on the css loaders', (url) => {
    const { loaders } = resolve({ webpack: { loaders: { css: { url }, cssModules: { url } } } })
    expect(loaders.css.url).toBe(url)
    expect(loaders.cssModules.url).toBe(url)
    expect(loaders.css.importLoaders).toBe(0)
    expect(loaders.cssModules.modules).toEqual({ localIdentName: '[local]_[hash:base64:5]' })
  })

  it('merges a partial css loader `url` object with the default filter', () => {
    const { css } = resolve({ webpack: { loaders: { css: { url: {} as never } } } }).loaders
    expect(css.url).toEqual({ filter: expect.any(Function) })
  })

  it('keeps `optimization: false`', () => {
    expect(resolve({ webpack: { optimization: false } }).optimization).toBe(false)
  })

  it('keeps `optimization.splitChunks: false`', () => {
    expect(resolve({ webpack: { optimization: { splitChunks: false } } }).optimization).toMatchObject({ splitChunks: false, runtimeChunk: 'single', minimize: true })
  })

  it('merges `webpack.analyze` on top of `build.analyze`', () => {
    expect(resolve({ build: { analyze: { enabled: true, analyzerMode: 'json' } }, webpack: { analyze: { defaultSizes: 'parsed' } } }).analyze)
      .toMatchObject({ enabled: true, analyzerMode: 'json', defaultSizes: 'parsed', template: 'treemap' })
    expect(resolve({ build: { analyze: true }, webpack: { analyze: false } }).analyze).toMatchObject({ enabled: false })
  })

  it('merges `webpack.loaders.esbuild` on top of `esbuild.options`', () => {
    expect(resolve({ esbuild: { options: { target: 'es2021', jsxFactory: 'jsx' } }, webpack: { loaders: { esbuild: { target: 'es2022' } } } }).loaders.esbuild)
      .toEqual({ target: 'es2022', jsxFactory: 'jsx', jsxFragment: 'Fragment', tsconfigRaw: {} })
    expect(resolve({ experimental: { decorators: true } }).loaders.esbuild)
      .toMatchObject({ target: 'es2024', tsconfigRaw: { compilerOptions: { experimentalDecorators: false } } })
  })

  it('merges `webpack.loaders.vue` on top of the `vue` options', () => {
    const isCustomElement = (tag: string) => tag === 'custom'
    const vueTransform = () => {}
    const loaderTransform = () => {}
    const config: NuxtConfig = {
      vue: { compilerOptions: { isCustomElement, comments: true, nodeTransforms: [vueTransform] }, propsDestructure: false },
      webpack: { loaders: { vue: { compilerOptions: { comments: false }, transformAssetUrls: { img: ['data-src'] } } } },
    }
    const { vue } = resolve(config, (nuxt) => {
      const loader = nuxt.options.webpack.loaders.vue
      loader.compilerOptions = { ...loader.compilerOptions, nodeTransforms: [...loader.compilerOptions?.nodeTransforms || [], loaderTransform, vueTransform] }
    }).loaders
    expect(vue).toMatchObject({
      compilerOptions: { isCustomElement, comments: false, nodeTransforms: [vueTransform, loaderTransform] },
      propsDestructure: false,
      transformAssetUrls: { img: ['data-src'], video: ['src', 'poster'] },
    })
    expect(resolve({ webpack: { loaders: { vue: { transformAssetUrls: false as never } } } }).loaders.vue.transformAssetUrls).toBe(false)
  })

  it('passes the node transforms added to `vue.compilerOptions` after config load to `vue-loader`', () => {
    const userTransform = () => {}
    const addedTransform = () => {}
    const loaderTransform = () => {}
    const addTransform = (nuxt: Nuxt) => {
      const compilerOptions = nuxt.options.vue.compilerOptions
      nuxt.options.vue.compilerOptions = { ...compilerOptions, nodeTransforms: [...compilerOptions.nodeTransforms || [], addedTransform] }
    }
    const vue = { compilerOptions: { nodeTransforms: [userTransform] } }

    expect(resolve({ vue }, addTransform).loaders.vue.compilerOptions).toEqual({ nodeTransforms: [userTransform, addedTransform] })
    expect(resolve({ vue, webpack: { loaders: { vue: { compilerOptions: { comments: true, nodeTransforms: [loaderTransform] } } } } }, addTransform).loaders.vue.compilerOptions)
      .toEqual({ comments: true, nodeTransforms: [userTransform, addedTransform, loaderTransform] })
    expect(resolve({ vue }, (nuxt) => {
      addTransform(nuxt)
      nuxt.options.webpack.loaders.vue.compilerOptions = { comments: true }
    }).loaders.vue.compilerOptions).toEqual({ comments: true, nodeTransforms: [userTransform, addedTransform] })
  })

  it('merges the tags of `webpack.loaders.vue.transformAssetUrls` given as `{ base, includeAbsolute, tags }`', () => {
    const { vue } = resolve({ webpack: { loaders: { vue: { transformAssetUrls: { includeAbsolute: true, tags: { BImg: ['src'] } } } } } }).loaders
    expect(vue.transformAssetUrls).toEqual({
      includeAbsolute: true,
      tags: { video: ['src', 'poster'], source: ['src'], img: ['src'], image: ['xlink:href', 'href'], use: ['xlink:href', 'href'], BImg: ['src'] },
    })
  })

  it('merges a tag map `webpack.loaders.vue.transformAssetUrls` into `vue.transformAssetUrls` given as `{ base, includeAbsolute, tags }`', () => {
    const options = resolve({ webpack: { loaders: { vue: { transformAssetUrls: { img: ['data-src'] } } } } }, (nuxt) => {
      nuxt.options.vue.transformAssetUrls = { includeAbsolute: true, tags: { BImg: ['src'] } } as never
    })
    expect(options.loaders.vue.transformAssetUrls).toEqual({ includeAbsolute: true, tags: { BImg: ['src'], img: ['data-src'] } })
  })

  it('reads the options written after config load', () => {
    const options = resolve({}, (nuxt) => {
      nuxt.options.webpack.extractCSS = false
      nuxt.options.webpack.loaders.scss.additionalData = '$color: red;'
      nuxt.options.webpack.plugins.push('plugin')
    })
    expect(options).toMatchObject({ extractCSS: false, plugins: ['plugin'] })
    expect(options.loaders.scss).toEqual({ additionalData: '$color: red;', sourceMap: false })
  })
})
