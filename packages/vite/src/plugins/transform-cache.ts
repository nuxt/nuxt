import { createHash, randomBytes } from 'node:crypto'
import { existsSync, statSync } from 'node:fs'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import process from 'node:process'
import { join } from 'pathe'
import { addBuildInputs, getBuildCacheDir, getDependencyHash, isBuildCacheEnabled } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import type { Plugin, ResolvedConfig, Rollup } from 'vite'

import { invalidateVueTypeCache, withVueScriptDepTracker } from '../vue.ts'

const CACHE_FORMAT_VERSION = 1
const MAX_CACHE_ENTRIES = 10_000
const EXTERNAL_SRC_BLOCK_RE = /<(?:script|template|style)[^>]*\ssrc\s*=/i
const VUE_QUERY_RE = /\?.*$/

const CACHED_TRANSFORM_PLUGINS = new Set([
  'vite:vue',
  'nuxt:imports-transform',
  'nuxt:compiler:keyed-functions',
  'nuxt:tree-shake-composables:transform',
  'unctx:transform',
])

type DepEntry = [path: string, mtimeMs: number, size: number]

interface SerializedTransformResult {
  code: string
  map?: Rollup.SourceMapInput
  moduleType?: string
  meta?: Record<string, unknown>
}

interface CacheEntry {
  inputHash: string
  /** `null` represents a cached no-op (`undefined` / `null` return). */
  result: SerializedTransformResult | null
  deps?: DepEntry[]
}

interface SerializedCacheFile {
  version: number
  entries: Record<string, CacheEntry>
}

interface EnvCacheState {
  file: string
  entries: Map<string, CacheEntry>
  loaded: boolean
  dirty: boolean
  sfcInputHashes: Map<string, string>
  sfcDeps: Map<string, DepEntry[] | undefined>
  statCache: Map<string, [mtimeMs: number, size: number]>
}

function sha256 (value: string): string {
  return createHash('sha256').update(value).digest('base64url')
}

function stableStringify (value: unknown, buildDir: string, buildId: string, seen = new WeakSet<object>()): string {
  if (typeof value === 'string') {
    return JSON.stringify(normalizeConfigString(value, buildDir, buildId))
  }
  if (value === null || typeof value !== 'object') {
    return typeof value === 'function' ? `[fn:${value.toString()}]` : JSON.stringify(value)
  }
  if (value instanceof RegExp) {
    return JSON.stringify(normalizeConfigString(value.toString(), buildDir, buildId))
  }
  if (seen.has(value)) {
    return '"[circular]"'
  }
  seen.add(value)
  let out: string
  if (Array.isArray(value)) {
    out = '[' + value.map(item => stableStringify(item, buildDir, buildId, seen)).join(',') + ']'
  } else {
    const keys = Object.keys(value as Record<string, unknown>).sort()
    out = '{' + keys.map(k => `${JSON.stringify(k)}:${stableStringify((value as Record<string, unknown>)[k], buildDir, buildId, seen)}`).join(',') + '}'
  }
  seen.delete(value)
  return out
}

function hashConfig (value: unknown, buildDir: string, buildId: string): string {
  return sha256(stableStringify(value, buildDir, buildId)).slice(0, 16)
}

function statCached (state: EnvCacheState, filePath: string): [mtimeMs: number, size: number] {
  const existing = state.statCache.get(filePath)
  if (existing) {
    return existing
  }
  let meta: [number, number]
  try {
    const s = statSync(filePath)
    meta = s.isFile() ? [s.mtimeMs, s.size] : [-1, -1]
  } catch {
    meta = [-1, -1]
  }
  state.statCache.set(filePath, meta)
  return meta
}

function depsStillValid (state: EnvCacheState, deps: DepEntry[] | undefined): boolean {
  if (!deps?.length) {
    return true
  }
  let valid = true
  for (const [filePath, mtimeMs, size] of deps) {
    const [curMtime, curSize] = statCached(state, filePath)
    if (curMtime !== mtimeMs || curSize !== size) {
      invalidateVueTypeCache(filePath)
      valid = false
    }
  }
  return valid
}

function snapshotDeps (state: EnvCacheState, deps: Set<string>): DepEntry[] | undefined {
  if (deps.size === 0) {
    return undefined
  }
  const out: DepEntry[] = []
  for (const filePath of deps) {
    const [mtimeMs, size] = statCached(state, filePath)
    out.push([filePath, mtimeMs, size])
  }
  return out
}

function normalizeCacheId (id: string, buildDir: string): string {
  return id.includes(buildDir) ? id.replaceAll(buildDir, '<buildDir>') : id
}

