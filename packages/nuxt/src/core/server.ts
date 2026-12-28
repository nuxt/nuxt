import { pathToFileURL } from 'node:url'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'pathe'
import { directoryToURL, ensureDependencyInstalled, getAddDependencyCommand, importModule } from '@nuxt/kit'
import { resolveModulePath } from 'exsolve'
import { satisfies } from 'verkit'
import { DEFAULT_JS_FILE_EXTENSIONS, SERVER_BUILDER_CONTRACT, buildDiagnostics, defaultServerBuildRuntime, getNitroMajor, resolveModuleEntryPath, resolveServerBuilderMeta, useServerBuild } from '@nuxt/kit/internal'
import type { ResolvedServerBuilderMeta } from '@nuxt/kit/internal'

import type { Nuxt, NuxtBuilderMeta, NuxtOptions, NuxtServerBuilderMeta } from 'nuxt/schema'
import { getNitroRuntime, getOtherNitroRuntime, resolveDefaultServerBuilder } from '../config/resolve/server-builder.ts'
import { importBuilder, loadBuilder } from './builder.ts'

const DEFAULT_SERVER_BUILDER = '@nuxt/nitro-server'

const configuredServerBuilders = new WeakMap<Nuxt, NonNullable<Nuxt['options']['server']['builder']>>()
const consultedAppBuilders = new WeakMap<Nuxt, Nuxt['options']['builder']>()
const serverBuilderPreloads = new WeakMap<Nuxt, Promise<unknown>>()
const preparedWithoutServerBuilder = new WeakSet<NuxtOptions>()

/**
 * Prompt for the packages the configured server builder needs when neither the project nor this
 * copy of Nuxt can resolve them, and fail with the install command when there is nobody to
 * prompt.
 *
 * A run that is preparing warns instead and leaves the server builder unloaded, so that a
 * `postinstall` on a fresh clone or a CI install does not fail.
 */
export async function ensureServerBuilderRuntime (options: NuxtOptions): Promise<void> {
  const builder = options.server.builder
  if (typeof builder !== 'string') {
    return
  }
  const runtime = getNitroRuntime(builder)
  if (!runtime) {
    return
  }
  const from = [new URL(import.meta.url), directoryToURL(options.rootDir)]
  const missing = [
    ...runtime.shipped || resolveModulePath(runtime.builder, { from, try: true }) ? [] : [runtime.builder],
    ...resolveModulePath(runtime.name, { from, try: true }) ? [] : [runtime.name],
  ]
  if (missing.length === 0) {
    return
  }
  const preparing = options._prepare
  const stillMissing = preparing
    ? missing
    : await ensureDependencyInstalled(missing, { rootDir: options.rootDir, searchPaths: [], dev: false })
  if (stillMissing === true) {
    return
  }
  const dev = { dev: false }
  const report = { method: preparing ? 'warn' : 'error' } as const
  const diagnostic = stillMissing.includes(runtime.builder)
    ? buildDiagnostics.NUXT_B1037({
        builder: runtime.builder,
        runtime: runtime.name,
        installCommand: await getAddDependencyCommand(runtime.builder, options.rootDir, dev),
      }, report)
    : buildDiagnostics.NUXT_B1036({
        builder,
        runtime: runtime.name,
        installCommand: await getAddDependencyCommand(runtime.name, options.rootDir, dev),
        // a builder the project configured keeps its runtime whatever else is installed
        alternative: builder === resolveDefaultServerBuilder({ rootDir: options.rootDir, workspaceDir: options.workspaceDir })
          ? await getAddDependencyCommand(getOtherNitroRuntime(runtime).name, options.rootDir, dev)
          : undefined,
      }, report)
  if (preparing) {
    preparedWithoutServerBuilder.add(options)
    return
  }
  throw diagnostic
}

/**
 * Load the configured server builder, check the contract it declares, and resolve whether the
 * server builds separately from the app builder's build and the runtime it defaults to.
 */
