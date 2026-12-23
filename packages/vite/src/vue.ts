import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import type * as vite from 'vite'
import type { Nuxt } from '@nuxt/schema'
import vuePlugin from '@vitejs/plugin-vue'
import { resolveModulePath } from 'exsolve'
import { isBuildCacheEnabled, resolveVuePackages } from '@nuxt/kit/internal'

import type { ProblemSink } from './dev-errors.ts'
import type { resolveViteOptions } from './utils/options.ts'
import { InlinedVuePlugin } from './plugins/inlined-vue.ts'
import { VueJsxPlugin } from './plugins/vue-jsx.ts'

const vueScriptDepTracker = new AsyncLocalStorage<Set<string>>()
const typeCacheInvalidators = new Set<(file: string) => void>()

export function withVueScriptDepTracker<T> (deps: Set<string>, fn: () => T): T {
  return vueScriptDepTracker.run(deps, fn)
}

export function invalidateVueTypeCache (file: string): void {
  for (const invalidate of typeCacheInvalidators) {
    invalidate(file)
  }
}

const defaultSfcFs = {
  fileExists: (file: string) => existsSync(file),
  readFile: (file: string) => existsSync(file) ? readFileSync(file, 'utf-8') : undefined,
  realpath: (file: string) => realpathSync(file),
}

export interface VueIntegration {
  /** Plugins that resolve and compile Vue files. */
  plugins: vite.PluginOption[]
  /** Config merged into the defaults of the builder. */
  config: vite.UserConfig
  /** Plugins that report problems raised by the Vue compiler in dev to `sink`, given the final list of `plugins`. */
  problemPlugins: (plugins: vite.PluginOption[], sink: ProblemSink) => Promise<vite.Plugin[]>
}

/** The options of the Vue plugins, as the builder resolves them from the Nuxt options. */
export type VuePluginOptions = Pick<ReturnType<typeof resolveViteOptions>, 'vue' | 'vueJsx'>

// workaround until a release with https://github.com/vitejs/vite-plugin-vue/pull/906 ships
function createVuePlugins (nuxt: Nuxt, vueOptions: Parameters<typeof vuePlugin>[0]): vite.PluginOption[] {
  if (nuxt.options.dev || Boolean(nuxt.options.sourcemap.client) === Boolean(nuxt.options.sourcemap.server)) {
    return [vuePlugin(vueOptions)]
  }

  const clientPlugin = vuePlugin(vueOptions)
  const serverPlugin = vuePlugin(vueOptions)

  const bindEnvSourcemap = (plugin: vite.Plugin, env: 'client' | 'ssr') => {
    const orig = plugin.configResolved
    if (!orig) { return }
    const handler = typeof orig === 'function' ? orig : orig.handler
    const wrapped = function (this: ThisParameterType<typeof handler>, config: vite.ResolvedConfig) {
      const envSourcemap = config.environments?.[env]?.build?.sourcemap ?? config.build.sourcemap
      return handler.call(this, { ...config, build: { ...config.build, sourcemap: envSourcemap } })
    }
    plugin.configResolved = typeof orig === 'function' ? wrapped : { ...orig, handler: wrapped }
  }

  bindEnvSourcemap(clientPlugin, 'client')
  bindEnvSourcemap(serverPlugin, 'ssr')
  serverPlugin.config = undefined
  clientPlugin.applyToEnvironment = env => env.name === 'client'
  serverPlugin.applyToEnvironment = env => env.name !== 'client'

  return [clientPlugin, serverPlugin]
}

