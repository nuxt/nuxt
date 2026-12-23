import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createIsIgnored, directoryToURL, resolveTypePaths as resolvePackageTypePaths } from '@nuxt/kit'
import { ignoreAmbientTypeReExportImports, isWithinDir, resolveTypeImportSpecifier } from '@nuxt/kit/internal'
import { resolveModulePath } from 'exsolve'
import escapeRE from 'escape-string-regexp'
import { dirname, isAbsolute, join, relative, resolve } from 'pathe'
import { createUnimport, dedupeDtsExports, scanDirExports, toExports, toTypeDeclarationFile, toTypeReExports } from 'unimport'
import type { Import, InjectImportsOptions, InlinePreset, ScanDirExportsOptions, Unimport } from 'unimport'
import type { Nitro } from 'nitro/types'
import type { Nuxt, ServerImportsOptions } from '@nuxt/schema'
import { nitroBuildDiagnostics } from './diagnostics.ts'
import { GLOB_SUFFIX_RE } from './utils.ts'

export interface ServerAutoImportsRefreshResult {
  /** Whether the runtime imports injected into server modules or `#imports/server` changed. */
  runtimeChanged: boolean
  /** Whether the type declarations for server auto-imports changed. */
  typesChanged: boolean
}

export interface ServerAutoImports {
  /** Inject auto-imports into a server module, or `undefined` when auto-imports are disabled. */
  injectImports: (code: string, id: string, options?: InjectImportsOptions) => Promise<Awaited<ReturnType<Unimport['injectImports']>> | undefined>
  /** Rescan the auto-import directories and report whether runtime or type imports changed. */
  refresh: () => Promise<ServerAutoImportsRefreshResult>
  /** The full set of auto-imports available in the server program. */
  getImports: () => Promise<Import[]>
  /** Write `#imports` and the type declarations for the server program. */
  writeTypes: () => Promise<void>
  /** Render the ambient declarations of the auto-imports, leaving out the values named in `exclude`. */
  renderDeclarations: (exclude?: ReadonlySet<string>) => Promise<string>
  /** Render the module `#imports/server` resolves to. */
  renderModule: () => Promise<string>
  /**
   * The directory a bare import source is resolved from, for a registered source that the
   * project root cannot resolve but one of `modulesDir` can.
   */
  resolveSourceDir: (source: string) => Promise<string | undefined>
  /** `paths` substitutions for the sources `resolveSourceDir` resolves, keyed as the declarations name them. */
  getSourceTypePaths: () => Promise<Record<string, [string]>>
  /** Path of the generated module `#imports/server` resolves to in the server program. */
  importsModulePath: string
  /** Path of the generated ambient declarations of the auto-imports, referenced by the server program. */
  globalsPath: string
  /** Whether auto-imports are enabled at all. */
  enabled: boolean
}

export interface ServerAutoImportsContext {
  /** Directories whose exports are not auto-imported, but are reported when used without an import. */
  nestedUtilsDirs?: string[]
  /** Presets that are not auto-imported, but are reported when used without an import. */
  disabledPresets?: InlinePreset[] | (() => Promise<InlinePreset[]>)
  /** Nitro v2 presets that only the compat layer provides, reported when used without an import. */
  legacyOnlyPresets?: InlinePreset[]
  /** Whether the server build installs the Nitro v2 compat layer, which provides a global `$fetch`. */
  nitroV2CompatActive?: () => boolean
}

const MAX_REPORTED_FILES = 10
const DOLLAR_FETCH_RE = /(?<![\w$.])\$fetch\b/
const BARE_SPECIFIER_RE = /^(?:@[\w.-]+\/)?\w[\w.-]*(?:\/|$)/
const SOURCE_RESOLVE_CONDITIONS = ['node', 'import', 'require']
const TYPE_SOURCE_RESOLVE_CONDITIONS = ['types', ...SOURCE_RESOLVE_CONDITIONS]
const SOURCE_TYPES_PREFIX = '#internal/server-imports/'
const GLOBAL_FETCH_IMPORT: Import = { name: '$fetch', from: 'ofetch' }
/** What to use instead of a Nitro v2 auto-import that only the compat layer provides. */
const LEGACY_ONLY_IMPORT_HINTS: Record<string, string> = {
  defineRenderHandler: 'For `defineRenderHandler`, use `defineHandler` from `nuxt/server` and return a `Response`, or set `event.res.status` and `event.res.headers` and return the body directly.',
  useEvent: 'For `useEvent`, pass the `event` your handler receives down to where you need it, or call `useRequest()` from `nitro/context` if the request is enough (requires `experimental.asyncContext`).',
}

