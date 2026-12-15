import { createUnplugin } from 'unplugin'
import type { HookFnMap } from 'unplugin'
import MagicString from 'magic-string'
import { createUnimport } from 'unimport'
import type { Import, Unimport } from 'unimport'
import escapeRE from 'escape-string-regexp'
import { normalize } from 'pathe'

import { JS_ID_RE, VUE_SCRIPT_TEMPLATE_ID_FILTER, isJS, isVue, vitestCacheKey } from '../core/utils/index.ts'
import { installNuxtModule } from '../core/features.ts'
import type { ImportsOptions, Nuxt } from 'nuxt/schema'

const PLUGIN_NAME = 'nuxt:imports-transform'
const NODE_MODULES_RE = /[\\/]node_modules[\\/]/
const IMPORTS_RE = /(['"])#imports\1/
const DOLLAR_FETCH_RE = /(?<![\w$.])\$fetch\b/
const SCRIPT_STUBS = '#app/composables/script-stubs'

interface TransformPluginOptions {
  ctx: Pick<Unimport, 'injectImports' | 'getInternalContext'>
  options: Partial<ImportsOptions>
  sourcemap?: boolean
  /**
   * Rescan a changed file for the imports it provides, returning a promise only when the file is
   * one we scan for imports.
   */
  refreshImports?: (file: string) => void | Promise<void>
  /**
   * Returns a counter that increases whenever the imports available for injection change, as
   * computed with `getImportsSignature`.
   */
  getImportsVersion?: () => number
  getImportsHash?: () => string
  nuxt?: Nuxt
}

/** Serialises the fields of `imports` that affect the code injected into consumers. */
export function getImportsSignature (imports: Import[]) {
  return imports
    .map(i => JSON.stringify([i.from, i.name, i.as, i.type, i.typeFrom, i.priority, i.disabled, i.declarationType, i.with]))
    .join('\n')
}

function matches (patterns: RegExp[] | undefined, id: string) {
  return !!patterns?.some((pattern) => {
    // a global or sticky pattern otherwise resumes from the end of its previous match
    pattern.lastIndex = 0
    return pattern.test(id)
  })
}

function isTransformed (options: Partial<ImportsOptions>, id: string) {
  if (matches(options.transform?.include, id)) {
    return true
  }
  if (matches(options.transform?.exclude, id)) {
    return false
  }
  return isVue(id, { type: ['script', 'template'] }) || isJS(id)
}

export const TransformPlugin = ({ ctx, options, sourcemap, refreshImports, getImportsVersion, getImportsHash, nuxt }: TransformPluginOptions) => createUnplugin((_, meta) => {
  const nativeByEnvironment = new WeakMap<object, { transform: HookFnMap['transform'], needsNuxt: (code: string) => boolean }>()
  let isServe = false
  const invalidatedAt = new WeakMap<object, Map<string, number>>()

  // `$fetch` is not a global on the client, so code that relies on the global (including
  // module runtime code, which is not auto-imported) receives an import instead
  const fetchCtx = createUnimport({
    parser: 'oxc',
    injectAtEnd: true,
    imports: [{ name: '$fetch', from: '#build/fetch' }],
    addons: { addons: [] },
  })

  return {
    name: PLUGIN_NAME,
    enforce: 'post',
    transformInclude: id => isTransformed(options, id),
    async transform (this: ThisParameterType<HookFnMap['transform']> & { environment?: object }, code, id, ...args) {
      id = normalize(id)
      const native = this?.environment && nativeByEnvironment.get(this.environment)
      const inNodeModules = NODE_MODULES_RE.test(id)
      const usesFetch = DOLLAR_FETCH_RE.test(code)
      // Explicit includes override exclusions in Nuxt, so handle those files here.
      if (native && !inNodeModules && !matches(options.transform?.exclude, id) && !id.includes('\0') && !usesFetch && !native.needsNuxt(code)) {
        return native.transform.call(this, code, id, ...args)
      }
      const isNodeModule = inNodeModules && !matches(options.transform?.include, id)
      // For modules in node_modules, we only transform `#imports` but not doing imports
      if (isNodeModule && !usesFetch && !IMPORTS_RE.test(code)) {
        return
      }

      const { s, imports } = isNodeModule && !IMPORTS_RE.test(code)
        ? { s: new MagicString(code), imports: [] }
        : await ctx.injectImports(code, id, { autoImport: options.autoImport && !isNodeModule })
      if (usesFetch && !imports.some(i => (i.as ?? i.name) === '$fetch')) {
        await fetchCtx.injectImports(s, id, { autoImport: true })
      }
      if (imports.some(i => i.from === SCRIPT_STUBS) && nuxt?.options.test === false) {
        installNuxtModule('@nuxt/scripts', nuxt)
      }

      if (s.hasChanged()) {
        return {
          code: s.toString(),
          map: sourcemap
            ? s.generateMap({ hires: true })
            : undefined,
        }
      }
    },
    vite: {
      ...vitestCacheKey(({ id }) => isTransformed(options, id) ? getImportsHash?.() : undefined),
      configResolved (config) {
        isServe = config.command === 'serve'
      },
      async options (input) {
        nativeByEnvironment.delete(this.environment)
        if (!options.nativeInject || options.autoImport === false || isServe || this.meta.watchMode) {
          return
        }

        const plugins = input.plugins
        if (!Array.isArray(plugins)) { return }
        const index = plugins.findIndex(plugin => plugin && 'name' in plugin && plugin.name === PLUGIN_NAME)
        if (index === -1) { return }

        const include = options.transform?.include ?? []
        const exclude = [NODE_MODULES_RE, ...options.transform?.exclude ?? []]
        const context = ctx.getInternalContext()
        // These options can place an auto-import after an existing import. Rolldown always prepends it.
        if (context.options.mergeExisting || context.options.parser === 'regex') {
          return
        }
        if ([...include, ...exclude].some(re => re.flags) || context.addons.some(addon => addon.extendImports)) {
          return
        }

        const { default: unimport } = await import('unimport/unplugin')
        const imports = await context.getImports()
        const plugin = unimport.raw({
          ...context.options,
          dirs: [],
          presets: [],
          imports,
          nativeInject: true,
          include: [new RegExp('^[^?]*' + JS_ID_RE.source), ...VUE_SCRIPT_TEMPLATE_ID_FILTER, ...include],
          exclude,
        }, meta)

        const setup = plugin.vite?.options
        const transform = plugin.transform
        if (typeof setup !== 'function' || typeof transform !== 'function') {
          return
        }
        // unimport appends its injector. Keyed composables and tree-shaking need to see the imports.
        const result = await setup.call(this, { ...input, plugins: plugins.slice(0, index + 1) })
        if (!result) { return }

        const importMap = await context.getImportMap()
        function needsNuxt (code: string) {
          if (code.includes('\\u') || context.options.virtualImports?.some(id => code.includes(id))) {
            return true
          }
          // Rolldown injects in registration order. Let unimport order dependencies
          // when a file could auto-import from more than one module.
          let source: string | undefined
          for (const [name] of code.matchAll(/[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*/gu)) {
            const from = importMap.get(name)?.from
            if (!from) { continue }
            if (from === SCRIPT_STUBS || (source && source !== from)) { return true }
            source = from
          }
          return false
        }
        nativeByEnvironment.set(this.environment, { transform, needsNuxt })
        return { ...result, plugins: [result.plugins, ...plugins.slice(index + 1)] }
      },
      hotUpdate: {
        order: 'pre',
        async handler ({ file, modules }) {
          // The exports a file provides can change with its contents, so it has to be rescanned
          // before its consumers are transformed again - otherwise they keep the imports it used
          // to provide, and the module they resolve to no longer has them.
          const path = normalize(file)
          const pending = refreshImports?.(path)
          if (!pending) { return }
          await pending

          // Vite soft-invalidates importers, which reuses their transform output, so they only
          // need a fresh transform once the available imports have changed.
          const version = getImportsVersion?.()
          if (version !== undefined) {
            let seen = invalidatedAt.get(this.environment)
            if (!seen) {
              seen = new Map()
              invalidatedAt.set(this.environment, seen)
            }
            if ((seen.get(path) ?? 0) === version) { return }
            seen.set(path, version)
          }

          // The injected imports live in the consumers' transform output, which is only
          // regenerated if their modules are invalidated as well.
          for (const mod of modules) {
            for (const importer of mod.importers) {
              this.environment.moduleGraph.invalidateModule(importer)
            }
          }
        },
      },
    },
  }
})

interface RemovedImportsPluginOptions {
  ctx: Pick<Unimport, 'injectImports'>
  options: Partial<ImportsOptions>
  imports: Import[]
  onRemovedImports: (id: string, imports: Import[]) => void
}

/** Reports former auto-imports that app code uses without importing or declaring them. */
export const RemovedImportsPlugin = ({ ctx, options, imports, onRemovedImports }: RemovedImportsPluginOptions) => createUnplugin(() => {
  const removedCtx = createUnimport({ parser: 'oxc', imports, addons: { addons: [] } })

  return {
    name: 'nuxt:imports-removed',
    enforce: 'post',
    transformInclude: id => options.autoImport !== false && isTransformed(options, id),
    transform: {
      filter: {
        code: { include: new RegExp(`\\b(?:${imports.map(i => escapeRE(i.as ?? i.name)).join('|')})\\b`) },
      },
      async handler (code, id) {
        id = normalize(id)
        if (NODE_MODULES_RE.test(id) && !matches(options.transform?.include, id)) {
          return
        }
        const { imports: used } = await removedCtx.injectImports(code, id, { autoImport: true })
        if (used.length === 0) {
          return
        }
        const { imports: provided } = await ctx.injectImports(code, id, { autoImport: true })
        const providedNames = new Set(provided.map(i => i.as ?? i.name))
        const removed = used.filter(i => !providedNames.has(i.as ?? i.name))
        if (removed.length > 0) {
          onRemovedImports(id, removed)
        }
      },
    },
  }
})
