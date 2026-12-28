import { existsSync, promises as fsp } from 'node:fs'
import { fileURLToPath } from 'node:url'
import process from 'node:process'
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'pathe'
import { glob } from 'tinyglobby'
import { resolveModulePath } from 'exsolve'
import { resolveAlias as _resolveAlias, normalizeAliases } from 'pathe/utils'
import { directoryToURL } from './internal/esm.ts'
import { parseNodeModulePath } from './internal/node-module.ts'
import { tryUseNuxt } from './context.ts'
import { isIgnored } from './ignore.ts'
import { type RequirePicked, toArray } from './utils.ts'
import { kitDiagnostics } from './diagnostics/kit-api.ts'
import { DEFAULT_JS_FILE_EXTENSIONS } from './constants.ts'

export interface ResolvePathOptions {
  /** Base for resolving paths from. Default is Nuxt rootDir. */
  cwd?: string

  /** An object of aliases. Default is Nuxt configured aliases. */
  alias?: Record<string, string>

  /**
   * The file extensions to try.
   * Default is Nuxt configured extensions.
   *
   * Isn't considered when `type` is set to `'dir'`.
   */
  extensions?: string[]

  /**
   * Whether to resolve files that exist in the Nuxt VFS (for example, as a Nuxt template).
   * @default false
   */
  virtual?: boolean

  /**
   * Whether to fallback to the original path if the resolved path does not exist instead of returning the normalized input path.
   * @default false
   */
  fallbackToOriginal?: boolean
  /**
   * Conditions to apply when resolving package exports.
   * @default ['node', 'import']
   *
   * Conditions are applied without order.
   */
  conditions?: string[]
  /**
   * The type of the path to be resolved.
   * @default 'file'
   */
  type?: PathType
}

/**
 * Resolve the full path to a file or a directory (based on the provided type), respecting Nuxt alias and extensions options.
 *
 * If a path cannot be resolved, normalized input will be returned unless the `fallbackToOriginal` option is set to `true`,
 * in which case the original input path will be returned.
 */
export async function resolvePath (path: string, opts: ResolvePathOptions = {}): Promise<string> {
  const { type = 'file' } = opts

  const res = await _resolvePathGranularly(path, { ...opts, type })

  if (res.type === type) {
    return res.path
  }

  return opts.fallbackToOriginal ? path : res.path
}

/**
 * Try to resolve the first existing file in paths, or directory when `type` is `'dir'`
 */
export function findPath (paths: string | string[], opts?: ResolvePathOptions): Promise<string | null>
/**
 * @deprecated Use the `type` option instead: `findPath(paths, { type: 'dir' })`.
 */
export function findPath (paths: string | string[], opts: ResolvePathOptions | undefined, pathType: PathType): Promise<string | null>
export async function findPath (paths: string | string[], opts?: ResolvePathOptions, pathType: PathType = 'file'): Promise<string | null> {
  const type = opts?.type || pathType

  for (const path of toArray(paths)) {
    const res = await _resolvePathGranularly(path, {
      ...opts,
      type,
    })

    if (!res.type || res.type !== type) {
      continue
    }

    if (res.virtual || await existsSensitive(res.path)) {
      return res.path
    }
  }
  return null
}

/**
 * Resolve path aliases respecting Nuxt alias options
 */
export function resolveAlias (path: string, alias?: Record<string, string>): string {
  alias ||= tryUseNuxt()?.options.alias || {}
  return _resolveAliasWithMemoizedAliases(path, alias)
}

// TODO: remove once https://github.com/unjs/pathe/pull/280 is released
const normalizedAliasesCache = new WeakMap<Record<string, string>, { entries: [string, string][], aliases: Record<string, string> }>()

function _resolveAliasWithMemoizedAliases (path: string, aliases: Record<string, string>): string {
  const entries = Object.entries(aliases)
  let cached = normalizedAliasesCache.get(aliases)
  if (!cached || !_entriesEqual(cached.entries, entries)) {
    cached = { entries, aliases: normalizeAliases(aliases) }
    normalizedAliasesCache.set(aliases, cached)
  }
  return _resolveAlias(path, cached.aliases)
}

function _entriesEqual (a: [string, string][], b: [string, string][]): boolean {
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (a[i]![0] !== b[i]![0] || a[i]![1] !== b[i]![1]) {
      return false
    }
  }
  return true
}

export interface Resolver {
  resolve (...path: string[]): string
  resolvePath (path: string, opts?: ResolvePathOptions): Promise<string>
}

/**
 * Create a relative resolver
 */
export function createResolver (base: string | URL): Resolver {
  if (!base) {
    throw kitDiagnostics.NUXT_B8002({}, { method: 'error' })
  }

  base = base.toString()
  if (base.startsWith('file://')) {
    base = dirname(fileURLToPath(base))
  }

  return {
    resolve: (...path) => resolve(base, ...path),
    resolvePath: (path, opts) => resolvePath(path, { cwd: base, ...opts }),
  }
}