/** Creates and applies the auto-imports available to the modules the server builder bundles. */
export function createServerAutoImports (nuxt: Nuxt, options: ServerImportsOptions, typesDir: string, context: ServerAutoImportsContext = {}): ServerAutoImports {
  const enabled = options.autoImport !== false
  const importsModulePath = join(typesDir, 'types/server-imports')
  // substitutions are resolved relative to the generated file itself, not to `typesDir`
  const importsModuleDir = dirname(importsModulePath)
  const globalsPath = join(importsModuleDir, 'server-globals.d.ts')

  const ctx: Unimport = createUnimport({
    parser: 'oxc',
    injectAtEnd: true,
    presets: options.presets ?? [],
    imports: options.imports ?? [],
    addons: { addons: [] },
  })

  const isIgnored = createIsIgnored(nuxt)
  const scanDirs = options.dirs ?? []
  const nestedUtilsDirs = enabled ? context.nestedUtilsDirs ?? [] : []
  const nestedUtilsCtx = nestedUtilsDirs.length > 0
    ? createUnimport({ parser: 'oxc', presets: [], imports: [], addons: { addons: [] } })
    : undefined
  const reportedNestedUtils = new Set<string>()
  const disabledPresetsInput = enabled ? context.disabledPresets : undefined
  const hasDisabledPresets = typeof disabledPresetsInput === 'function' || (Array.isArray(disabledPresetsInput) && disabledPresetsInput.length > 0)
  let disabledPresetsCtxPromise: Promise<Unimport | undefined> | undefined
  let globalFetchCtx = hasDisabledPresets
    ? undefined
    : createUnimport({ parser: 'oxc', presets: [], imports: [GLOBAL_FETCH_IMPORT], addons: { addons: [] } })
  const getDisabledPresetsCtx = () => {
    if (!hasDisabledPresets) {
      return undefined
    }
    return disabledPresetsCtxPromise ??= Promise.resolve(typeof disabledPresetsInput === 'function' ? disabledPresetsInput() : disabledPresetsInput)
      .then((presets) => {
        if (presets && presets.length > 0) {
          return createUnimport({ parser: 'oxc', presets, imports: [GLOBAL_FETCH_IMPORT], addons: { addons: [] } })
        }
        globalFetchCtx ??= createUnimport({ parser: 'oxc', presets: [], imports: [GLOBAL_FETCH_IMPORT], addons: { addons: [] } })
        return undefined
      })
  }
  const legacyOnlyPresets = enabled ? context.legacyOnlyPresets ?? [] : []
  const legacyOnlyNames = collectPresetImportNames(legacyOnlyPresets)
  const legacyOnlyPattern = legacyOnlyNames.length > 0
    ? new RegExp(`(?<![\\w$]|(?<!\\.\\.)\\.)(?:${legacyOnlyNames.map(name => escapeRE(name)).join('|')})(?![\\w$])`)
    : undefined
  let legacyOnlyCtx: Unimport | undefined
  const reportedLegacyOnly = new Map<string, string>()
  const pendingLegacyOnlyReports = new Map<string, string[]>()
  let legacyOnlyReportTimer: ReturnType<typeof setTimeout> | undefined
  const reportedPresetFiles = new Set<string>()
  const pendingPresetReports = new Map<string, Import[]>()
  let presetReportTimer: ReturnType<typeof setTimeout> | undefined
  const reportedGlobalFetch = new Set<string>()
  const pendingGlobalFetch = new Set<string>()
  let globalFetchTimer: ReturnType<typeof setTimeout> | undefined

  // the project comes first in `_layers`, so it gets the highest priority; the floor of 1 is
  // unimport's default, so a scanned util still takes precedence over a preset of the same name
  const layerPriorities = nuxt.options._layers
    .map((layer, i) => [layer.config.rootDir, nuxt.options._layers.length - i] as const)
    .sort(([a], [b]) => b.length - a.length)

  let sourceDirs: Promise<Map<string, string>> | undefined
  function resolveSourceDirs () {
    sourceDirs ??= init().then(async () => {
      const dirs = new Map<string, string>()
      const searchDirs = [nuxt.options.rootDir, ...nuxt.options.modulesDir ?? []]
      const sources = (await ctx.getImports()).flatMap((i): Array<[string, string[]]> => [[i.from, SOURCE_RESOLVE_CONDITIONS], ...i.typeFrom ? [[i.typeFrom, TYPE_SOURCE_RESOLVE_CONDITIONS] as [string, string[]]] : []])
      for (const [source, conditions] of sources) {
        if (dirs.has(source) || !BARE_SPECIFIER_RE.test(source)) { continue }
        const dir = searchDirs.find(dir => resolveModulePath(source, { from: directoryToURL(dir), conditions, try: true }))
        if (dir && dir !== nuxt.options.rootDir) {
          dirs.set(source, dir)
        }
      }
      return dirs
    })
    return sourceDirs
  }

  function renderModule (imports: Import[]) {
    return (toExports(imports, importsModuleDir).trim() || 'export {}') + '\n'
  }

  let initialised: Promise<void> | undefined
  function init () {
    initialised ??= (async () => {
      await ctx.init()
      await scan()
    })()
    return initialised
  }

  async function scan () {
    const fileFilter = (file: string) => !isIgnored(file)
    const [nestedScanned, mainScanned] = await Promise.all([
      nestedUtilsCtx
        ? scanExistingDirExports(nestedUtilsDirs, nuxt.options.rootDir, { fileFilter })
        : undefined,
      scanDirs.length > 0
        ? scanExistingDirExports(scanDirs, nuxt.options.rootDir, { fileFilter })
        : undefined,
    ])
    if (nestedUtilsCtx && nestedScanned) {
      await nestedUtilsCtx.modifyDynamicImports(() => nestedScanned.filter(i => !i.type))
    }
    if (!mainScanned) {
      await ctx.modifyDynamicImports(() => [])
      return
    }
    for (const i of mainScanned) {
      i.priority ??= layerPriorities.find(([dir]) => isWithinDir(i.from, dir))?.[1]
    }
    await ctx.modifyDynamicImports(() => mainScanned)
  }

  async function reportNestedUtils (code: string, id: string) {
    if (!nestedUtilsCtx || (await nestedUtilsCtx.getImports()).length === 0) { return }
    const { imports } = await nestedUtilsCtx.injectImports(code, id, { autoImport: true, id } as InjectImportsOptions)
    if (imports.length === 0) { return }
    const names = imports.map(i => `\`${i.as ?? i.name}\` (from \`${relative(nuxt.options.rootDir, i.from)}\`)`).sort()
    const key = id + '\0' + names.join('\0')
    if (reportedNestedUtils.has(key)) { return }
    reportedNestedUtils.add(key)
    nitroBuildDiagnostics.NUXT_B9006({ file: relative(nuxt.options.rootDir, id), count: names.length, names: names.join(', ') })
  }

  async function reportLegacyOnlyImports (code: string, id: string) {
    if (!legacyOnlyPattern) { return }
    if (!legacyOnlyPattern.test(code)) { return clearLegacyOnlyReport(id) }
    legacyOnlyCtx ??= createUnimport({ parser: 'oxc', presets: legacyOnlyPresets, imports: [], addons: { addons: [] } })
    const { imports } = await legacyOnlyCtx.injectImports(code, id, { autoImport: true, id } as InjectImportsOptions)
    if (imports.length === 0) { return clearLegacyOnlyReport(id) }
    const names = imports.map(i => i.as ?? i.name).sort()
    const key = names.join('\0')
    if (reportedLegacyOnly.get(id) === key) { return }
    reportedLegacyOnly.set(id, key)
    pendingLegacyOnlyReports.set(id, names)
    clearTimeout(legacyOnlyReportTimer)
    legacyOnlyReportTimer = setTimeout(flushLegacyOnlyReports, 100)
  }

  /** Forget a file that no longer uses these imports, so it is reported again if they come back. */
  function clearLegacyOnlyReport (id: string) {
    reportedLegacyOnly.delete(id)
    pendingLegacyOnlyReports.delete(id)
  }

  function flushLegacyOnlyReports () {
    const reports = [...pendingLegacyOnlyReports].sort(([a], [b]) => a.localeCompare(b))
    if (reports.length === 0) { return }
    pendingLegacyOnlyReports.clear()
    const allNames = new Set<string>()
    for (const [, names] of reports) {
      for (const name of names) {
        allNames.add(name)
      }
    }
    const files = reports.slice(0, MAX_REPORTED_FILES).map(([id, names]) => `\`${relative(nuxt.options.rootDir, id)}\` (${names.map(name => `\`${name}\``).join(', ')})`)
    if (reports.length > MAX_REPORTED_FILES) {
      files.push(`and ${reports.length - MAX_REPORTED_FILES} more`)
    }
    nitroBuildDiagnostics.NUXT_B9019({
      count: reports.length,
      files: files.join('\n  - '),
      hints: [...allNames].sort().flatMap(name => LEGACY_ONLY_IMPORT_HINTS[name] ?? []).join(' '),
    })
  }

  async function reportDisabledPresets (code: string, id: string) {
    const disabledPresetsCtx = await getDisabledPresetsCtx()
    if (!disabledPresetsCtx) { return }
    const { imports: detected } = await disabledPresetsCtx.injectImports(code, id, { autoImport: true, id } as InjectImportsOptions)
    const imports = detected.filter(i => i.name !== GLOBAL_FETCH_IMPORT.name || i.from !== GLOBAL_FETCH_IMPORT.from)
    if (imports.length < detected.length) {
      queueGlobalFetchReport(id)
    }
    if (imports.length === 0) { return }
    const key = id + '\0' + imports.map(i => i.as ?? i.name).sort().join('\0')
    if (reportedPresetFiles.has(key)) { return }
    reportedPresetFiles.add(key)
    pendingPresetReports.set(id, imports)
    // files are transformed one at a time, so the report waits for the rest of the batch
    clearTimeout(presetReportTimer)
    presetReportTimer = setTimeout(flushDisabledPresetReports, 100)
  }

  function flushDisabledPresetReports () {
    const reports = [...pendingPresetReports].sort(([a], [b]) => a.localeCompare(b))
    pendingPresetReports.clear()
    const bySource = new Map<string, Set<string>>()
    for (const [, imports] of reports) {
      for (const i of imports) {
        const names = bySource.get(i.from) || new Set()
        bySource.set(i.from, names)
        names.add(i.as && i.as !== i.name ? `${i.name} as ${i.as}` : i.name)
      }
    }
    const files = reports.slice(0, MAX_REPORTED_FILES).map(([id, imports]) => `\`${relative(nuxt.options.rootDir, id)}\` (${imports.map(i => `\`${i.as ?? i.name}\``).sort().join(', ')})`)
    if (reports.length > MAX_REPORTED_FILES) {
      files.push(`and ${reports.length - MAX_REPORTED_FILES} more`)
    }
    nitroBuildDiagnostics.NUXT_B9007({
      count: reports.length,
      files: files.join('\n  - '),
      imports: [...bySource].map(([from, names]) => `\`import { ${[...names].sort().join(', ')} } from '${from}'\``).join(', '),
    })
  }

  // TODO: remove in Nuxt 6, with `NUXT_B9011`
  async function reportGlobalFetch (code: string, id: string) {
    if (!globalFetchCtx || reportedGlobalFetch.has(id) || !DOLLAR_FETCH_RE.test(code)) { return }
    const { imports } = await globalFetchCtx.injectImports(code, id, { autoImport: true, id } as InjectImportsOptions)
    if (imports.length > 0) {
      queueGlobalFetchReport(id)
    }
  }

  function queueGlobalFetchReport (id: string) {
    // the compat layer seeds `globalThis.$fetch` before the server handles a request
    if (reportedGlobalFetch.has(id) || context.nitroV2CompatActive?.()) { return }
    reportedGlobalFetch.add(id)
    pendingGlobalFetch.add(id)
    clearTimeout(globalFetchTimer)
    globalFetchTimer = setTimeout(flushGlobalFetchReports, 100)
  }

  function flushGlobalFetchReports () {
    const ids = [...pendingGlobalFetch].sort()
    pendingGlobalFetch.clear()
    const files = ids.slice(0, MAX_REPORTED_FILES).map(id => `\`${relative(nuxt.options.rootDir, id)}\``)
    if (ids.length > MAX_REPORTED_FILES) {
      files.push(`and ${ids.length - MAX_REPORTED_FILES} more`)
    }
    nitroBuildDiagnostics.NUXT_B9011({ count: ids.length, files: files.join('\n  - ') })
  }

  /**
   * Resolve the module an import's types are read from to a specifier the generated declaration
   * file can name.
   *
   * A bare specifier is left as written so it resolves through the package's `exports` map: an
   * extensionless relative path cannot reach a subpath shipping only `foo.d.mts`, and under
   * `skipLibCheck` that silently widens every symbol from it to `any`. One that only a `modulesDir`
   * copy resolves is named under its own prefix, so its `paths` substitution leaves explicit
   * imports of the package elsewhere to their own resolution.
   */
  const resolvedTypePaths = new Map<string, string>()
  function resolveTypePaths (imports: Import[], sourceDirs: Map<string, string>) {
    for (const i of imports) {
      const from = i.typeFrom || i.from
      if (resolvedTypePaths.has(from)) { continue }

      resolvedTypePaths.set(
        from,
        isAbsolute(from) || from.startsWith('./') || from.startsWith('../')
          ? resolveTypeImportSpecifier(isAbsolute(from) ? from : resolve(importsModuleDir, from), importsModuleDir)
          : sourceDirs.has(from) ? SOURCE_TYPES_PREFIX + from : from,
      )
    }
  }

  async function renderDeclarations (exclude?: ReadonlySet<string>) {
    // with `autoImport: false` nothing is injected, so there are no ambient globals to declare
    if (!enabled) { return '' }
    await init()
    const imports = (await ctx.getImports()).filter(i => !i.dtsDisabled && (i.type || !exclude?.has(i.as || i.name)))
    resolveTypePaths(imports, await resolveSourceDirs())
    const options = { exportHelper: false, resolvePath: (i: Import) => resolvedTypePaths.get(i.typeFrom || i.from) ?? i.from }
    const typeImports = imports.filter(i => i.type)
    return [
      toTypeDeclarationFile(imports.filter(i => !i.type), options),
      typeImports.length ? ignoreAmbientTypeReExportImports(toTypeReExports(typeImports, options)) : '',
    ].filter(Boolean).join('\n')
  }

  return {
    enabled,
    importsModulePath,
    globalsPath,

    async injectImports (code, id, injectOptions) {
      if (!enabled) { return undefined }
      await init()
      // `patches/unimport@6.4.0.patch` reads `id` off the options so oxc parses each module in its
      // own language, which it infers from the filename. Server modules arrive untranspiled.
      // TODO: drop the patch, this `id`, and the version pin once unimport threads the id itself.
      const result = await ctx.injectImports(code, id, { autoImport: true, id, ...injectOptions } as InjectImportsOptions)
      const transformed = result.s.toString()
      await reportNestedUtils(transformed, id)
      await reportDisabledPresets(transformed, id)
      await reportLegacyOnlyImports(transformed, id)
      await reportGlobalFetch(transformed, id)
      return result
    },

    async getImports () {
      await init()
      return ctx.getImports()
    },

    async resolveSourceDir (source) {
      return (await resolveSourceDirs()).get(source)
    },

    async getSourceTypePaths () {
      const resolved = await Promise.all([...await resolveSourceDirs()].map(([source, dir]) => resolvePackageTypePaths([source], [dir], { entry: true })))
      return Object.fromEntries(resolved.flat().map(([source, path]) => [SOURCE_TYPES_PREFIX + source, [path]]))
    },

    async refresh () {
      const wasInitialised = Boolean(initialised)
      await init()
      if (!wasInitialised) {
        return { runtimeChanged: true, typesChanged: true }
      }
      const before = getImportSignatures(await ctx.getImports())
      await scan()
      resolvedTypePaths.clear()
      const after = getImportSignatures(await ctx.getImports())
      return {
        runtimeChanged: before.runtime !== after.runtime,
        typesChanged: before.types !== after.types,
      }
    },

    renderDeclarations,

    async writeTypes () {
      await mkdir(join(typesDir, 'types'), { recursive: true })

      await init()
      const imports = await ctx.getImports()
      const sourceDirs = await resolveSourceDirs()
      const declarationImports = imports.filter(i => !i.dtsDisabled)
      resolveTypePaths(declarationImports, sourceDirs)

      // with `autoImport: false` the registered imports stay reachable through an explicit
      // `import { x } from '#imports/server'`, so the module is still emitted
      const declarations = await renderDeclarations()

      // kept apart from the globals, so a program loading the module through an explicit import
      // does not also receive the server's ambient declarations
      const reExports = renderTypeReExports(declarationImports, i => resolvedTypePaths.get(i.typeFrom || i.from) ?? i.from)

      await Promise.all([
        writeFile(globalsPath, [declarations.trim(), 'export {}'].filter(Boolean).join('\n') + '\n', 'utf8'),
        writeFile(importsModulePath + '.d.ts', (reExports.trim() || 'export {}') + '\n', 'utf8'),
        writeFile(importsModulePath + '.mjs', renderModule(imports), 'utf8'),
      ])
    },

    async renderModule () {
      await init()
      return renderModule(await ctx.getImports())
    },
  }
}

