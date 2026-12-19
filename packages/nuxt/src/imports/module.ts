import { existsSync, readFileSync, statSync } from 'node:fs'
import { addBuildPlugin, addTemplate, addTypeTemplate, createIsIgnored, defineNuxtModule, getLayerDirectories, packageName, resolveAlias, resolveTypePaths, updateTemplates, useNuxt } from '@nuxt/kit'
import { headDiagnostics, ignoreAmbientTypeReExportImports, isWithinDir, resolveTypeImportSpecifier, useServerBuild } from '@nuxt/kit/internal'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe'
import type { Import, InlinePreset, ScanDirExportsOptions, Unimport } from 'unimport'
import { createUnimport, dedupeDtsExports, scanDirExports, toExports, toTypeDeclarationFile, toTypeReExports } from 'unimport'
import escapeRE from 'escape-string-regexp'
import { withTrailingSlash } from 'ufo'
import { klona } from 'klona'
import { resolveModulePath } from 'exsolve'
import { hash } from 'ohash'
import { parseAndWalk } from 'oxc-walker'
import type { ESTree } from 'rolldown/utils'

import { linkToAlias, logger, offsetToPosition, resolveToAlias } from '../utils.ts'
import { createScanProblems } from '../core/scan-problems.ts'
import { createFsAccessCheck } from '../runtime/server/dev-error/index.ts'
import type { ProblemScan } from '../core/scan-problems.ts'
import { RemovedImportsPlugin, TransformPlugin, getImportsSignature } from './transform.ts'
import { appCompatPresets, defaultPresets, removedImports } from './presets.ts'
import type { ImportsOptions, NuxtOptions, ResolvedNuxtTemplate } from 'nuxt/schema'

import { pagesImportPresets, routeRulesPresets } from '../pages/module.ts'

const allNuxtPresets = [
  ...pagesImportPresets,
  ...routeRulesPresets,
  ...defaultPresets,
]