export async function resolveNuxtModule (base: string, paths: string[]): Promise<string[]> {
  const resolved: string[] = []
  const resolver = createResolver(base)

  for (const path of paths) {
    if (path.startsWith(base) && !path.includes('node_modules')) {
      resolved.push(path.split('/index.ts')[0]!)
      continue
    }
    const resolvedPath = await resolver.resolvePath(path)
    const { dir, name } = parseNodeModulePath(resolvedPath)
    if (dir && name) {
      resolved.push(dir + name)
      continue
    }
    const index = resolvedPath.lastIndexOf(path)
    resolved.push(index === -1 ? dirname(resolvedPath) : resolvedPath.slice(0, index + path.length))
  }

  return resolved
}

// --- Internal ---

type PathType = 'file' | 'dir'

interface PathResolution {
  path: string
  type?: PathType
  virtual?: boolean
}

async function _resolvePathType (path: string, opts: ResolvePathOptions = {}, skipFs = false): Promise<PathResolution | undefined> {
  if (opts?.virtual && existsInVFS(path)) {
    return {
      path,
      type: 'file',
      virtual: true,
    }
  }

  if (skipFs) {
    return
  }

  const stats = await fsp.stat(path).catch(() => null)
  if (stats) {
    return {
      path,
      type: stats.isFile() ? 'file' : 'dir',
      virtual: false,
    }
  }
}

function normalizeExtension (ext: string) {
  return ext.startsWith('.') ? ext : `.${ext}`
}

async function _resolvePathGranularly (path: string, opts: RequirePicked<ResolvePathOptions, 'type'> = { type: 'file' }): Promise<PathResolution> {
  const _path = path
  path = normalize(path)

  // Fast return if the path exists
  if (isAbsolute(path)) {
    const res = await _resolvePathType(path, opts)
    if (res && res.type === opts.type) {
      return res
    }
  }

  const nuxt = tryUseNuxt()
  const cwd = opts.cwd || (nuxt ? nuxt.options.rootDir : process.cwd())
  const extensions = opts.extensions || (nuxt ? nuxt.options.extensions : [...DEFAULT_JS_FILE_EXTENSIONS, '.json'])
  const modulesDir = nuxt ? nuxt.options.modulesDir : []

  path = _resolveAliasWithMemoizedAliases(path, opts.alias ?? nuxt?.options.alias ?? {})

  if (!isAbsolute(path)) {
    path = resolve(cwd, path)
  }

  const res = await _resolvePathType(path, opts)
  if (res && res.type === opts.type) {
    return res
  }

  if (opts.type === 'file') {
    for (const ext of extensions) {
      const normalizedExt = normalizeExtension(ext)

      // path.[ext]
      const extPath = await _resolvePathType(path + normalizedExt, opts)
      if (extPath && extPath.type === 'file') {
        return extPath
      }

      // path/index.[ext]
      const indexPath = await _resolvePathType(join(path, 'index' + normalizedExt), opts, res?.type !== 'dir' /* skip checking if parent is not a directory */)
      if (indexPath && indexPath.type === 'file') {
        return indexPath
      }
    }

    // Try to resolve as module id
    const resolvedModulePath = resolveModulePath(_path, {
      try: true,
      suffixes: ['', 'index'],
      from: [cwd, ...modulesDir].map(d => directoryToURL(d)),
      conditions: opts.conditions,
    })
    if (resolvedModulePath) {
      return {
        path: resolvedModulePath,
        type: 'file',
        virtual: false,
      }
    }
  }

  return {
    path,
  }
}

async function existsSensitive (path: string) {
  const dirFiles = new Set(await fsp.readdir(dirname(path)).catch(() => []))
  return dirFiles.has(basename(path))
}

function existsInVFS (path: string, nuxt = tryUseNuxt()) {
  if (!nuxt) { return false }

  if (path in nuxt.vfs) {
    return true
  }

  const templates = nuxt.apps.default?.templates ?? nuxt.options.build.templates
  return templates.some(template => template.dst === path)
}

/**
 * Resolve absolute file paths in the provided directory with respect to `.nuxtignore` and return them sorted.
 * @param path path to the directory to resolve files in
 * @param pattern glob pattern or an array of glob patterns to match files
 * @param opts options for globbing
 * @param opts.followSymbolicLinks whether to follow symbolic links, default is `true`
 * @param opts.ignore additional glob patterns to ignore
 * @returns sorted array of absolute file paths
 */
export async function resolveFiles (path: string, pattern: string | string[], opts: { followSymbolicLinks?: boolean, ignore?: string | readonly string[] } = {}): Promise<string[]> {
  const patterns = toArray(pattern)
  if (!patterns.some(p => isAbsolute(p) || p.includes('..')) && !existsSync(resolve(path))) {
    return []
  }
  const files: string[] = []
  for (const p of await glob(pattern, { cwd: path, followSymbolicLinks: opts.followSymbolicLinks ?? true, absolute: true, ignore: opts.ignore })) {
    if (!isIgnored(p)) {
      files.push(p)
    }
  }
  return files.sort()
}