function serializeResult (raw: unknown, inputCode?: string): { ok: true, value: SerializedTransformResult | null } | { ok: false } {
  if (raw === undefined || raw === null) {
    return { ok: true, value: null }
  }
  if (typeof raw === 'string') {
    return { ok: true, value: { code: raw } }
  }
  if (typeof raw === 'object' && 'code' in raw && typeof (raw as { code?: unknown }).code === 'string') {
    const obj = raw as { code: string, map?: unknown, moduleType?: unknown, ast?: unknown, meta?: unknown, syntheticNamedExports?: unknown, moduleSideEffects?: unknown }
    if (obj.ast !== undefined || obj.syntheticNamedExports !== undefined || obj.moduleSideEffects !== undefined) {
      return { ok: false }
    }
    let serializedMeta: Record<string, unknown> | undefined
    if (obj.meta !== undefined && obj.meta !== null) {
      if (typeof obj.meta === 'object') {
        try {
          serializedMeta = JSON.parse(JSON.stringify(obj.meta)) as Record<string, unknown>
        } catch {
          return { ok: false }
        }
      } else {
        return { ok: false }
      }
    }
    let serializedMap: Rollup.SourceMapInput | undefined
    if (obj.map !== undefined && obj.map !== null) {
      if (typeof obj.map === 'string') {
        serializedMap = obj.map
      } else if (typeof obj.map === 'object') {
        try {
          const cloned = JSON.parse(JSON.stringify(obj.map)) as Record<string, unknown>
          // Drop duplicate `sourcesContent` when it matches the input source so cache files stay compact
          if (inputCode !== undefined && Array.isArray(cloned.sourcesContent) && cloned.sourcesContent.length === 1 && cloned.sourcesContent[0] === inputCode) {
            cloned.sourcesContent = [null]
          }
          serializedMap = cloned as unknown as Rollup.SourceMapInput
        } catch {
          return { ok: false }
        }
      } else {
        return { ok: false }
      }
    }
    return {
      ok: true,
      value: {
        code: obj.code,
        ...(serializedMap !== undefined ? { map: serializedMap } : {}),
        ...(typeof obj.moduleType === 'string' ? { moduleType: obj.moduleType } : {}),
        ...(serializedMeta !== undefined ? { meta: serializedMeta } : {}),
      },
    }
  }
  return { ok: false }
}

function toHookReturn (cached: SerializedTransformResult | null, inputCode?: string): SerializedTransformResult | undefined {
  if (cached === null) {
    return undefined
  }
  if (cached.map === undefined) {
    return { ...cached }
  }
  if (typeof cached.map === 'object' && cached.map !== null) {
    const map = { ...cached.map }
    if (inputCode !== undefined && Array.isArray(map.sourcesContent) && map.sourcesContent.length === 1 && map.sourcesContent[0] === null) {
      map.sourcesContent = [inputCode]
    }
    return { ...cached, map }
  }
  return { ...cached, map: cached.map }
}

function normalizeConfigString (value: string, buildDir: string, buildId: string): string {
  let out = value
  if (buildDir && out.includes(buildDir)) {
    out = out.replaceAll(buildDir, '<buildDir>')
  }
  if (buildId && out.includes(buildId)) {
    out = out.replaceAll(buildId, '<buildId>')
  }
  return out
}

/**
 * Persists pure transform results (`vite:vue` and core Nuxt AST transforms) across production
 * builds when `experimental.buildCache` is enabled, so incremental builds after editing a subset
 * of files reuse previously compiled modules.
 */