export default defineNuxtModule<NuxtOptions['imports']>({
  meta: {
    name: 'nuxt:imports',
    configKey: 'imports',
  },
  setup (_options, nuxt) {
    const options: NuxtOptions['imports'] = {
      ..._options,
      transform: {
        ..._options.transform,
        include: [..._options.transform.include ?? [], new RegExp('^' + escapeRE(withTrailingSlash(nuxt.options.buildDir)))],
      },
      virtualImports: [..._options.virtualImports ?? [], '#imports'],
    }

    // `defaultPresets`/`appCompatPresets` are module-level constants, so clone them before
    // `imports:sources` subscribers get a chance to mutate them for this invocation only
    const presets = klona([
      ...options.presets,
      ...defaultPresets,
      ...options.polyfills ? appCompatPresets : [],
    ]) as InlinePreset[]

    // composables/ dirs from all layers
    let composablesDirs: string[] = []
    if (options.scan) {
      for (const layer of nuxt.options._layers) {
        // Layer disabled scanning for itself
        if (layer.config?.imports?.scan === false) {
          continue
        }

        composablesDirs.push(
          resolve(layer.config.srcDir, 'composables'),
          resolve(layer.config.srcDir, 'utils'),
          resolve(layer.config.srcDir, 'types'),
          resolve(layer.config.rootDir, layer.config.dir?.shared ?? 'shared', 'utils'),
          resolve(layer.config.rootDir, layer.config.dir?.shared ?? 'shared', 'types'),
        )

        for (const dir of (layer.config.imports?.dirs ?? [])) {
          if (dir) {
            composablesDirs.push(resolve(layer.config.srcDir, resolveAlias(dir, nuxt.options.alias)))
          }
        }
      }

      nuxt.hook('modules:done', async () => {
        await nuxt.callHook('imports:dirs', composablesDirs)
        composablesDirs = composablesDirs.map(dir => normalize(dir))
      })

      // Restart nuxt when composable directories are added/removed
      nuxt.hook('builder:watch', (event, relativePath) => {
        if (!['addDir', 'unlinkDir'].includes(event)) { return }

        const path = resolve(nuxt.options.srcDir, relativePath)
        if (composablesDirs.includes(path)) {
          logger.info(`Directory \`${linkToAlias(path, nuxt)}/\` ${event === 'addDir' ? 'created' : 'removed'}`)
          return nuxt.callHook('restart')
        }
      })
    }

    let ctx: Unimport

    const problems = createScanProblems(nuxt, 'nuxt:imports', 'Imports')
    // scans whose imports unimport is deduplicating, which it warns about as it goes, and how
    // each locates the files a warning names
    const dedupingScans = new Map<ProblemScan, (file: string, name: string) => string>()
    const warn = options.warn ?? console.warn
    let canRead: Promise<(file: string) => boolean> | undefined

    // initialise unimport only after all modules
    // have had a chance to register their hooks
    nuxt.hook('modules:done', async () => {
      await nuxt.callHook('imports:sources', presets)

      const { addons: inlineAddons, ...rest } = options
      const [addons, addonsOptions] = Array.isArray(inlineAddons) ? [inlineAddons] : [[], inlineAddons]

      // Create a context to share state between module internals
      ctx = createUnimport({
        injectAtEnd: true,
        parser: 'oxc',
        ...rest,
        warn (message) {
          if (!dedupingScans.size) {
            return warn(message)
          }
          const [name, ...sources] = [...message.matchAll(QUOTED_RE)].map(match => match[1]!)
          for (const [scan, locate] of dedupingScans) {
            const files = sources.filter(path => isAbsolute(path)).map(path => locate(path, name!))
            scan.report(`unimport\0${message}`, files, () => {
              warn(message)
              return { message: message.replace(QUOTED_RE, (quoted, value: string) => isAbsolute(value) ? `"${resolveToAlias(value, nuxt)}"` : quoted) }
            })
          }
        },
        addons: {
          addons,
          vueTemplate: options.autoImport,
          vueDirectives: options.autoImport === false ? undefined : true,
          ...addonsOptions,
        },
        presets,
      })

      await nuxt.callHook('imports:context', ctx)
    })

    // Support for importing from '#imports'
    addTemplate({
      filename: 'imports.mjs',
      dependsOn: [],
      getContents: async () => toExports(await ctx.getImports()) + '\nif (import.meta.dev) { console.warn("[nuxt] `#imports` should be transformed with real imports. There seems to be something wrong with the imports plugin.") }',
    })
    nuxt.options.alias['#imports'] = join(nuxt.options.buildDir, 'imports')

    // Transform to inject imports in production mode
    addBuildPlugin(TransformPlugin({
      ctx: {
        injectImports: (code, id, options) => ctx.injectImports(code, id, options),
        getImportMap: () => ctx.getImportMap(),
        getImports: () => ctx.getImports(),
      },
      options,
      sourcemap: !!nuxt.options.sourcemap.server || !!nuxt.options.sourcemap.client,
      refreshImports: file => refreshImports(file),
      getImportsVersion: () => importsVersion,
      getImportsHash: () => importsHash ??= hash(getImportsSignature(resolvedImports)),
      nuxt,
    }))

    // runs ahead of other build plugins, which may rewrite calls to former auto-imports
    const reportedRemovedImports = new Set<string>()
    addBuildPlugin(RemovedImportsPlugin({
      ctx: {
        injectImports: (code, id, options) => ctx.injectImports(code, id, options),
      },
      options,
      imports: removedImports,
      onRemovedImports (id, imports) {
        const file = relative(nuxt.options.rootDir, id.split('?')[0]!)
        const names = [...new Set(imports.map(i => i.name))].sort()
        const key = file + '\0' + names.join('\0')
        if (reportedRemovedImports.has(key)) { return }
        reportedRemovedImports.add(key)
        headDiagnostics.NUXT_B6006({
          file,
          count: names.length,
          names: names.map(n => `\`${n}\``).join(', '),
        })
      },
    }), { prepend: true })

    const priorities = getLayerDirectories(nuxt).map((dirs, i) => [dirs.app, -i] as const).sort(([a], [b]) => b.length - a.length)

    // matches `imports.mjs`, `imports.d.ts`, `types/imports.d.ts`, `types/shared-imports.d.ts` and
    // `types/app-server-imports.d.ts`; these templates render unimport state that this module
    // refreshes itself, so they must all be caught by `regenerateImports` rather than relying on a
    // full template regeneration
    const IMPORTS_TEMPLATE_RE = /(?:^|\/)(?:shared-|app-server-)?imports\.(?:d\.ts|mjs)$/
    function isImportsTemplate (template: ResolvedNuxtTemplate) {
      return IMPORTS_TEMPLATE_RE.test(template.filename)
    }

    const isIgnored = createIsIgnored(nuxt)
    const nuxtImportSources = new Set(allNuxtPresets.flatMap(i => i.from))
    const nuxtImports = new Set(presets.flatMap(p => nuxtImportSources.has(p.from) ? p.imports : []))
    let lastScanStartedAt = Number.NEGATIVE_INFINITY
    let lastScannedFiles = new Set<string>()
    let lastScannedImports: Import[] | undefined
    let importsSignature: string | undefined
    let dynamicImportsHash: string | undefined
    let regenerationId = 0
    let hasReportedProblems = false
    let importsVersion = 0
    let resolvedImports: Import[] = []
    let importsHash: string | undefined
    const regenerateImports = async ({ rescan = true } = {}) => {
      const nextImports: Import[] = []

      // Scan for `composables/` and `utils/` directories
      if (options.scan) {
        if (rescan || !lastScannedImports) {
          const scanStartedAt = Date.now()
          const scannedFiles = new Set<string>()
          lastScannedImports = await scanExistingDirExports(composablesDirs, nuxt.options.rootDir, {
            fileFilter: (file) => {
              if (isIgnored(file)) { return false }
              scannedFiles.add(file)
              return true
            },
          })
          lastScanStartedAt = scanStartedAt
          lastScannedFiles = new Set([...scannedFiles, ...lastScannedImports.map(i => i.from)])
          for (const i of lastScannedImports) {
            i.priority ||= priorities.find(([dir]) => isWithinDir(i.from, dir))?.[1]
          }
        }
        // `imports:extend` hooks may change the entries they are given
        nextImports.push(...lastScannedImports.map(i => ({ ...i })))
      }

      // Modules extending
      await nuxt.callHook('imports:extend', nextImports)

      const nextDynamicHash = hash(nextImports)
      const unchanged = dynamicImportsHash !== undefined && nextDynamicHash === dynamicImportsHash
      if (unchanged && !(nuxt.options.dev && rescan && hasReportedProblems)) {
        return
      }

      const scan = problems.scan()
      let reportedCount = 0
      const trackedScan: ProblemScan = {
        report (key, files, create) {
          reportedCount++
          scan.report(key, files, create)
        },
        done: () => scan.done(),
      }
      for (const i of nextImports) {
        if (!nuxtImportSources.has(i.from)) {
          const value = i.as || i.name
          if (nuxtImports.has(value) && (!i.priority || i.priority >= 0 /* default priority */)) {
            const relativePath = isAbsolute(i.from) ? linkToAlias(i.from, nuxt) : i.from
            trackedScan.report(`NUXT_B6002\0${value}\0${i.from}`, isAbsolute(i.from) ? [i.from] : [], () => headDiagnostics.NUXT_B6002({ name: value, file: relativePath }))
          }
        }
      }

      let generation = regenerationId
      if (!unchanged) {
        const signature = getImportsSignature(nextImports)
        if (importsSignature !== undefined && signature !== importsSignature) {
          importsVersion++
        }
        importsSignature = signature

        generation = ++regenerationId
        dynamicImportsHash = undefined
        await ctx.modifyDynamicImports(() => nextImports)
      }
      const registeredFiles = new Set(nextImports.map(i => i.from).filter(from => isAbsolute(from)))

      const readable = nuxt.options.dev
        ? await (canRead ||= createFsAccessCheck({
            allow: [nuxt.options.workspaceDir, nuxt.options.rootDir, ...getLayerDirectories(nuxt).map(layer => layer.root)],
            deny: [],
          }))
        : () => false
      // the files a warning names are only read when this scan registered them
      dedupingScans.set(trackedScan, (file, name) => registeredFiles.has(file) && readable(file) ? locateExport(file, name) : file)
      try {
        ctx.getInternalContext().invalidate()
        resolvedImports = await ctx.getImports()
        if (!unchanged) {
          importsHash = undefined
        }
      } finally {
        dedupingScans.delete(trackedScan)
      }
      trackedScan.done()
      hasReportedProblems = reportedCount > 0

      if (unchanged) {
        return
      }

      await updateTemplates({
        filter: isImportsTemplate,
      })
      dynamicImportsHash = generation === regenerationId ? nextDynamicHash : undefined
    }

    function readFileBytes (path: string): Buffer | undefined {
      try {
        return readFileSync(path)
      } catch {
        return undefined
      }
    }

    function isScanned (path: string) {
      let modified: number | undefined
      try {
        modified = statSync(path, { throwIfNoEntry: false })?.mtimeMs
      } catch {
        return false
      }
      return modified === undefined ? !lastScannedFiles.has(path) : lastScannedFiles.has(path) && modified < lastScanStartedAt
    }

    /** Rescan the files we scan for imports, deduping the simultaneous `builder:watch` and `hotUpdate` pair for one edit. */
    let pendingRegeneration: Promise<void> | undefined
    let inFlightTrigger: { path: string, source: 'watch' | 'hmr', content: Buffer } | undefined
    let staleScan = false
    const isComposablesPath = (path: string) => composablesDirs.some(dir => isWithinDir(path, dir))
    function refreshImports (path: string, source: 'watch' | 'hmr' = 'hmr', event?: string) {
      if (!options.scan || !isComposablesPath(path)) {
        return
      }
      const forceRescan = event === 'add' || event === 'unlink'
      const content = forceRescan ? undefined : readFileBytes(path)
      if (pendingRegeneration) {
        if (
          !forceRescan
          && inFlightTrigger
          && inFlightTrigger.path === path
          && inFlightTrigger.source !== source
          && content
          && content.equals(inFlightTrigger.content)
        ) {
          inFlightTrigger = undefined
          return pendingRegeneration
        }
        inFlightTrigger = undefined
        // a change may land after the in-flight scan has already read the directory,
        // so schedule an extra pass rather than resolving with stale imports
        staleScan = true
        return pendingRegeneration
      }
      if (!forceRescan && isScanned(path)) {
        return Promise.resolve()
      }
      inFlightTrigger = !forceRescan && content ? { path, source, content } : undefined
      pendingRegeneration = (async () => {
        do {
          staleScan = false
          await regenerateImports()
          inFlightTrigger = undefined
        } while (staleScan)
      })().finally(() => {
        pendingRegeneration = undefined
        inFlightTrigger = undefined
      })
      return pendingRegeneration
    }

    nuxt.hook('modules:done', () => regenerateImports())

    // Generate types
    addDeclarationTemplates({
      generateTypeDeclarations: options => ctx.generateTypeDeclarations(options),
      getImports: () => ctx.getImports(),
    }, options)

    // Watch composables/ directory
    nuxt.hook('builder:watch', async (event, relativePath) => {
      await refreshImports(resolve(nuxt.options.srcDir, relativePath), 'watch', event)
    })

    // Watch for template generation
    nuxt.hook('app:templatesGenerated', async (_app, templates) => {
      // Only regenerate when non-imports templates are updated
      if (templates.some(t => !isImportsTemplate(t))) {
        await regenerateImports({ rescan: templates.some(t => t.write && isComposablesPath(t.dst)) })
      }
    })
  },
})

