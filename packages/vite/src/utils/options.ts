import { existsSync } from 'node:fs'
import { relative, resolve } from 'pathe'
import type { Nuxt, NuxtOptions } from '@nuxt/schema'
import { DEFAULT_JS_FILE_EXTENSIONS } from '@nuxt/kit/internal'

type ViteOptions = Omit<NuxtOptions['vite'], '$client' | '$server'>
type CompilerOptions = NonNullable<NonNullable<ViteOptions['vue']['template']>['compilerOptions']>
type TransformAssetUrls = NonNullable<ViteOptions['vue']['template']>['transformAssetUrls']

/**
 * The Vite config from `nuxt.options.vite`, with the defaults Nuxt derives from its own options.
 *
 * A value set in `nuxt.options.vite` takes precedence over the default. Vue template compiler
 * options and asset URL rules are merged on top of `vue.compilerOptions` and `vue.transformAssetUrls`.
 */
export function resolveViteOptions (nuxt: Nuxt): ViteOptions {
  const { $client: _client, $server: _server, ...vite } = nuxt.options.vite
  const { rootDir, srcDir, buildDir, workspaceDir, dev, test, debug, vue } = nuxt.options
  const { template, script, features } = vite.vue
  const vueJsx = vite.vueJsx || {}
  const fs = vite.server.fs || {}

  return {
    ...vite,
    root: vite.root ?? srcDir,
    mode: vite.mode ?? (dev ? 'development' : 'production'),
    define: {
      '__VUE_OPTIONS_API__': vue.optionsApi,
      '__VUE_PROD_DEVTOOLS__': false,
      '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': Boolean(debug && debug.hydration),
      'process.dev': dev,
      'import.meta.dev': dev,
      'process.test': test,
      'import.meta.test': test,
      ...vite.define,
    },
    resolve: {
      ...vite.resolve,
      extensions: vite.resolve.extensions ?? [...DEFAULT_JS_FILE_EXTENSIONS, '.vue', '.json'],
    },
    // missing from the `vite` types so that it is not configured directly
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    publicDir: false as never,
    vue: {
      ...vite.vue,
      isProduction: vite.vue.isProduction ?? !dev,
      template: {
        ...template,
        compilerOptions: mergeCompilerOptions(vue.compilerOptions as CompilerOptions, template.compilerOptions),
        transformAssetUrls: mergeTransformAssetUrls(vue.transformAssetUrls, template.transformAssetUrls),
      },
      script: {
        ...script,
        hoistStatic: script.hoistStatic ?? vue.compilerOptions.hoistStatic,
      },
      features: {
        ...features,
        propsDestructure: features?.propsDestructure ?? Boolean((vue as { script?: { propsDestructure?: boolean } }).script?.propsDestructure ?? vue.propsDestructure),
      },
    },
    vueJsx: {
      // TODO: investigate type divergence between types for @vue/compiler-core and @vue/babel-plugin-jsx
      isCustomElement: vue.compilerOptions.isCustomElement as undefined | ((tag: string) => boolean),
      ...vueJsx,
      defineComponentName: [...new Set([...vueJsx.defineComponentName ?? ['defineComponent'], 'defineNuxtComponent'])],
    },
    optimizeDeps: {
      ...vite.optimizeDeps,
      exclude: [...vite.optimizeDeps.exclude, 'vue-demi'],
    },
    clearScreen: vite.clearScreen ?? true,
    build: {
      ...vite.build,
      assetsDir: vite.build.assetsDir ?? nuxt.options.app.buildAssetsDir.replace(/^\/+/, ''),
      emptyOutDir: vite.build.emptyOutDir ?? false,
    },
    server: {
      ...vite.server,
      fs: {
        ...fs,
        allow: [...new Set([buildDir, srcDir, rootDir, workspaceDir, ...fs.allow ?? []])],
      },
    },
    cacheDir: vite.cacheDir ?? resolveViteCacheDir(rootDir, workspaceDir),
  }
}

function mergeCompilerOptions (base: CompilerOptions, options: CompilerOptions | undefined): CompilerOptions {
  if (!options) {
    return base
  }
  const nodeTransforms = [...new Set([...base.nodeTransforms ?? [], ...options.nodeTransforms ?? []])]
  return { ...base, ...options, ...nodeTransforms.length ? { nodeTransforms } : {} }
}

type AssetUrlOptions = Exclude<TransformAssetUrls, boolean | undefined>

function mergeTransformAssetUrls (base: TransformAssetUrls, options: TransformAssetUrls): TransformAssetUrls {
  if (options === undefined) {
    return base
  }
  if (typeof base !== 'object' || typeof options !== 'object') {
    return options
  }
  if (isTagConfig(base) && isTagConfig(options)) {
    return { ...base, ...options }
  }
  const baseOptions = isTagConfig(base) ? { tags: base } : base
  const overrides = isTagConfig(options) ? { tags: options } : options
  return { ...baseOptions, ...overrides, tags: { ...baseOptions.tags, ...overrides.tags } }
}

/** Whether the options are a map of tags to attributes, as `@vue/compiler-sfc` tells them apart from `{ base, includeAbsolute, tags }`. */
function isTagConfig (options: AssetUrlOptions): options is Record<string, string[]> {
  const values = Object.values(options)
  return !values.length || values.some(Array.isArray)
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