export function TransformCachePlugin (nuxt: Nuxt): Plugin | undefined {
  if (!isBuildCacheEnabled(nuxt)) {
    return
  }

  const cacheDir = join(getBuildCacheDir(nuxt), 'transforms')
  const buildDir = nuxt.options.buildDir
  const envStates = new Map<string, EnvCacheState>()
  let dependencies = ''
  let viteVue: (Plugin & { api?: { options?: { isProduction?: boolean, sourceMap?: boolean, features?: unknown, compiler?: { version?: string } } } }) | undefined

  function getEnvState (envName: string, config: ResolvedConfig): EnvCacheState | undefined {
    if (envName !== 'client' && envName !== 'ssr') {
      return undefined
    }
    let state = envStates.get(envName)
    if (!state) {
      const envConfig = config.environments?.[envName]
      const buildId = nuxt.options.buildId
      const viteVueOptions = (nuxt.options.vite.vue ?? {}) as unknown as Record<string, unknown>
      // what `vite:vue` resolved, including `isProduction`, which it reads from `NODE_ENV`
      const envVue = (envConfig?.plugins?.find(plugin => plugin.name === 'vite:vue') as typeof viteVue) ?? viteVue
      const resolved = envVue?.api?.options
      const key = hashConfig({
        isProduction: config.isProduction,
        mode: config.mode,
        version: CACHE_FORMAT_VERSION,
        nuxtVersion: nuxt._version,
        dependencies,
        envName,
        rootDir: nuxt.options.rootDir,
        sourcemap: envConfig?.build?.sourcemap ?? config.build.sourcemap,
        define: envConfig?.define ?? config.define,
        alias: nuxt.options.alias,
        optimization: nuxt.options.optimization,
        vue: {
          runtimeCompiler: nuxt.options.vue.runtimeCompiler,
          propsDestructure: nuxt.options.vue.propsDestructure,
          vapor: nuxt.options.vue.vapor,
          compilerOptions: nuxt.options.vue.compilerOptions,
        },
        viteVue: {
          ...viteVueOptions,
          isProduction: resolved?.isProduction,
          sourceMap: resolved?.sourceMap,
          features: resolved?.features,
          pluginVersion: envVue?.version,
          compilerVersion: resolved?.compiler?.version,
        },
        components: {
          options: nuxt.options.components,
          compilerComponentResolution: nuxt.options.experimental.compilerComponentResolution,
          componentIslands: nuxt.options.experimental.componentIslands,
          lazyHydration: nuxt.options.experimental.lazyHydration,
          resolved: (nuxt.apps.default?.components ?? []).map(c => [
            c.pascalName,
            c.filePath,
            c.export,
            c.mode,
            c._raw,
            c.island,
            c.global,
            c.chunkName,
            c.prefetch,
            c.preload,
          ]),
        },
        imports: {
          autoImport: nuxt.options.imports.autoImport,
          nativeInject: nuxt.options.imports.nativeInject,
          transform: nuxt.options.imports.transform,
        },
        importsVfs: nuxt.vfs['#build/imports.mjs'] ?? '',
      }, buildDir, buildId)
      state = {
        file: join(cacheDir, `${envName}-${key}.json`),
        entries: new Map(),
        loaded: false,
        dirty: false,
        sfcInputHashes: new Map(),
        sfcDeps: new Map(),
        statCache: new Map(),
      }
      envStates.set(envName, state)
    }
    return state
  }

  async function ensureLoaded (state: EnvCacheState): Promise<void> {
    if (state.loaded) {
      return
    }
    state.loaded = true
    if (!existsSync(state.file)) {
      return
    }
    try {
      const parsed = JSON.parse(await readFile(state.file, 'utf8')) as SerializedCacheFile
      if (parsed?.version === CACHE_FORMAT_VERSION && parsed.entries && typeof parsed.entries === 'object') {
        for (const [k, v] of Object.entries(parsed.entries)) {
          state.entries.set(k, v)
        }
      }
    } catch {
      // ignore unreadable cache
    }
  }

  async function flushState (state: EnvCacheState): Promise<void> {
    if (!state.dirty) {
      return
    }
    state.dirty = false
    const entries: Record<string, CacheEntry> = {}
    let count = 0
    for (const [k, v] of state.entries) {
      if (count++ >= MAX_CACHE_ENTRIES) {
        break
      }
      entries[k] = v
    }
    const tmpFile = `${state.file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await mkdir(cacheDir, { recursive: true })
      await writeFile(tmpFile, JSON.stringify({ version: CACHE_FORMAT_VERSION, entries } satisfies SerializedCacheFile), 'utf8')
      await rename(tmpFile, state.file)
    } catch {
      await unlink(tmpFile).catch(() => {})
    }
  }

  function wrapTransformPlugin (plugin: Plugin, config: ResolvedConfig) {
    const pluginName = plugin.name
    const isVuePlugin = pluginName === 'vite:vue'
    const isImportsPlugin = pluginName.startsWith('nuxt:imports-transform')

    if (plugin.transform) {
      const origHook = plugin.transform
      const origHandler = typeof origHook === 'function' ? origHook : origHook.handler
      const wrappedHandler: typeof origHandler = async function (this, code, id, options) {
        const envName = this.environment?.name
        const state = envName ? getEnvState(envName, config) : undefined
        if (!state) {
          return origHandler.call(this, code, id, options)
        }

        if (isVuePlugin) {
          if (id.includes('?') || EXTERNAL_SRC_BLOCK_RE.test(code)) {
            return origHandler.call(this, code, id, options)
          }
          const inputHash = sha256(code)
          const normalizedId = normalizeCacheId(id, buildDir)
          state.sfcInputHashes.set(normalizedId, inputHash)
          const cacheKey = `T:${pluginName}:${normalizedId}`
          const cached = state.entries.get(cacheKey)
          if (cached && cached.inputHash === inputHash && depsStillValid(state, cached.deps)) {
            state.sfcDeps.set(normalizedId, cached.deps)
            addBuildInputs(nuxt, envName!, cached.deps?.map(([file]) => file) ?? [])
            return toHookReturn(cached.result, code)
          }
          const deps = new Set<string>()
          const result = await withVueScriptDepTracker(deps, () => origHandler.call(this, code, id, options))
          addBuildInputs(nuxt, envName!, deps)
          const depSnapshot = snapshotDeps(state, deps)
          state.sfcDeps.set(normalizedId, depSnapshot)
          const serialized = serializeResult(result, code)
          if (serialized.ok) {
            state.entries.set(cacheKey, {
              inputHash,
              result: serialized.value,
              deps: depSnapshot,
            })
            state.dirty = true
          }
          return result
        }

        const inputHash = sha256(code)
        const normalizedId = normalizeCacheId(id, buildDir)
        const cacheKey = `T:${pluginName}:${normalizedId}`
        const cached = state.entries.get(cacheKey)
        if (cached && cached.inputHash === inputHash) {
          return toHookReturn(cached.result, code)
        }
        const result = await origHandler.call(this, code, id, options)
        if (isImportsPlugin && typeof result === 'object' && result && 'code' in result && typeof result.code === 'string' && result.code.includes('#app/composables/script-stubs')) {
          return result
        }
        const serialized = serializeResult(result, code)
        if (serialized.ok) {
          state.entries.set(cacheKey, { inputHash, result: serialized.value })
          state.dirty = true
        }
        return result
      }
      plugin.transform = typeof origHook === 'function' ? wrappedHandler : { ...origHook, handler: wrappedHandler }
    }

    if (isVuePlugin && plugin.load) {
      const origLoad = plugin.load
      const origHandler = typeof origLoad === 'function' ? origLoad : origLoad.handler
      const wrappedLoad: typeof origHandler = async function (this, id, options) {
        const envName = this.environment?.name
        const state = envName ? getEnvState(envName, config) : undefined
        if (!state || id === '\0plugin-vue:export-helper' || !id.includes('?vue')) {
          return origHandler.call(this, id, options)
        }
        const baseFilename = normalizeCacheId(id.replace(VUE_QUERY_RE, ''), buildDir)
        const sfcHash = state.sfcInputHashes.get(baseFilename)
        if (!sfcHash) {
          return origHandler.call(this, id, options)
        }
        const normalizedId = normalizeCacheId(id, buildDir)
        const cacheKey = `L:${pluginName}:${normalizedId}`
        const cached = state.entries.get(cacheKey)
        if (cached && cached.inputHash === sfcHash && depsStillValid(state, cached.deps)) {
          addBuildInputs(nuxt, envName!, cached.deps?.map(([file]) => file) ?? [])
          return toHookReturn(cached.result)
        }
        const deps = new Set<string>()
        const result = await withVueScriptDepTracker(deps, () => origHandler.call(this, id, options))
        addBuildInputs(nuxt, envName!, deps)
        const ownDeps = snapshotDeps(state, deps)
        const parentDeps = state.sfcDeps.get(baseFilename)
        const combinedDeps = ownDeps && parentDeps
          ? [...parentDeps, ...ownDeps]
          : (ownDeps ?? parentDeps)
        const serialized = serializeResult(result)
        if (serialized.ok) {
          state.entries.set(cacheKey, {
            inputHash: sfcHash,
            result: serialized.value,
            deps: combinedDeps,
          })
          state.dirty = true
        }
        return result
      }
      plugin.load = typeof origLoad === 'function' ? wrappedLoad : { ...origLoad, handler: wrappedLoad }
    }
  }

  let resolvedConfig: ResolvedConfig | undefined
  const wrappedPlugins = new WeakSet<Plugin>()

  return {
    name: 'nuxt:transform-cache',
    enforce: 'post',
    async configResolved (config) {
      resolvedConfig = config
      dependencies = await getDependencyHash(nuxt)
      viteVue = config.plugins.find(plugin => plugin.name === 'vite:vue')
      for (const plugin of config.plugins) {
        if (CACHED_TRANSFORM_PLUGINS.has(plugin.name) && !wrappedPlugins.has(plugin)) {
          wrappedPlugins.add(plugin)
          wrapTransformPlugin(plugin, config)
        }
      }
    },
    async buildStart () {
      const envName = this.environment?.name
      if (!envName || !resolvedConfig) { return }
      const state = getEnvState(envName, resolvedConfig)
      if (state) {
        await ensureLoaded(state)
      }
    },
    async buildEnd (error) {
      if (error) { return }
      const envName = this.environment?.name
      if (!envName || !resolvedConfig) { return }
      const state = envStates.get(envName)
      if (state) {
        await flushState(state)
      }
    },
  }
}
