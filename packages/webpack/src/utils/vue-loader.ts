import type { NuxtOptions } from '@nuxt/schema'

type RawOptions = Record<string, any>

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
  const options: RawOptions = loader && typeof loader === 'object' ? loader : {}
  return {
    ...options,
    transformAssetUrls: mergeTransformAssetUrls(vue.transformAssetUrls, options.transformAssetUrls),
    compilerOptions: mergeCompilerOptions(vue.compilerOptions, options.compilerOptions),
    propsDestructure: options.propsDestructure ?? vue.propsDestructure,
  }
}