const SERVER_IMPORTS_TEMPLATES = new Set(['types/shared-imports.d.ts', 'types/app-server-imports.d.ts'])

/**
 * Watch the directories scanned for server auto-imports during development, refreshing
 * declarations, shared/app-server import templates, and Nitro's dev server when exports change.
 */
export function watchServerAutoImports (
  nuxt: Nuxt,
  nitro: Pick<Nitro, 'hooks'>,
  autoImports: Pick<ServerAutoImports, 'refresh' | 'writeTypes'>,
  dirs: string[],
): void {
  if (!nuxt.options.dev || nuxt.options._prepare) {
    return
  }
  const scannedDirs = dirs.map(dir => resolve(nuxt.options.rootDir, dir.replace(GLOB_SUFFIX_RE, '')))
  if (scannedDirs.length === 0) {
    return
  }

  let pendingRefresh: Promise<void> | undefined
  let dirty = false
  let pendingWriteTypes = false
  let pendingUpdateTemplates = false
  let pendingReload = false

  function scheduleRefresh () {
    dirty = true
    if (pendingRefresh) {
      return pendingRefresh
    }
    pendingRefresh = (async () => {
      try {
        while (dirty) {
          let error: unknown
          while (dirty) {
            dirty = false
            try {
              const { runtimeChanged, typesChanged } = await autoImports.refresh()
              if (runtimeChanged || typesChanged) {
                pendingWriteTypes = true
              }
              if (typesChanged) {
                pendingUpdateTemplates = true
              }
              if (runtimeChanged) {
                pendingReload = true
              }
              error = undefined
            } catch (err) {
              error = err
            }
          }
          if (error) {
            throw error
          }
          if (pendingWriteTypes) {
            await autoImports.writeTypes()
            pendingWriteTypes = false
          }
          if (pendingUpdateTemplates) {
            await nuxt.callHook('builder:generateApp', {
              filter: template => SERVER_IMPORTS_TEMPLATES.has(template.filename),
            })
            pendingUpdateTemplates = false
          }
          if (pendingReload) {
            await nitro.hooks.callHook('build:reload')
            pendingReload = false
          }
        }
      } finally {
        dirty = false
        pendingRefresh = undefined
      }
    })()
    return pendingRefresh
  }

  nuxt.hook('builder:watch', async (_event, relativePath) => {
    const path = resolve(nuxt.options.srcDir, relativePath)
    if (!scannedDirs.some(dir => isWithinDir(path, dir))) {
      return
    }
    await scheduleRefresh()
  })
}