/** A name or path unimport quotes in a warning, such as the sources of a duplicated import. */
const QUOTED_RE = /"([^"]+)"/g

/** Where `file` exports `name`, or its default export, as `file:line:column`. */
function locateExport (file: string, name: string): string {
  let code: string
  try {
    code = readFileSync(file, 'utf-8')
  } catch {
    return file
  }
  let named: number | undefined
  let fallback: number | undefined
  const nameOf = (node: ESTree.Node | null | undefined) => node && (node.type === 'Identifier' ? node.name : node.type === 'Literal' ? String(node.value) : undefined)
  try {
    parseAndWalk(code, file, (node) => {
      if (node.type === 'ExportDefaultDeclaration') {
        fallback ??= node.start
      }
      if (named !== undefined || node.type !== 'ExportNamedDeclaration') {
        return
      }
      const declaration = node.declaration
      const ids = declaration?.type === 'VariableDeclaration'
        ? declaration.declarations.map(declarator => declarator.id)
        : [declaration && 'id' in declaration ? declaration.id : undefined, ...node.specifiers.map(specifier => specifier.exported)]
      named = ids.find(id => nameOf(id) === name)?.start
    })
  } catch {
    return file
  }
  const offset = named ?? fallback
  if (offset === undefined) {
    return file
  }
  const { line, column } = offsetToPosition(code, offset)
  return `${file}:${line}:${column}`
}