export async function loadServerBuilder (nuxt: Nuxt): Promise<void> {
  if (preparedWithoutServerBuilder.has(nuxt.options)) {
    return
  }
  let loaded: LoadedServerBuilder
  let buildsSeparately: boolean
  let meta: ResolvedServerBuilderMeta
  try {
    nuxt._perf?.startPhase('server:import')
    const configured = nuxt.options.server.builder || DEFAULT_SERVER_BUILDER
    configuredServerBuilders.set(nuxt, configured)
    const name = typeof configured === 'string' ? configured : 'custom'
    loaded = typeof configured === 'string' ? await importServerBuilder(nuxt, configured) : configured as LoadedServerBuilder
    const { bundle, meta: declared, routeRulesMatching } = loaded
    nuxt._serverBuilder = { name, bundle, meta: declared, routeRulesMatching }
    nuxt._perf?.endPhase('server:import')
    serverBuilderPreloads.delete(nuxt)

    if (declared) {
      await checkServerBuilderContract(nuxt, name, declared)
    }

    meta = resolveServerBuilderMeta(declared)
    if (meta.serverBuild !== 'separate') {
      consultedAppBuilders.set(nuxt, nuxt.options.builder)
    }
    const appBuilder = meta.serverBuild === 'separate' ? undefined : await loadAppBuilderMeta(nuxt, meta.serverBuild === 'environment')
    buildsSeparately = resolveBuildsSeparately(meta, appBuilder, { builder: name, appBuilder: typeof nuxt.options.builder === 'string' ? nuxt.options.builder : 'custom' })
  } catch (error: any) {
    await nuxt.callHook('build:error', error)

    throw error
  }

  if ('preload' in loaded && typeof loaded.preload === 'function') {
    let preloadPromise: Promise<unknown>
    try {
      preloadPromise = Promise.resolve(loaded.preload())
    } catch (error) {
      preloadPromise = Promise.reject(error)
    }
    preloadPromise.catch(() => {})
    serverBuilderPreloads.set(nuxt, preloadPromise)
  }

  const serverBuild = useServerBuild(nuxt)
  serverBuild.buildsSeparately = buildsSeparately
  serverBuild.runtime = defaultServerBuildRuntime(getNitroMajor(meta))
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  nuxt.options.experimental.nitroViteEnvironment = !buildsSeparately

  if (getNitroMajor(meta) === 2) {
    const builderName = typeof nuxt.options.server.builder === 'string' ? nuxt.options.server.builder : 'custom'
    nuxt.hook('modules:done', () => reportOutdatedModuleKit(nuxt, builderName))
  }
}

/** `@nuxt/kit` recognises the Nitro v2 server builder by name from this release on. */
const NITRO2_KIT_RANGE = '>=4.7.2 <5'

/**
 * Modules resolve their own `@nuxt/kit`. A 4.x copy below {@link NITRO2_KIT_RANGE} does not
 * recognise `@nuxt/nitropack-server` as a Nitro host, so a registration the module writes for a
 * specific Nitro version can be dropped.
 */
function reportOutdatedModuleKit (nuxt: Nuxt, builder: string): void {
  const outdated: string[] = []
  for (const installed of nuxt.options._installedModules) {
    // a disabled module runs no setup, so it registers nothing to lose
    if (installed.meta?.disabled) {
      continue
    }
    const configured = installed.resolvedPath || installed.meta?.rawPath || installed.entryPath
    if (!configured) {
      continue
    }
    // a module function registered without metadata has no name to report
    const name = installed.meta?.name || installed.entryPath || configured
    // prefer the file installation loaded, so a module a parent module installed keeps its copy
    const entry = installed.resolvedPath || resolveModuleEntryPath(configured, nuxt)
    const path = resolveModulePath('@nuxt/kit/package.json', { from: [pathToFileURL(entry)], try: true })
    if (!path) {
      continue
    }
    const version: string = JSON.parse(readFileSync(path, 'utf8')).version
    // a prerelease is a nightly, which carries fixes no release range describes
    if (version.includes('-') || !version.startsWith('4.') || satisfies(version, NITRO2_KIT_RANGE, { includePrerelease: true })) {
      continue
    }
    outdated.push(`${name} (\`@nuxt/kit@${version}\`)`)
  }

  if (outdated.length > 0) {
    buildDiagnostics.NUXT_B1040({ builder, modules: outdated.join(', ') })
  }
}