function getImportSignatures (imports: Import[]) {
  const runtime: string[] = []
  const types: string[] = []
  for (const i of imports) {
    if (i.disabled) { continue }
    if (!i.type) {
      runtime.push(JSON.stringify([i.from, i.name, i.as ?? i.name, i.priority ?? 1, i.with]))
    }
    if (!i.dtsDisabled) {
      types.push(JSON.stringify([i.from, i.typeFrom, i.name, i.as ?? i.name, Boolean(i.type), i.declarationType, i.priority ?? 1, i.with]))
    }
  }
  runtime.sort()
  types.sort()
  return {
    runtime: runtime.join('\n'),
    types: types.join('\n'),
  }
}

/**
 * Resolve the directories scanned for server auto-imports across all layers.
 *
 * `nestedUtils` also scans the subdirectories of each `server/utils`.
 */
export function resolveServerImportDirs (nuxt: Nuxt, options: { nestedUtils?: boolean } = {}): string[] {
  const dirs = new Set<string>()

  for (const layer of getScannedLayers(nuxt)) {
    const shared = layer.config.dir?.shared ?? 'shared'
    dirs.add(join(layer.config.rootDir, shared, 'utils'))
    dirs.add(join(layer.config.rootDir, shared, 'types'))
    dirs.add(join(getServerDir(layer), options.nestedUtils ? 'utils/**/*' : 'utils'))
    dirs.add(join(getServerDir(layer), 'types'))
  }

  return [...dirs]
}

