import { existsSync, promises as fsp, lstatSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import type { ModuleMeta, ModuleOptions, Nuxt, NuxtCompatibilityIssues, NuxtConfig, NuxtModule, NuxtOptions } from '@nuxt/schema'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'pathe'
import { defu } from 'defu'
import { resolveModulePath, resolveModuleURL } from 'exsolve'
import { readPackageJSON, tryGetPackageScope } from '../internal/package-json.ts'
import { read as readRc, update as updateRc } from 'rc9'
import { isGreaterThan, satisfies } from 'verkit'
import { directoryToURL } from '../internal/esm.ts'
import { interopDefault } from '../internal/interop.ts'
import { lookupNodeModuleSubpath, parseNodeModulePath } from '../internal/node-module.ts'
import { isWithinDir } from '../internal/paths.ts'
import { getInstallingModule, moduleContext, runWithNuxtContext, useNuxt } from '../context.ts'
import { logger } from '../logger.ts'
import { resolveAlias } from '../resolve.ts'
import { getLayerDirectories } from '../layers.ts'
import { getAddDependencyCommand } from '../dependency.ts'
import { describeMissingPackage, describeNativeImportFailure, getMissingCjsGlobal, getMissingPackage, isLoaderError, loadJiti, shouldReportJitiFallbackOnce } from '../internal/jiti.ts'
import type { Jiti } from '../internal/jiti.ts'
import { kitDiagnostics } from '../diagnostics/kit-api.ts'
import { DEFAULT_JS_FILE_EXTENSIONS } from '../constants.ts'

const NODE_MODULES_RE = /[/\\]node_modules[/\\]/

type ModuleToInstall = string | NuxtModule<ModuleOptions, Partial<ModuleOptions>, false>
interface ResolvedModule {
  moduleToInstall: ModuleToInstall
  nuxtModule: NuxtModule<ModuleOptions, Partial<ModuleOptions>, false>
  buildTimeModuleMeta: ModuleMeta
  resolvedModulePath: string | undefined
  inlineOptions: Record<string, any>
  meta: ModuleMeta | undefined
}

type ModuleOptionsFn = () => { defaults?: Record<string, unknown>, overrides?: Record<string, unknown> }

function mergeModuleOptions (optionsFns: ModuleOptionsFn[], configured: unknown, inlineOptions?: Record<string, unknown>): Record<string, any> {
  const options = optionsFns.map(fn => fn())
  return defu({}, inlineOptions, ...options.map(o => o.overrides), configured as Record<string, unknown> | undefined, ...options.map(o => o.defaults))
}

// config keys that accept `false` as a valid config value or are known to handle disabling internally
const ignoredConfigKeys = new Set(['components', 'imports', 'pages', 'devtools', 'telemetry'])

/**
 * Installs a set of modules on a Nuxt instance.
 * @internal
 */
export async function installModules (modulesToInstall: Map<ModuleToInstall, Record<string, any>>, resolvedModulePaths: Set<string>, nuxt: Nuxt = useNuxt()): Promise<void> {
  const localLayerModuleDirs: string[] = []
  for (const l of nuxt.options._layers) {
    const srcDir = l.config.srcDir || l.cwd
    if (!NODE_MODULES_RE.test(srcDir)) {
      localLayerModuleDirs.push(resolve(srcDir, l.config?.dir?.modules || 'modules').replace(/\/?$/, '/'))
    }
  }

  nuxt._moduleOptionsFunctions ||= new Map<ModuleToInstall, ModuleOptionsFn[]>()
  const resolvedModules: Array<ResolvedModule> = []
  // allow moduleDependencies to reference modules by their meta.name
  const modulesByMetaName = new Map<string, ModuleToInstall>()

  // preload known modules in parallel
  const moduleLoadCache = new Map<ModuleToInstall, Promise<{ nuxtModule: NuxtModule<any>, buildTimeModuleMeta: ModuleMeta, resolvedModulePath?: string }>>()
  for (const [key] of modulesToInstall) {
    moduleLoadCache.set(key, loadNuxtModuleInstance(key, nuxt))
  }

  const inlineConfigKeys = new Set(
    await Promise.all([...modulesToInstall].map(async ([mod]) => {
      if (typeof mod === 'string') { return }
      const meta = await Promise.resolve(mod.getMeta?.())
      if (meta?.name) {
        modulesByMetaName.set(meta.name, mod)
      }
      if (meta?.configKey) {
        if (meta.configKey !== meta.name) {
          modulesByMetaName.set(meta.configKey, mod)
        }
        return meta.configKey
      }
    })),
  )
  let error: Error | undefined
  const dependencyMap = new Map<ModuleToInstall, { name: string, label: string }>()
  const dependencyPaths = new Map<ModuleToInstall, string>()
  for (const [key, options] of modulesToInstall) {
    const loadPromise = moduleLoadCache.get(key) || loadNuxtModuleInstance(dependencyPaths.get(key) || key, nuxt)
    const res = await loadPromise.catch((err) => {
      if (dependencyMap.has(key) && typeof key === 'string') {
        (err as Error).cause = `Could not resolve \`${key}\` (specified as a dependency of ${dependencyMap.get(key)!.label}).`
      }
      throw err
    })

    const dependencyMeta = await res.nuxtModule.getModuleDependencies?.(nuxt) || {}
    const meta = await res.nuxtModule.getMeta?.()
    for (const [name, value] of Object.entries(dependencyMeta)) {
      if (!value.overrides && !value.defaults && !value.version && value.optional) {
        continue
      }

      // Try to resolve by path/package name first.
      // If the name matches a meta.name/configKey of an already-loaded module,
      // resolve using the original module key instead (supports local modules and
      // modules where meta.name differs from the npm package name).
      const resolvedModule = modulesByMetaName.has(name)
        ? resolveModuleWithOptions(modulesByMetaName.get(name)!, nuxt)
        : resolveModuleDefinition(name, nuxt, res.resolvedModulePath)
      const moduleToAttribute = typeof key === 'string' ? `\`${key}\`` : 'a module in `nuxt.options`'

      if (!resolvedModule?.module) {
        const message = `Could not resolve \`${name}\` (specified as a dependency of ${moduleToAttribute}).`
        error = new TypeError(message)
        continue
      }

      if (value.version) {
        const cachedDependency = await moduleLoadCache.get(resolvedModule.module)
        const dependencyPath = cachedDependency?.resolvedModulePath || dependencyPaths.get(resolvedModule.module)
        const resolvePaths = [dependencyPath || res.resolvedModulePath!, ...nuxt.options.modulesDir].filter(Boolean)
        const pkg = await readPackageJSON(name, { from: resolvePaths }).catch(() => null)
        if (pkg?.version && !satisfies(pkg.version, value.version, { includePrerelease: true })) {
          const message = `Module \`${name}\` version (\`${pkg.version}\`) does not satisfy \`${value.version}\` (requested by ${moduleToAttribute}).`
          error = new TypeError(message)
        }
      }

      if (value.overrides || value.defaults) {
        const currentFns = nuxt._moduleOptionsFunctions.get(resolvedModule.module) || []
        nuxt._moduleOptionsFunctions.set(resolvedModule.module, [
          ...currentFns,
          () => ({ defaults: value.defaults, overrides: value.overrides }),
        ])
      }

      if (value.optional === true) {
        continue
      }

      // ensure types are recognised for modules that are dependencies of other modules
      nuxt.options.typescript.hoist.push(name)

      if (resolvedModule && !modulesToInstall.has(resolvedModule.module) && (!resolvedModule.resolvedPath || !resolvedModulePaths.has(resolvedModule.resolvedPath))) {
        // check for config key already registered
        if (typeof resolvedModule.module === 'string' && inlineConfigKeys.has(resolvedModule.module)) {
          continue
        }
        modulesToInstall.set(resolvedModule.module, resolvedModule.options)
        dependencyMap.set(resolvedModule.module, {
          name: getModuleName(res.nuxtModule, meta?.name ? meta : res.buildTimeModuleMeta, typeof key === 'string' ? key : undefined, nuxt.options.rootDir),
          label: moduleToAttribute,
        })
        const path = resolvedModule.resolvedPath || resolvedModule.module
        if (typeof path === 'string') {
          resolvedModulePaths.add(path)
          dependencyPaths.set(resolvedModule.module, path)
        }
      }
    }

    resolvedModules.push({
      moduleToInstall: key,
      meta,
      nuxtModule: res.nuxtModule,
      buildTimeModuleMeta: res.buildTimeModuleMeta,
      resolvedModulePath: res.resolvedModulePath,
      inlineOptions: options,
    })
  }

  if (error) {
    throw error
  }

  for (const { nuxtModule, meta = {}, moduleToInstall, buildTimeModuleMeta, resolvedModulePath, inlineOptions } of resolvedModules) {
    const configKey = meta.configKey as keyof NuxtOptions | undefined

    const optionsFns = new Set([
      ...nuxt._moduleOptionsFunctions.get(moduleToInstall) || [],
      ...meta?.name ? nuxt._moduleOptionsFunctions.get(meta.name) || [] : [],
      // TODO: consider dropping options functions keyed by config key
      ...configKey ? nuxt._moduleOptionsFunctions.get(configKey) || [] : [],
    ])
    if (optionsFns.size > 0 && configKey) {
      ;(nuxt.options[configKey] as any) = mergeModuleOptions([...optionsFns], nuxt.options[configKey])
    }

    // Check if module should be disabled
    const isDisabled = configKey && !ignoredConfigKeys.has(configKey) && nuxt.options[configKey] === false
    const path = typeof moduleToInstall === 'string' ? moduleToInstall : undefined
    await callModule(nuxt, nuxtModule, inlineOptions, {
      meta: defu({ disabled: isDisabled }, meta, buildTimeModuleMeta),
      installedBy: dependencyMap.get(moduleToInstall)?.name,
      nameOrPath: path,
      modulePath: resolvedModulePath || path,
      localLayerModuleDirs,
    })
  }

  // clean up merging options
  delete nuxt._moduleOptionsFunctions
}

/**
 * Installs a module on a Nuxt instance.
 * @deprecated Use module dependencies.
 */
export async function installModule<
  T extends string | NuxtModule,
  Config extends Extract<NonNullable<NuxtConfig['modules']>[number], [T, any]>,
> (moduleToInstall: T, inlineOptions?: [Config] extends [never] ? any : Config[1], nuxt: Nuxt = useNuxt()): Promise<void> {
  const instance = await loadNuxtModuleInstance(moduleToInstall, nuxt)
  await runWithNuxtContext(nuxt, () => installModuleInContext(moduleToInstall, instance, inlineOptions, nuxt))
}

async function installModuleInContext (moduleToInstall: string | NuxtModule, { nuxtModule, buildTimeModuleMeta, resolvedModulePath }: Awaited<ReturnType<typeof loadNuxtModuleInstance>>, inlineOptions: any, nuxt: Nuxt): Promise<void> {
  const localLayerModuleDirs: string[] = []
  for (const dirs of getLayerDirectories(nuxt)) {
    if (!NODE_MODULES_RE.test(dirs.app)) {
      localLayerModuleDirs.push(dirs.modules)
    }
  }

  const meta = await nuxtModule.getMeta?.()

  // Apply options from moduleDependencies if available
  let mergedOptions = inlineOptions
  const configKey = meta?.configKey as keyof NuxtOptions | undefined
  if (configKey && nuxt._moduleOptionsFunctions) {
    const optionsFns = [
      ...nuxt._moduleOptionsFunctions.get(moduleToInstall) || [],
      ...nuxt._moduleOptionsFunctions.get(configKey) || [],
    ]
    if (optionsFns.length > 0) {
      mergedOptions = mergeModuleOptions(optionsFns, nuxt.options[configKey], inlineOptions) as typeof inlineOptions
      ;(nuxt.options[configKey] as any) = mergedOptions
    }
  }

  // Check if module should be disabled
  const isDisabled = configKey && !ignoredConfigKeys.has(configKey) && nuxt.options[configKey] === false

  const path = typeof moduleToInstall === 'string' ? moduleToInstall : undefined
  await callModule(nuxt, nuxtModule, mergedOptions, {
    meta: defu({ disabled: isDisabled }, meta, buildTimeModuleMeta),
    installedBy: getInstallingModule(nuxt),
    nameOrPath: path,
    modulePath: resolvedModulePath || path,
    localLayerModuleDirs,
  })
}

export function resolveModuleWithOptions (
  definition: NuxtModule<any> | string | false | undefined | null | [(NuxtModule | string)?, Record<string, any>?],
  nuxt: Nuxt,
): { resolvedPath?: string, module: string | NuxtModule<any>, options: Record<string, any> } | undefined {
  return resolveModuleDefinition(definition, nuxt)
}

function resolveModuleDefinition (
  definition: Parameters<typeof resolveModuleWithOptions>[0],
  nuxt: Nuxt,
  parentPath?: string,
): ReturnType<typeof resolveModuleWithOptions> {
  const [module, options = {}] = Array.isArray(definition) ? definition : [definition, {}]

  if (!module) {
    return
  }

  if (typeof module !== 'string') {
    return {
      module,
      options,
    }
  }

  const modAlias = resolveAlias(module, nuxt.options.alias)
  const resolveOptions = moduleResolveOptions(nuxt)
  const modPath = resolveModulePath(modAlias, {
    ...resolveOptions,
    try: true,
    from: parentPath ? [pathToFileURL(parentPath), ...resolveOptions.from] : resolveOptions.from,
  })

  return {
    module,
    resolvedPath: modPath || modAlias,
    options,
  }
}

function normalizeModuleId (id: string, nuxt: Nuxt): string {
  id = resolveAlias(id, nuxt.options.alias)
  return id.startsWith('./') || id.startsWith('../') ? resolve(nuxt.options.rootDir, id) : id
}

/**
 * Resolve a module id or path to the file `loadNuxtModuleInstance` would import, falling back to the
 * normalised id when it cannot be found.
 */
export function resolveModuleEntryPath (id: string, nuxt: Nuxt): string {
  const normalised = normalizeModuleId(id, nuxt)
  return resolveModulePath(normalised, { ...moduleResolveOptions(nuxt), try: true }) || normalised
}

function resolveModuleSpecifier (id: string, modulePath: string, nuxt: Nuxt): string {
  if (id.startsWith('.') || isAbsolute(id)) {
    return id
  }
  const { from, suffixes, extensions } = moduleResolveOptions(nuxt)
  const path = normalize(modulePath)
  // the package root comes first, as it may export the same file as a subpath
  const specifiers = [id]
  for (const suffix of suffixes) {
    // an index file is imported by the id itself
    if (suffix && suffix !== 'index') {
      specifiers.push(...['', ...extensions].map(extension => `${id}/${suffix}${extension}`))
    }
  }
  return specifiers.find(specifier => resolveModulePath(specifier, { from, try: true }) === path) || id
}

function moduleResolveOptions (nuxt: Nuxt) {
  return {
    from: nuxt.options.modulesDir.map(m => directoryToURL(m.replace(/\/node_modules\/?$/, '/'))),
    suffixes: ['nuxt', 'nuxt/index', 'module', 'module/index', '', 'index'],
    extensions: DEFAULT_JS_FILE_EXTENSIONS,
  }
}

const jitiCache = new WeakMap<Nuxt, Promise<Jiti | undefined>>()

/**
 * Resolve a jiti instance scoped to the project, or `undefined` if jiti is unavailable and the
 * user declined to install it.
 *
 * Needed only for module sources the runtime cannot import itself (TypeScript that cannot be
 * type-stripped, CJS interop, alias-prefixed imports). Cached per Nuxt instance so at most one
 * install prompt is shown per build.
 *
 * @param nuxt the Nuxt instance the jiti instance is scoped to
 * @param install whether looking for jiti may extend to offering to install it, which is only
 * appropriate where jiti is expected to be the answer
 */
async function getSharedJiti (nuxt: Nuxt, install: boolean): Promise<Jiti | undefined> {
  let promise = jitiCache.get(nuxt)
  if (!promise) {
    promise = loadJiti({ rootDir: nuxt.options.rootDir, searchPaths: nuxt.options.modulesDir, install })
      .then(mod => mod?.createJiti(nuxt.options.rootDir, { alias: nuxt.options.alias }))
    jitiCache.set(nuxt, promise)
  }
  const jiti = await promise
  // a lookup that was not allowed to install says nothing about one that is
  if (!jiti && !install) {
    jitiCache.delete(nuxt)
  }
  return jiti
}

export async function loadNuxtModuleInstance (nuxtModule: string | NuxtModule, nuxt: Nuxt = useNuxt()): Promise<{ nuxtModule: NuxtModule<any>, buildTimeModuleMeta: ModuleMeta, resolvedModulePath?: string }> {
  let buildTimeModuleMeta: ModuleMeta = {}

  if (typeof nuxtModule === 'function') {
    return {
      nuxtModule,
      buildTimeModuleMeta,
    }
  }

  if (typeof nuxtModule !== 'string') {
    throw kitDiagnostics.NUXT_B8015({ received: `${typeof nuxtModule} (${JSON.stringify(nuxtModule)})` }, { method: 'error' })
  }

  nuxtModule = normalizeModuleId(nuxtModule, nuxt)

  // resolution failures mean the module isn't installed
  let src: string
  try {
    src = resolveModuleURL(nuxtModule, moduleResolveOptions(nuxt))
  } catch (error: unknown) {
    throw kitDiagnostics.NUXT_B8017({
      module: nuxtModule,
      installCommand: isAbsolute(nuxtModule) ? undefined : await getAddDependencyCommand(nuxtModule, nuxt.options.rootDir),
      cause: error,
    }, { method: 'error' })
  }

  // module is resolved on disk, so import failures are real load errors, not a missing install
  const resolvedModulePath = fileURLToPath(src)
  let resolvedNuxtModule: NuxtModule<any>
  try {
    resolvedNuxtModule = await import(src).then(r => interopDefault(r))
  } catch (nativeError: unknown) {
    const missingGlobal = getMissingCjsGlobal(nativeError)
    const missingPackage = getMissingPackage(nativeError, nuxt.options.alias)
    // Whether jiti is the answer, or the module simply has a bug a second loader will repeat.
    // jiti may find a package the module does not depend on, which only hides the problem.
    const jitiCanHelp = !missingPackage && (isLoaderError(nativeError) || !!missingGlobal)
    const missingPackageError = async (missing: NonNullable<typeof missingPackage>) => kitDiagnostics.NUXT_B8020({
      module: nuxtModule,
      error: nativeError instanceof Error ? nativeError.message : String(nativeError),
      hint: await describeMissingPackage(missing, nuxt.options.rootDir),
      cause: nativeError,
    }, { method: 'error' })
    // A module is a function Nuxt calls later, so evaluating one twice repeats no work of its own
    const jiti = await getSharedJiti(nuxt, jitiCanHelp)
    if (!jiti) {
      if (missingPackage) {
        throw await missingPackageError(missingPackage)
      }
      if (!jitiCanHelp) {
        throw kitDiagnostics.NUXT_B8018({ module: nuxtModule, error: String(nativeError), cause: nativeError }, { method: 'error' })
      }
      throw kitDiagnostics.NUXT_B8020({
        module: nuxtModule,
        error: nativeError instanceof Error ? nativeError.message : String(nativeError),
        hint: describeNativeImportFailure(nativeError),
        installCommand: await getAddDependencyCommand('jiti', nuxt.options.rootDir, { dev: true }),
        cause: nativeError,
      }, { method: 'error' })
    }
    try {
      resolvedNuxtModule = await jiti.import<NuxtModule<any>>(src, { default: true })
    } catch (error: unknown) {
      if (missingPackage) {
        throw await missingPackageError(missingPackage)
      }
      // jiti's error is only the better one where jiti was expected to get further; a repeat of the
      // same failure keeps the native error and its untransformed stack
      const repeated = missingGlobal && getMissingCjsGlobal(error) === missingGlobal
      const reported = jitiCanHelp && !repeated ? error : nativeError
      throw kitDiagnostics.NUXT_B8018({ module: nuxtModule, error: String(reported), cause: reported }, { method: 'error' })
    }
    if (shouldReportJitiFallbackOnce(resolvedModulePath, nuxt.options.rootDir, nuxt.options.future?.compatibilityVersion ?? 4, !!missingPackage)) {
      kitDiagnostics.NUXT_B8023({
        module: nuxtModule,
        error: nativeError instanceof Error ? nativeError.message : String(nativeError),
        hint: missingPackage ? await describeMissingPackage(missingPackage, nuxt.options.rootDir) : describeNativeImportFailure(nativeError),
        installCommand: missingPackage ? undefined : await getAddDependencyCommand('jiti', nuxt.options.rootDir, { dev: true }),
        // the hint for a missing package already names whoever has to fix it
        local: !!missingPackage || !normalize(resolvedModulePath).includes('/node_modules/'),
      })
    }
  }

  if (typeof resolvedNuxtModule !== 'function') {
    throw kitDiagnostics.NUXT_B8016({ module: nuxtModule }, { method: 'error' })
  }

  // nuxt-module-builder generates a module.json with metadata including the version
  const moduleMetadataPath = new URL('module.json', src)
  if (existsSync(moduleMetadataPath)) {
    buildTimeModuleMeta = JSON.parse(await fsp.readFile(moduleMetadataPath, 'utf-8'))
  }

  return { nuxtModule: resolvedNuxtModule, buildTimeModuleMeta, resolvedModulePath }
}

// --- Internal ---

export function getDirectory (p: string): string {
  try {
    // we need to target directories instead of module file paths themselves
    // /home/user/project/node_modules/module/index.js -> /home/user/project/node_modules/module
    return isAbsolute(p) && lstatSync(p).isFile() ? dirname(p) : p
  } catch {
    // maybe the path is absolute but does not exist, allow this to bubble up
  }
  return p
}

export const normalizeModuleTranspilePath = (p: string) => {
  return getDirectory(p).split('node_modules/').pop() as string
}

async function callLifecycleHooks (nuxtModule: NuxtModule<any, Partial<any>, false>, meta: ModuleMeta = {}, inlineOptions?: Record<string, unknown>, nuxt = useNuxt()) {
  if (!meta.name || !meta.version) {
    return
  }
  if (!nuxtModule.onInstall && !nuxtModule.onUpgrade) {
    return
  }

  const rc = readRc({ dir: nuxt.options.rootDir, name: '.nuxtrc' })
  const previousVersion = rc?.setups?.[meta.name]

  try {
    if (!previousVersion) {
      await nuxtModule.onInstall?.(nuxt)
    } else if (isGreaterThan(meta.version, previousVersion)) {
      await nuxtModule.onUpgrade?.(nuxt, inlineOptions, previousVersion)
    }
    if (previousVersion !== meta.version) {
      updateRc(
        { setups: { [meta.name]: meta?.version } },
        { dir: nuxt.options.rootDir, name: '.nuxtrc' },
      )
    }
  } catch (e) {
    kitDiagnostics.NUXT_B8019({ phase: !previousVersion ? 'install' : 'upgrade', name: meta.name, error: String(e) })
  }
}

function getModuleName (nuxtModule: NuxtModule<any, Partial<any>, false>, meta: ModuleMeta, nameOrPath: string | undefined, rootDir: string): string {
  if (meta.name) {
    return meta.name
  }
  if (nameOrPath) {
    const parsed = parseNodeModulePath(nameOrPath)
    if (parsed.name) {
      return parsed.name
    }
    return isAbsolute(nameOrPath) ? relative(rootDir, nameOrPath) : nameOrPath
  }
  return nuxtModule.name || 'anonymous module'
}

/**
 * Call a module, marking it as disabled if its `compatibility` constraints stopped its setup from running.
 *
 * A module runs the check with its own copy of `@nuxt/kit`, so the result is read from the
 * `kit:compatibility` hook. The return value is not enough: a plain function module returns
 * `undefined` after it has run, and so does `defineNuxtModule` before kit 3.3. Only `defineNuxtModule`
 * skips setup, and it always attaches `getOptions`.
 */
async function runModule (nuxt: Nuxt, nuxtModule: NuxtModule<any, Partial<any>, false>, meta: ModuleMeta, run: () => ReturnType<typeof nuxtModule>) {
  const compatibility = (await nuxtModule.getMeta?.())?.compatibility
  let issues: NuxtCompatibilityIssues | undefined
  const unregister = nuxt.hook('kit:compatibility', (constraints, foundIssues) => {
    if (constraints === compatibility) {
      issues = foundIssues
    }
  })
  try {
    const res = await run()
    if (nuxtModule.getOptions && res === undefined && issues?.length) {
      meta.disabled = true
      return false
    }
    return res
  } finally {
    unregister()
  }
}

interface CallModuleOptions {
  meta: ModuleMeta
  installedBy?: string
  modulePath?: string
  nameOrPath?: string
  localLayerModuleDirs: string[]
}

function callModule (nuxt: Nuxt, nuxtModule: NuxtModule<any, Partial<any>, false>, moduleOptions: Record<string, unknown> = {}, options: CallModuleOptions) {
  const name = getModuleName(nuxtModule, options.meta, options.nameOrPath, nuxt.options.rootDir)
  return moduleContext.callAsync({ nuxt, name }, () => callModuleInContext(nuxt, nuxtModule, moduleOptions, options, name))
}

async function callModuleInContext (nuxt: Nuxt, nuxtModule: NuxtModule<any, Partial<any>, false>, moduleOptions: Record<string, unknown>, options: CallModuleOptions, name: string) {
  const modulePath = options.modulePath
  const nameOrPath = options.nameOrPath
  const localLayerModuleDirs = options.localLayerModuleDirs

  const fn = () => nuxt.options.experimental?.debugModuleMutation && nuxt._asyncLocalStorageModule
    ? nuxt._asyncLocalStorageModule.run(nuxtModule, () => nuxtModule(moduleOptions, nuxt))
    : nuxtModule(moduleOptions, nuxt)

  const moduleInfo = {
    name,
    meta: options.meta,
    path: modulePath,
  }

  const moduleMeta = await nuxtModule.getMeta?.()
  const compatibility = moduleMeta?.compatibility
  const runLifecycleHooks = () => callLifecycleHooks(nuxtModule, moduleMeta, moduleOptions, nuxt)
  if (!options.meta.disabled && !compatibility) {
    await runLifecycleHooks()
  }

  // fired within `callModule` so modules installed as dependencies or via `installModule` are covered too
  // Global listeners run outside the module's setup context.
  await moduleContext.callAsync(null, () => nuxt.callHook('module:before', moduleInfo))

  const start = performance.now()
  let lifecycleDuration = 0
  let res: Awaited<ReturnType<typeof fn>> = false
  let compatibilityChecked = !compatibility
  if (!options.meta.disabled) {
    // a module checks its constraints with its own copy of `@nuxt/kit`, so its lifecycle hooks run
    // from `kit:compatibility` to follow the result of that check and still run before its setup
    const unregister = nuxt.hook('kit:compatibility', async (constraints, issues) => {
      if (compatibilityChecked || constraints !== compatibility) {
        return
      }
      compatibilityChecked = true
      if (!issues.length) {
        const lifecycleStart = performance.now()
        await runLifecycleHooks()
        lifecycleDuration = performance.now() - lifecycleStart
      }
    })
    try {
      res = await runModule(nuxt, nuxtModule, options.meta, fn)
    } finally {
      unregister()
    }
  }
  const duration = Math.round((performance.now() - start - lifecycleDuration) * 100) / 100
  // a module not created with `defineNuxtModule` may declare constraints without checking them
  if (!compatibilityChecked && res !== false) {
    await runLifecycleHooks()
  }
  // our measurement of the whole invocation is authoritative for `setup`; extra keys a module reports are kept
  const timings = defu({ setup: duration }, (res || {}).timings)

  if (!options.meta.disabled) {
    if (duration > 5000 && moduleInfo.name !== '@nuxt/telemetry') {
      kitDiagnostics.NUXT_B8014({ name: moduleInfo.name, time: duration })
    } else if (nuxt.options.debug && nuxt.options.debug.modules) {
      logger.info(`Module \`${moduleInfo.name}\` took \`${duration}ms\` to setup.`)
    }
  }

  let entryPath: string | undefined
  if (typeof modulePath === 'string') {
    const parsed = parseNodeModulePath(modulePath)
    if (parsed.name) {
      const subpath = await lookupNodeModuleSubpath(modulePath) || '.'
      entryPath = join(parsed.name, subpath === './' ? '.' : subpath)
    }
    if (res !== false) {
      const moduleRoot = parsed.dir
        ? parsed.dir + parsed.name
        : tryGetPackageScope(modulePath)?.dir || modulePath
      nuxt.options.build.transpile.push(normalizeModuleTranspilePath(moduleRoot))
      if (moduleRoot !== nameOrPath && !localLayerModuleDirs.some(dir => isWithinDir(moduleRoot, dir))) {
        nuxt.options.modulesDir.push(join(moduleRoot, 'node_modules'))
      }
    }
  }

  if (nameOrPath) {
    // a linked package resolves to a path outside `node_modules`, which does not carry its name
    entryPath ||= resolveModuleSpecifier(resolveAlias(nameOrPath, nuxt.options.alias), modulePath || nameOrPath, nuxt)

    if (entryPath !== nameOrPath) {
      options.meta.rawPath = nameOrPath
    }
  }

  nuxt.options._installedModules ||= []
  const installedModule: NuxtOptions['_installedModules'][number] = {
    meta: options.meta,
    module: nuxtModule,
    ...options.installedBy && { installedBy: options.installedBy },
    timings: options.meta.disabled ? undefined : timings,
    entryPath,
  }
  // the file installation loaded, so a module that a parent module installed keeps the copy that
  // resolution picked for it. Set rather than declared: this source is synced into the 4.x line,
  // whose schema does not carry the field.
  ;(installedModule as { resolvedPath?: string }).resolvedPath = modulePath
  nuxt.options._installedModules.push(installedModule)

  await moduleContext.callAsync(null, () => nuxt.callHook('module:done', { ...moduleInfo, entryPath, timings }))
}
