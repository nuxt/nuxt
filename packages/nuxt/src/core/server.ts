import { pathToFileURL } from 'node:url'
import { directoryToURL, getAddDependencyCommand, importModule } from '@nuxt/kit'
import { resolveModulePath } from 'exsolve'
import { DEFAULT_JS_FILE_EXTENSIONS, buildDiagnostics } from '@nuxt/kit/internal'

import type { Nuxt, NuxtBuilder } from 'nuxt/schema'

const serverBuildersPreparedWithout = new WeakSet<Nuxt>()

/**
 * Whether the configured server builder loaded: false only for a run that is preparing and could
 * not load it, which warns rather than failing the `postinstall` of a fresh clone.
 */
export function loadedServerBuilder (nuxt: Nuxt): boolean {
  return !serverBuildersPreparedWithout.has(nuxt)
}

export async function bundleServer (nuxt: Nuxt) {
  try {
    nuxt._perf?.startPhase('server:import')
    const loaded = !nuxt.options.server.builder || typeof nuxt.options.server.builder === 'string'
      ? await loadServerBuilder(nuxt, nuxt.options.server.builder)
      : nuxt.options.server.builder
    if (!loaded) {
      nuxt._perf?.endPhase('server:import')
      return
    }
    const { bundle } = loaded
    nuxt._perf?.endPhase('server:import')

    nuxt._perf?.startPhase('server:setup')
    await bundle(nuxt)
    nuxt._perf?.endPhase('server:setup')
  } catch (error: any) {
    await nuxt.callHook('build:error', error)

    throw error
  }
}

const NITRO_SERVER_BUILDER = '@nuxt/nitro-server'
const NITRO_V3_SERVER_BUILDER = '@nuxt/nitro-v3-server'

/** The package implementing the configured server builder for the nitro major the project runs. */
export function resolveServerBuilderPackage (nuxt: Nuxt, builder: string = NITRO_SERVER_BUILDER): string {
  return builder === NITRO_SERVER_BUILDER && nuxt.options._nitroMajor === 3 ? NITRO_V3_SERVER_BUILDER : builder
}

async function loadServerBuilder (nuxt: Nuxt, configured?: string): Promise<NuxtBuilder | undefined> {
  const builder = resolveServerBuilderPackage(nuxt, configured)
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
    // a run that is preparing warns instead, so that the `postinstall` of a fresh clone does not
    // fail on a builder it was going to install itself
    const report = { method: nuxt.options._prepare ? 'warn' : 'error' } as const
    const diagnostic = buildDiagnostics.NUXT_B1018({
      builder,
      installed,
      error: err instanceof Error ? err.message : String(err),
      installCommand: await getAddDependencyCommand(builder, nuxt.options.rootDir, { dev: true }),
      cause: err,
    }, report)
    if (!nuxt.options._prepare) {
      throw diagnostic
    }
    serverBuildersPreparedWithout.add(nuxt)
    return
  }
}