function addDeclarationTemplates (ctx: Pick<Unimport, 'getImports' | 'generateTypeDeclarations'>, options: Partial<ImportsOptions>) {
  const nuxt = useNuxt()

  const resolvedImportPathMap = new Map<string, string>()
  const r = (i: Import) => resolvedImportPathMap.get(i.typeFrom || i.from)

  const warnedUnresolvedSources = new Set<string>()

  async function cacheImportPaths (imports: Import[]) {
    const importSource = Array.from(new Set(imports.map(i => i.typeFrom || i.from)))
      .filter(from => !resolvedImportPathMap.has(from) && !nuxt._dependencies?.has(from))

    const aliasedPaths = new Map(importSource.map(from => [from, resolveAlias(from)] as const))
    const bareSpecifiers = importSource.filter(from => !isAbsolute(aliasedPaths.get(from)!))
    const resolved = new Map(await resolveTypePaths(bareSpecifiers, nuxt.options.modulesDir))

    for (const from of importSource) {
      if (warnedUnresolvedSources.has(from)) { continue }
      const aliased = aliasedPaths.get(from)!
      if (isAbsolute(aliased)) {
        const isInBuildDir = !relative(nuxt.options.buildDir, aliased).startsWith('..')
        if (isInBuildDir || existsSync(aliased) || resolveModulePath(aliased, { try: true, extensions: nuxt.options.extensions, suffixes: ['', '/index'] })) { continue }
      } else if (resolved.has(from)) { continue }
      warnedUnresolvedSources.add(from)
      const name = imports.find(i => (i.typeFrom || i.from) === from)
      headDiagnostics.NUXT_B6005({ name: name ? (name.as || name.name) : from, from })
    }

    for (const from of importSource) {
      let path = aliasedPaths.get(from)!
      if (!isAbsolute(path)) {
        const typePath = resolved.get(from)
        // skip relative import paths for node_modules that are explicitly installed,
        // letting TypeScript resolve them from `node_modules` by name
        if (typePath && nuxt._dependencies?.has(packageName(from))) {
          path = from
        } else {
          path = typePath ?? path
        }
      }

      if (isAbsolute(path)) {
        path = resolveTypeImportSpecifier(path, join(nuxt.options.buildDir, 'types'), { extensions: nuxt.options.extensions })
      }

      resolvedImportPathMap.set(from, path)
    }
  }

  addTypeTemplate({
    filename: 'imports.d.ts',
    dependsOn: [],
    getContents: async ({ nuxt }) => toExports(await ctx.getImports(), nuxt.options.buildDir, true, { declaration: true }),
  })

  const GENERATED_BY_COMMENT = '// Generated by auto imports\n'
  const AUTO_IMPORTS_DISABLED_COMMENT = '// Implicit auto importing is disabled, you can explicitly import from `#imports` instead.\n'

  addTypeTemplate({
    filename: 'types/imports.d.ts',
    dependsOn: [],
    getContents: async () => {
      const imports = await ctx.getImports()
      await cacheImportPaths(imports)
      return GENERATED_BY_COMMENT + (
        options.autoImport
          ? ignoreAmbientTypeReExportImports(await ctx.generateTypeDeclarations({ resolvePath: r }))
          : AUTO_IMPORTS_DISABLED_COMMENT
      )
    },
  })

  addTemplate({
    filename: 'types/shared-imports.d.ts',
    dependsOn: [],
    getContents: async () => {
      if (!options.autoImport) {
        return GENERATED_BY_COMMENT + AUTO_IMPORTS_DISABLED_COMMENT
      }
      const nuxtImports = await ctx.getImports()

      const serverImports = await useServerBuild(nuxt).imports?.() ?? []
      const serverImportsByName = new Map<string, Import>(serverImports.map(i => [i.as || i.name, i]))

      const sharedImports: Import[] = []

      for (const i of nuxtImports) {
        const importName = i.as || i.name
        const serverImport = serverImportsByName.get(importName)
        if (!serverImport || i.dtsDisabled || serverImport.dtsDisabled) { continue }

        // Only include if both contexts import from the same source
        // to avoid polluting shared space with server- or nuxt-only types (as a side-effect)
        if (i.from !== serverImport.from) { continue }

        sharedImports.push(i)
      }

      await cacheImportPaths(sharedImports)

      // Utilities that exist in both the Nuxt and server contexts but with different implementations.
      // These are safe to use in the shared context.
      const handCraftedDeclarations = `
  const useRuntimeConfig: () => import('nuxt/schema').RuntimeConfig
  const useAppConfig: () => import('nuxt/schema').SharedAppConfig
  const defineAppConfig: <C extends import('nuxt/schema').AppConfigInput>(config: C) => C
  const createError: typeof import('h3')['createError']
  const setResponseStatus: typeof import('h3')['setResponseStatus']`

      const valueImports = sharedImports.filter(i => !i.type)
      const typeImports = sharedImports.filter(i => i.type)

      let dts = toTypeDeclarationFile(valueImports, { resolvePath: r }).replace(
        /^declare global \{$/m,
        `declare global {${handCraftedDeclarations}`,
      )

      if (typeImports.length) {
        dts += '\n' + ignoreAmbientTypeReExportImports(toTypeReExports(typeImports, { resolvePath: r }))
      }

      return GENERATED_BY_COMMENT + dts
    },
  })

  const appServerImports = addTemplate({
    filename: 'types/app-server-imports.d.ts',
    // next to the server declarations, which name local sources relative to `typesDir`
    dst: join(nuxt.options.typesDir || nuxt.options.buildDir, 'types/app-server-imports.d.ts'),
    dependsOn: [],
    getContents: async () => {
      // `types/app.config.d.ts` declares `defineAppConfig` whether or not auto-imports are enabled
      const appGlobals = new Set(['defineAppConfig'])
      if (options.autoImport) {
        for (const i of await ctx.getImports()) {
          if (!i.type && !i.dtsDisabled) {
            appGlobals.add(i.as || i.name)
          }
        }
      }
      const declarations = await useServerBuild(nuxt).declarations?.(appGlobals)
      return GENERATED_BY_COMMENT + (declarations ? declarations.trim() + '\n' : '') + 'export {}\n'
    },
  })

  // the generated route types name server handlers with `typeof import(...)`, which loads them
  // into the app program regardless of its `include`
  nuxt.hook('prepare:types', ({ references }) => {
    references.push({ path: appServerImports.dst })
  })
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