export async function bundleServer (nuxt: Nuxt) {
  if (preparedWithoutServerBuilder.has(nuxt.options)) {
    return
  }
  try {
    const loaded = nuxt._serverBuilder!
    const configured = nuxt.options.server.builder || DEFAULT_SERVER_BUILDER
    if (configured !== configuredServerBuilders.get(nuxt) || (typeof configured !== 'string' && configured.bundle !== loaded.bundle)) {
      throw buildDiagnostics.NUXT_B1034({ builder: loaded.name, configured: typeof configured === 'string' ? configured : 'custom' }, { method: 'error' })
    }
    const appBuilder = consultedAppBuilders.get(nuxt)
    if (appBuilder !== undefined && nuxt.options.builder !== appBuilder) {
      throw buildDiagnostics.NUXT_B1035({
        builder: loaded.name,
        appBuilder: typeof appBuilder === 'string' ? appBuilder : 'custom',
        configured: typeof nuxt.options.builder === 'string' ? nuxt.options.builder : 'custom',
      }, { method: 'error' })
    }
    nuxt._perf?.startPhase('server:setup')
    await serverBuilderPreloads.get(nuxt)
    await loaded.bundle(nuxt)
    nuxt._perf?.endPhase('server:setup')
  } catch (error: any) {
    await nuxt.callHook('build:error', error)

    throw error
  }
}

/**
 * Whether the server builds as a pass of its own: `false` only when the app builder can host a
 * server environment and the server builder can build as one.
 */
export function resolveBuildsSeparately (serverBuilder: Pick<ResolvedServerBuilderMeta, 'serverBuild'>, appBuilder: NuxtBuilderMeta | undefined, names: { builder: string, appBuilder: string }): boolean {
  const hostsEnvironment = appBuilder?.serverEnvironment === true
  if (serverBuilder.serverBuild === 'environment' && !hostsEnvironment) {
    throw buildDiagnostics.NUXT_B1033(names, { method: 'error' })
  }
  return !(hostsEnvironment && serverBuilder.serverBuild !== 'separate')
}

export async function checkServerBuilderContract (nuxt: Nuxt, builder: string, meta: Partial<NuxtServerBuilderMeta>): Promise<void> {
  if (meta.contract === SERVER_BUILDER_CONTRACT) {
    return
  }
  const outdated = typeof meta.contract !== 'number' || meta.contract < SERVER_BUILDER_CONTRACT
  const upgrade = outdated ? builder : 'nuxt'
  const installable = upgrade !== 'custom' && !isAbsolute(upgrade) && !upgrade.startsWith('.')
  buildDiagnostics.NUXT_B1032({
    builder,
    contract: String(meta.contract),
    supported: SERVER_BUILDER_CONTRACT,
    upgrade: installable ? `\`${upgrade}\`` : `the \`${builder}\` server builder`,
    upgradeCommand: installable ? await getAddDependencyCommand(upgrade, nuxt.options.rootDir, { dev: outdated }) : undefined,
  })
}

async function loadAppBuilderMeta (nuxt: Nuxt, required: boolean): Promise<NuxtBuilderMeta | undefined> {
  const builder = nuxt.options.builder
  if (typeof builder !== 'string') {
    return builder.meta
  }
  if (required) {
    return (await loadBuilder(nuxt, builder)).meta
  }
  try {
    return (await importBuilder(nuxt, builder)).meta
  } catch {
    // a builder that fails to load is reported when the build loads it
    return undefined
  }
}

type LoadedServerBuilder = Omit<NonNullable<Nuxt['_serverBuilder']>, 'name'> & { preload?: () => Promise<unknown> }

async function importServerBuilder (nuxt: Nuxt, builder: string): Promise<LoadedServerBuilder> {
  // prefer our own dependency tree before walking up from rootDir
  const resolved = resolveModulePath(builder, { from: import.meta.url, try: true })
  // importModule below resolves with these extensions, so the probe has to as well
  const installed = !!resolved || !!resolveModulePath(builder, { from: [new URL(import.meta.url), directoryToURL(nuxt.options.rootDir)], extensions: DEFAULT_JS_FILE_EXTENSIONS, try: true })
  try {
    if (resolved) {
      return await import(pathToFileURL(resolved).href)
    }
    return await importModule(builder, { url: [new URL(import.meta.url), directoryToURL(nuxt.options.rootDir)] })
  } catch (err) {
    throw buildDiagnostics.NUXT_B1018({
      builder,
      installed,
      error: err instanceof Error ? err.message : String(err),
      installCommand: await getAddDependencyCommand(builder, nuxt.options.rootDir, { dev: true }),
      cause: err,
    }, { method: 'error' })
  }
}