/** The Vue plugins and config that the builder adds to its Vite config. */
export async function resolveVueIntegration (nuxt: Nuxt, options: VuePluginOptions): Promise<VueIntegration> {
  return {
    plugins: [
      InlinedVuePlugin(nuxt),
      ...createVuePlugins(nuxt, await resolveVuePluginOptions(nuxt, options.vue)),
      ...VueJsxPlugin(nuxt, options.vueJsx),
    ],
    config: {
      resolve: {
        dedupe: ['vue'],
      },
      ssr: {
        noExternal: ['/__vue-jsx'],
      },
      environments: {
        client: {
          optimizeDeps: {
            // these ship ESM, and `exclude` is inert for a dependency that is not installed
            exclude: [
              'vue',
              '@vue/runtime-core',
              '@vue/runtime-dom',
              '@vue/reactivity',
              '@vue/shared',
              '@vue/devtools-api',
              '@vue/test-utils',
              'vue-router',
              'vue-demi',
              '@unhead/vue',
            ],
          },
        },
      },
    },
    async problemPlugins (plugins, sink) {
      const vue = (plugins as unknown[]).flat(Infinity).find((plugin): plugin is vite.Plugin => !!plugin && typeof plugin === 'object' && 'name' in plugin && plugin.name === 'vite:vue')
      if (!vue) {
        return []
      }
      const { VueCompilerWarningsPlugin } = await import('./vue-compiler-warnings.ts')
      return [VueCompilerWarningsPlugin(nuxt, vue, sink)]
    },
  }
}

/** The options for `@vitejs/plugin-vue`, compiling with the copy of Vue the app is built with. */
async function resolveVuePluginOptions (nuxt: Nuxt, options: VuePluginOptions['vue']) {
  const wrapCompiler = (compiler: any) => {
    const wrapParse = !nuxt.options.dev && !!compiler?.parse
    const wrapScript = isBuildCacheEnabled(nuxt) && !!compiler?.compileScript
    if (!wrapParse && !wrapScript) {
      return compiler
    }
    const wrapped: Record<string, unknown> = { ...compiler }
    if (wrapParse) {
      const parseCache = new Map<string, { templateParseOptions: unknown, customCompiler: unknown, result: unknown }>()
      nuxt.hook('build:done', () => { parseCache.clear() })
      wrapped.parse = (source: string, parseOptions?: Record<string, unknown>) => {
        const filename = typeof parseOptions?.filename === 'string' ? parseOptions.filename : 'anonymous.vue'
        const sourceMap = parseOptions?.sourceMap === false ? 0 : 1
        const pad = parseOptions?.pad ?? false
        const ignoreEmpty = parseOptions?.ignoreEmpty ?? true
        const sourceRoot = typeof parseOptions?.sourceRoot === 'string' ? parseOptions.sourceRoot : ''
        const key = `${sourceMap}\0${pad}\0${ignoreEmpty ? 1 : 0}\0${sourceRoot}\0${filename}\0${source}`
        const cached = parseCache.get(key)
        if (cached && cached.templateParseOptions === parseOptions?.templateParseOptions && cached.customCompiler === parseOptions?.compiler) {
          return cached.result
        }
        const result = compiler.parse(source, parseOptions)
        parseCache.set(key, {
          templateParseOptions: parseOptions?.templateParseOptions,
          customCompiler: parseOptions?.compiler,
          result,
        })
        return result
      }
    }
    if (wrapScript) {
      if (typeof compiler.invalidateTypeCache === 'function') {
        typeCacheInvalidators.add(compiler.invalidateTypeCache)
      }
      wrapped.compileScript = (descriptor: any, scriptOptions: any) => {
        const collector = vueScriptDepTracker.getStore()
        if (!collector) {
          return compiler.compileScript(descriptor, scriptOptions)
        }
        const baseFs = scriptOptions?.fs ?? defaultSfcFs
        const trackedFs = {
          fileExists (file: string) {
            collector.add(file)
            return baseFs.fileExists(file)
          },
          readFile (file: string) {
            collector.add(file)
            return baseFs.readFile(file)
          },
          realpath: baseFs.realpath
            ? (file: string) => {
                collector.add(file)
                return baseFs.realpath(file)
              }
            : undefined,
        }
        const result = compiler.compileScript(descriptor, { ...scriptOptions, fs: trackedFs })
        if (Array.isArray(result?.deps)) {
          for (const dep of result.deps) {
            collector.add(dep)
          }
        }
        return result
      }
    }
    return wrapped
  }

  if (options?.compiler) {
    return { ...options, compiler: wrapCompiler(options.compiler) }
  }
  const vueDir = resolveVuePackages(nuxt).dirs.vue
  const compilerSfc = vueDir && resolveModulePath('vue/compiler-sfc', { from: vueDir + '/', try: true })
  return compilerSfc ? { ...options, compiler: wrapCompiler(await import(pathToFileURL(compilerSfc).href)) } : options
}