/** Resolve the subdirectories of each layer's `server/utils`. */
export function resolveNestedServerUtilsDirs (nuxt: Nuxt): string[] {
  return getScannedLayers(nuxt).map(layer => join(getServerDir(layer), 'utils/*/**/*'))
}

type NuxtLayer = Nuxt['options']['_layers'][number]

function getScannedLayers (nuxt: Nuxt): NuxtLayer[] {
  if (nuxt.options.imports.scan === false) { return [] }
  // Layer disabled scanning for itself
  return nuxt.options._layers.filter(layer => layer.config?.imports?.scan !== false)
}

function getServerDir (layer: NuxtLayer): string {
  return layer.config.serverDir ?? join(layer.config.rootDir, 'server')
}

function renderTypeReExports (imports: Import[], resolveFrom: (i: Import) => string): string {
  const bySource = new Map<string, Import[]>()
  for (const item of imports) {
    const from = resolveFrom(item)
    const list = bySource.get(from)
    if (list) {
      list.push(item)
    } else {
      bySource.set(from, [item])
    }
  }

  const lines: string[] = []
  for (const [from, items] of bySource) {
    const byAlias = new Map<string, Import>()
    const starByAlias = new Map<string, Import>()
    for (const item of items) {
      if (item.name === '*') {
        if (item.as) {
          const existing = starByAlias.get(item.as)
          if (!existing || (existing.type && !item.type)) {
            starByAlias.set(item.as, item)
          }
        }
        continue
      }
      const key = String(item.as ?? item.name)
      const existing = byAlias.get(key)
      if (!existing || (existing.type && !item.type)) {
        byAlias.set(key, item)
      }
    }
    for (const [alias, item] of starByAlias) {
      lines.push(`export ${item.type ? 'type ' : ''}* as ${alias} from '${from}';`)
    }
    if (byAlias.size > 0) {
      const specifiers = [...byAlias.values()].map((item) => {
        const name = item.as === undefined || item.name === item.as ? item.name : `${item.name} as ${item.as}`
        return item.type ? `type ${name}` : name
      })
      lines.push(`export { ${specifiers.join(', ')} } from '${from}';`)
    }
  }
  return lines.join('\n')
}

