import { createUnplugin } from 'unplugin'
import type { UnpluginOptions } from 'unplugin'
import MagicString from 'magic-string'
import { createUnimport } from 'unimport'
import type { Import, Unimport } from 'unimport'
import escapeRE from 'escape-string-regexp'
import { genImport } from 'knitwork'
import { normalize } from 'pathe'

import { JS_ID_RE, VUE_SCRIPT_TEMPLATE_ID_FILTER, isJS, isVue, parseModuleId, vitestCacheKey } from '../core/utils/index.ts'
import { parseModule } from '../core/utils/parse.ts'
import { installNuxtModule } from '../core/features.ts'
import type { ImportsOptions, Nuxt } from 'nuxt/schema'

const PLUGIN_NAME = 'nuxt:imports-transform'
const NODE_MODULES_RE = /[\\/]node_modules[\\/]/
const IMPORTS_RE = /(['"])#imports\1/
const DOLLAR_FETCH_RE = /(?<![\w$.])\$fetch\b/
const SCRIPT_STUBS = '#app/composables/script-stubs'
const NATIVE_JS_ID_RE = new RegExp('^[^?]*' + JS_ID_RE.source)
const NATIVE_MODULE_TYPES = new Set(['js', 'jsx', 'ts', 'tsx'])
const LOCAL_EXPORT_RE = /\bexport\s*\{[^}]*\}(?!\s*from\b)/
const IDENT_RE = /[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*/gu

interface TransformPluginOptions {
  ctx: Pick<Unimport, 'injectImports'> & Partial<Pick<Unimport, 'getImportMap' | 'getImports' | 'getInternalContext'>>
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

function hasAnyAutoImport (code: string, importMap: Map<string, Import>) {
  IDENT_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = IDENT_RE.exec(code)) !== null) {
    const entry = importMap.get(match[0])
    if (entry && !entry.disabled) {
      return true
    }
  }
  return false
}

const SIMPLE_VIRTUAL_IMPORT_RE = /^[ \t]*import[ \t]*\{([^}\r\n]+)\}[ \t]*from[ \t]*(['"])([^'"]+)\2(?:[ \t]*;|(?![ \t\r\n]*(?:with|assert)\b))/gm
const SIMPLE_SPECIFIER_RE = /^([a-z_$][\w$]*)(?:\s+as\s+([a-z_$][\w$]*))?$/i
const LINE_CONTINUATION_RE = /\\[\r\n\u2028\u2029]/

function countOccurrences (code: string, needle: string): number {
  if (!needle) {
    return 0
  }
  let count = 0
  let pos = 0
  while ((pos = code.indexOf(needle, pos)) !== -1) {
    count++
    pos += needle.length
  }
  return count
}

function rewriteVirtualImportsRegexFast (
  code: string,
  importMap: Map<string, Import>,
  virtualImportSet: Set<string>,
): { s: MagicString, imports: Import[] } | undefined {
  let totalMentions = 0
  for (const v of virtualImportSet) {
    totalMentions += countOccurrences(code, v)
  }
  if (totalMentions === 0) {
    return { s: new MagicString(code), imports: [] }
  }

  SIMPLE_VIRTUAL_IMPORT_RE.lastIndex = 0
  const matches: Array<{ start: number, end: number, body: string }> = []
  let lastEnd = 0
  let m: RegExpExecArray | null
  while ((m = SIMPLE_VIRTUAL_IMPORT_RE.exec(code)) !== null) {
    if (!virtualImportSet.has(m[3]!)) {
      continue
    }
    matches.push({ start: m.index, end: m.index + m[0].length, body: m[1]! })
    lastEnd = m.index + m[0].length
  }

  if (matches.length !== totalMentions) {
    return undefined
  }
  const prefix = code.slice(0, lastEnd)
  if (prefix.includes('<') || prefix.includes('/*') || prefix.includes('`') || LINE_CONTINUATION_RE.test(prefix)) {
    return undefined
  }

  const grouped = new Map<string, Array<{ name: string, as?: string }>>()
  const resolved: Import[] = []
  for (const { body } of matches) {
    const rawParts = body.split(',')
    let hasAny = false
    for (const raw of rawParts) {
      const trimmed = raw.trim()
      if (!trimmed) { continue }
      const specMatch = SIMPLE_SPECIFIER_RE.exec(trimmed)
      if (!specMatch || specMatch[1] === 'type') {
        return undefined
      }
      hasAny = true
      const importedName = specMatch[1]!
      const localName = specMatch[2] ?? importedName
      const item = importMap.get(importedName)
      if (!item || item.disabled || item.type || item.with || item.name === '*' || item.name === 'default' || item.name === '=' || !item.name || item.as === '') {
        return undefined
      }
      resolved.push(localName === (item.as ?? item.name) ? item : { ...item, as: localName })
      let list = grouped.get(item.from)
      if (!list) {
        list = []
        grouped.set(item.from, list)
      }
      list.push(localName === item.name ? { name: item.name } : { name: item.name, as: localName })
    }
    if (!hasAny) {
      return undefined
    }
  }

  const s = new MagicString(code)
  for (const { start, end } of matches) {
    s.remove(start, end)
  }
  const injected = [...grouped.entries()].map(([from, specifiers]) => genImport(from, specifiers, { singleQuotes: true })).join('\n')
  if (injected) {
    s.prepend(injected + '\n')
  }
  return { s, imports: resolved }
}

function rewriteVirtualImportsFast (
  code: string,
  id: string,
  importMap: Map<string, Import>,
  virtualImportSet: Set<string>,
): { s: MagicString, imports: Import[] } | undefined {
  if (code.startsWith('#!')) {
    return undefined
  }
  const regexResult = rewriteVirtualImportsRegexFast(code, importMap, virtualImportSet)
  if (regexResult) {
    return regexResult
  }
  const { module, errors } = parseModule(code, id)
  if (errors.length > 0) {
    return undefined
  }
  const s = new MagicString(code)
  const resolved: Import[] = []
  const grouped = new Map<string, Array<{ name: string, as?: string }>>()
  let matched = false
  for (const imp of module.staticImports) {
    if (!virtualImportSet.has(imp.moduleRequest.value)) {
      continue
    }
    matched = true
    if (imp.entries.length === 0 || /\b(?:with|assert)\b/.test(code.slice(imp.moduleRequest.end, imp.end))) {
      return undefined
    }
    for (const entry of imp.entries) {
      if (entry.isType) {
        continue
      }
      if (entry.importName.kind !== 'Name' || !entry.importName.name) {
        return undefined
      }
      const item = importMap.get(entry.importName.name)
      if (!item || item.disabled || item.type || item.with || item.name === '*' || item.name === 'default' || item.name === '=' || !item.name || item.as === '') {
        return undefined
      }
      const localName = entry.localName.value
      resolved.push(localName === (item.as ?? item.name) ? item : { ...item, as: localName })
      let list = grouped.get(item.from)
      if (!list) {
        list = []
        grouped.set(item.from, list)
      }
      list.push(localName === item.name ? { name: item.name } : { name: item.name, as: localName })
    }
    s.remove(imp.start, imp.end)
  }
  if (!matched) {
    return { s, imports: [] }
  }
  const injected = [...grouped.entries()].map(([from, specifiers]) => genImport(from, specifiers, { singleQuotes: true })).join('\n')
  if (injected) {
    s.prepend(injected + '\n')
  }
  return { s, imports: resolved }
}

export const TransformPlugin = ({ ctx, options, sourcemap, refreshImports, getImportsVersion, getImportsHash, nuxt }: TransformPluginOptions) => createUnplugin((_, meta) => {
  const nativeByEnvironment = new WeakMap<object, (code: string, id: string, moduleType?: string) => boolean>()
  const invalidatedAt = new WeakMap<object, Map<string, number>>()
  const isProd = !!nuxt && !nuxt.options.dev
  const hasCustomAddons = Array.isArray(options.addons)
    ? options.addons.length > 0
    : !!(options.addons?.addons?.length)
  const canUseFastVirtualRewrite = !hasCustomAddons && !options.collectMeta && !options.resolveId && !options.mergeExisting
  const disableComments = (options.commentsDisable ?? ['@unimport-disable', '@imports-disable']).filter(Boolean)
  const filteredVirtualImports = options.virtualImports?.filter(Boolean)
  const virtualImports = filteredVirtualImports?.length ? filteredVirtualImports : ['#imports']
  const virtualImportSet = new Set(virtualImports)
  const virtualImportsRE = virtualImports.length === 1 && virtualImports[0] === '#imports'
    ? IMPORTS_RE
    : new RegExp(`(['"])(?:${virtualImports.map(v => escapeRE(v)).join('|')})\\1`)
  const nodeModuleCodeRE = new RegExp(`(?:${virtualImports.map(v => escapeRE(v)).join('|')}|\\$fetch\\b)`)

  let cachedImportsRef: Import[] | undefined
  let cachedImportMap: Map<string, Import> | undefined
  async function getImportMap () {
    if (isProd && cachedImportMap) {
      return cachedImportMap
    }
    const map = await ctx.getImportMap?.()
    if (isProd && map) {
      cachedImportMap = map
    }
    return map
  }

  type CachedTransformResult = { code: string, map: ReturnType<MagicString['generateMap']> | undefined } | undefined
  const prodTransformCache = isProd && !options.resolveId ? new Map<string, CachedTransformResult>() : undefined

  // `$fetch` is not a global on the client, so code that relies on the global (including
  // module runtime code, which is not auto-imported) receives an import instead
  const fetchCtx = createUnimport({
    parser: 'oxc',
    injectAtEnd: true,
    imports: [{ name: '$fetch', from: '#build/fetch' }],
    addons: { addons: [] },
  })

  async function transformCode (this: unknown, code: string, id: string, meta?: { moduleType?: string }): Promise<CachedTransformResult> {
    id = normalize(id)
    const env = (this as { environment?: { config?: { build?: { sourcemap?: unknown } } } } | undefined)?.environment
    const needsJs = env && nativeByEnvironment.get(env)
    const inNodeModules = NODE_MODULES_RE.test(id)
    const usesFetch = DOLLAR_FETCH_RE.test(code)
    // Explicit includes override exclusions in Nuxt, so handle those files here.
    if (needsJs && !inNodeModules && !id.includes('\0') && !matches(options.transform?.exclude, id) && !usesFetch && !needsJs(code, id, meta?.moduleType)) {
      return
    }
    const isNodeModule = inNodeModules && !matches(options.transform?.include, id)
    const hasVirtualImport = virtualImportsRE.test(code)
    // For modules in node_modules, we only transform `#imports` but not doing imports
    if (isNodeModule && !usesFetch && !hasVirtualImport) {
      return
    }

    if (isProd && ctx.getImports) {
      const currentImports = await ctx.getImports()
      if (currentImports !== cachedImportsRef) {
        cachedImportsRef = currentImports
        cachedImportMap = undefined
        prodTransformCache?.clear()
      }
    }

    const needsSourcemap = env ? Boolean(env.config?.build?.sourcemap) : Boolean(sourcemap)
    const cacheKey = prodTransformCache ? `${needsSourcemap ? '1' : '0'}${isNodeModule ? 'n' : 'a'}\0${id}\0${code}` : undefined
    if (cacheKey !== undefined && prodTransformCache!.has(cacheKey)) {
      return prodTransformCache!.get(cacheKey)
    }

    const autoImportEnabled = options.autoImport !== false && !isNodeModule
    let importMap: Map<string, Import> | undefined
    let skipMainInject = isNodeModule && !hasVirtualImport

    if (!skipMainInject && !hasVirtualImport && !hasCustomAddons) {
      if (!autoImportEnabled) {
        skipMainInject = true
      } else if (!code.includes('_ctx.') && !code.includes('resolveDirective') && !code.includes('\\u')) {
        importMap = await getImportMap()
        if (importMap && !hasAnyAutoImport(code, importMap)) {
          skipMainInject = true
        }
      }
    }

    if (skipMainInject && !usesFetch) {
      if (cacheKey !== undefined) {
        prodTransformCache!.set(cacheKey, undefined)
      }
      return
    }

    let fastVirtualResult: { s: MagicString, imports: Import[] } | undefined
    if (!skipMainInject && !autoImportEnabled && hasVirtualImport && canUseFastVirtualRewrite && !disableComments.some(c => code.includes(c))) {
      importMap ??= await getImportMap()
      if (importMap) {
        fastVirtualResult = rewriteVirtualImportsFast(code, id, importMap, virtualImportSet)
      }
    }

    const { s, imports } = fastVirtualResult ?? (skipMainInject
      ? { s: new MagicString(code), imports: [] }
      : await ctx.injectImports(code, id, { autoImport: options.autoImport && !isNodeModule }))

    if (usesFetch && !imports.some(i => (i.as ?? i.name) === '$fetch')) {
      importMap ??= autoImportEnabled ? await getImportMap() : undefined
      if (skipMainInject || !autoImportEnabled || Boolean(options.resolveId) || !importMap?.has('$fetch')) {
        await fetchCtx.injectImports(s, id, { autoImport: true })
      }
    }
    if (imports.some(i => i.from === SCRIPT_STUBS) && nuxt?.options.test === false) {
      installNuxtModule('@nuxt/scripts', nuxt)
    }

    const result: CachedTransformResult = s.hasChanged()
      ? {
          code: s.toString(),
          map: needsSourcemap
            ? s.generateMap({ hires: true })
            : undefined,
        }
      : undefined

    if (cacheKey !== undefined) {
      prodTransformCache!.set(cacheKey, result)
    }
    return result
  }

  const hotUpdateHook = {
    order: 'pre' as const,
    async handler (this: { environment: { moduleGraph: { invalidateModule: (m: any) => void } } }, { file, modules }: { file: string, modules: Array<{ importers: Iterable<any> }> }) {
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
  }

  if (meta.framework === 'vite') {
    const userInclude = options.transform?.include?.length ? options.transform.include : undefined
    const userExclude = options.transform?.exclude?.length ? options.transform.exclude : undefined
    const normalizeFilterPatterns = (patterns: RegExp[]) => patterns.map(p => p.sticky
      ? new RegExp(`^(?:${p.source})`, p.flags.replace(/[gy]/g, ''))
      : p.global
        ? new RegExp(p.source, p.flags.replace(/g/g, ''))
        : p)
    const includePatterns = userInclude ? normalizeFilterPatterns(userInclude) : undefined
    const excludePatterns = userExclude ? normalizeFilterPatterns(userExclude) : undefined

    const plugins: UnpluginOptions[] = [
      {
        name: PLUGIN_NAME,
        enforce: 'post' as const,
        transform: {
          filter: {
            id: {
              include: [...VUE_SCRIPT_TEMPLATE_ID_FILTER, NATIVE_JS_ID_RE],
              exclude: [NODE_MODULES_RE, ...(excludePatterns ?? []), ...(includePatterns ?? [])],
            },
          },
          handler: transformCode,
        },
        vite: {
          ...vitestCacheKey(({ id }) => isTransformed(options, id) ? getImportsHash?.() : undefined),
          async options (input) {
            if (!this.environment) { return }
            nativeByEnvironment.delete(this.environment)
            if (!options.nativeInject || options.autoImport === false || this.environment.mode !== 'build' || this.meta.watchMode || !this.meta.rolldownVersion) {
              return
            }

            const inputPlugins = input.plugins
            if (!Array.isArray(inputPlugins)) { return }
            let index = -1
            for (let i = inputPlugins.length - 1; i >= 0; i--) {
              const plugin = inputPlugins[i]
              if (plugin && 'name' in plugin && typeof plugin.name === 'string' && (plugin.name === PLUGIN_NAME || plugin.name.startsWith(`${PLUGIN_NAME}:`))) {
                index = i
                break
              }
            }
            if (index === -1) { return }

            const context = ctx.getInternalContext?.()
            if (
              !context
              || context.options.resolveId
              || context.options.collectMeta
              || context.options.mergeExisting
              || context.options.parser === 'regex'
              || (context.options.injectAtEnd && !context.options.parser)
            ) {
              return
            }

            const triggers: string[] = []
            for (const addon of context.addons) {
              if (addon.matchImports || addon.injectImportsResolved || addon.injectImportsStringified) {
                return
              }
              if (!addon.transform) { continue }
              if (addon.name === 'unimport:vue-template') {
                triggers.push('_ctx\\.')
              } else if (addon.name === 'unimport:vue-directives') {
                triggers.push('resolveDirective as _resolveDirective')
              } else {
                return
              }
            }
            for (const name of context.options.virtualImports ?? []) {
              triggers.push(escapeRE(name))
            }

            const { injectPlugin } = await import('rolldown/plugins').catch(() => ({ injectPlugin: undefined }))
            if (typeof injectPlugin !== 'function') {
              this.warn('`imports.nativeInject` needs Rolldown 1.3.4 or later, so the JS transform adds the imports')
              return
            }

            const importMap = await context.getImportMap()
            const inject: Record<string, string | [string, string]> = Object.create(null)
            const skipped = new Set<string>()
            for (const [as, i] of importMap) {
              if (!as || !i.from || i.from === '.') { continue }
              if (i.with) {
                skipped.add(as)
                continue
              }
              inject[as] = i.name === 'default' || i.name === '=' ? i.from : [i.from, i.name]
            }

            const triggerRE = triggers.length ? new RegExp(triggers.join('|')) : undefined
            nativeByEnvironment.set(this.environment, (code, id, moduleType) => {
              if (
                (moduleType && !NATIVE_MODULE_TYPES.has(moduleType))
                || parseModuleId(id).pathname.endsWith('.cjs')
                || code.includes('\\u')
                || triggerRE?.test(code)
              ) {
                return true
              }
              // Rolldown injects in registration order. Let unimport order dependencies
              // when a file could auto-import from more than one module.
              let source: string | undefined
              IDENT_RE.lastIndex = 0
              for (const [name] of code.matchAll(IDENT_RE)) {
                const from = importMap.get(name)?.from
                if (!from) { continue }
                if (from === SCRIPT_STUBS || skipped.has(name) || (source && source !== from)) { return true }
                source = from
              }
              return !!source && LOCAL_EXPORT_RE.test(code)
            })

            return {
              ...input,
              // Insert immediately after our transform plugins so keyed composables and tree-shaking see the imports.
              plugins: [
                ...inputPlugins.slice(0, index + 1),
                injectPlugin(inject, {
                  include: [NATIVE_JS_ID_RE, ...VUE_SCRIPT_TEMPLATE_ID_FILTER, ...includePatterns ?? []],
                  exclude: [NODE_MODULES_RE, ...excludePatterns ?? [], /\0/],
                }),
                ...inputPlugins.slice(index + 1),
              ],
            }
          },
          hotUpdate: hotUpdateHook,
        },
      },
      {
        name: `${PLUGIN_NAME}:node-modules`,
        enforce: 'post' as const,
        transform: {
          filter: {
            id: {
              include: [NODE_MODULES_RE],
              exclude: [...(excludePatterns ?? []), ...(includePatterns ?? [])],
            },
            code: {
              include: nodeModuleCodeRE,
            },
          },
          handler (this: unknown, code: string, id: string) {
            if (!isTransformed(options, id)) { return }
            return transformCode.call(this, code, id)
          },
        },
      },
    ]

    if (includePatterns) {
      plugins.push({
        name: `${PLUGIN_NAME}:included`,
        enforce: 'post' as const,
        transform: {
          filter: {
            id: {
              include: includePatterns,
            },
          },
          handler: transformCode,
        },
      })
    }

    return plugins
  }

  return {
    name: PLUGIN_NAME,
    enforce: 'post',
    transformInclude: id => isTransformed(options, id),
    transform: transformCode,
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