const GLOB_META_RE = /[*?[\]{}()]/

function getStaticGlobBase (pattern: string): string {
  const normalized = pattern.replace(/\\/g, '/')
  const match = GLOB_META_RE.exec(normalized)
  if (!match) {
    return normalized
  }
  const prefix = normalized.slice(0, match.index)
  const lastSlash = prefix.lastIndexOf('/')
  return lastSlash === -1 ? '' : prefix.slice(0, lastSlash)
}

async function scanExistingDirExports (dirs: string[], rootDir: string, options: ScanDirExportsOptions): Promise<Import[]> {
  if (dirs.length === 0) {
    return []
  }
  if (dirs.some(dir => dir.startsWith('!'))) {
    return scanDirExports(dirs, { cwd: rootDir, ...options })
  }
  const existing = dirs.filter((dir) => {
    const base = getStaticGlobBase(dir)
    if (!base) { return true }
    return existsSync(isAbsolute(base) ? base : resolve(rootDir, base))
  })
  if (existing.length === 0) {
    return []
  }
  const scanOne = (dir: string) => {
    const base = getStaticGlobBase(dir)
    const cwd = isAbsolute(dir) && base ? dirname(base) : rootDir
    return scanDirExports([dir], { cwd, ...options })
  }
  if (existing.length === 1) {
    return scanOne(existing[0]!)
  }
  const results = await Promise.all(existing.map(scanOne))
  const seen = new Set<string>()
  const merged: Import[] = []
  for (const list of results) {
    for (const item of list) {
      const key = `${item.from}\0${item.name}\0${item.as ?? ''}\0${item.type ? 1 : 0}`
      if (!seen.has(key)) {
        seen.add(key)
        merged.push(item)
      }
    }
  }
  return dedupeDtsExports(merged)
}

function collectPresetImportNames (presets: InlinePreset[]): string[] {
  const names: string[] = []
  for (const preset of presets) {
    for (const entry of preset.imports) {
      if (typeof entry === 'string') {
        names.push(entry)
      } else if (Array.isArray(entry)) {
        names.push(entry[1] ?? entry[0])
      } else if ('imports' in entry) {
        names.push(...collectPresetImportNames([entry]))
      } else {
        names.push(entry.as ?? entry.name)
      }
    }
  }
  return names
}
