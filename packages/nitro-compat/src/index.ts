import { normalize } from 'pathe'
import { resolveModulePath } from 'exsolve'
import { addVitePlugin, directoryToURL } from '@nuxt/kit'
import { lookupNodeModuleSubpath, parseNodeModulePath } from '@nuxt/kit/internal'
import type { Nuxt, ResolvedNitroLegacyOptions } from '@nuxt/schema'
import type { Nitro, NitroConfig } from 'nitro/types'

import { nitroCompatBuildDiagnostics } from './diagnostics.ts'
import { getLegacyOnlyImportsPreset, getServerImportsPresets } from './imports.ts'
import type { LegacyImportsPreset, ServerImportsBase } from './imports.ts'
import { compatDistDir, compatRuntimePath, getLegacyAppH3ShimPath, getLegacyNitroTypesDeclaration } from './paths.ts'
import { ALL_NITRO_LEGACY_OPTIONS, getLegacyNitroAliases, resolveNitroLegacyOptions, setupNitroCompat } from './scope.ts'
import type { InstalledModule } from './scope.ts'
import { addLegacyRuntimeMounts, createLegacyBuildStorage, getLegacyStorageMounts } from './storage.ts'

export type { InstalledModule } from './scope.ts'
export type { LegacyImportsPreset, ServerImportsBase } from './imports.ts'

/** Packages whose own imports of `h3` mean h3 v2. */
const H3_PROVIDER_RE = /^(?:h3|nitro)(?:-nightly)?$/

export interface NitroCompatOptions {
  /** Whether the app is built by Nuxt 4. */
  nuxt4Host: boolean
  /** Server plugins registered as Nitro v3 code. */
  migratedPlugins: Set<string>
  /** The specifier that app code of a Nuxt 4 host imports the h3 v1 helpers from. */
  hostH3Entry: string
  /** The server runtime, which is never Nitro v2 code. */
  runtimeDir: string
  /** The server runtime module the compat runtime reads route rules through. */
  routeRules: string
  /** The server runtime module the compat runtime reads host specifics through. */
  host: string
  /** The default server auto-import presets. */
  imports: ServerImportsBase
}

/** The rejected scan suffixes of server files, as reported to the user. */
export interface ScanSuffixesReport {
  count: number
  files: string
  suffixes: string
}

type StorageMounts = NonNullable<NitroConfig['kv']>

export interface NitroConfigContext {
  /** Modules installed in the app, whose server code is Nitro v2 code unless they declare otherwise. */
  installedModules: InstalledModule[]
  /** Registered variants the build does not use. */
  unusedVariants: string[]
}

/**
 * The Nitro v2 compatibility layer of a server build. Each method is called once, at a
 * fixed point of the build.
 */
export interface NitroCompat {
  /** The `nitroLegacy` toggles of the app. */
  readonly legacy: ResolvedNitroLegacyOptions
  /** The directory the compat runtime is loaded from, which the server build bundles. */
  readonly distDir: string
  /** Register the app build plugins, before anything else is set up. */
  setupApp: () => void
  /** Aliases for the server build. */
  aliases: () => Record<string, string>
  /** The packages whose types the server program resolves from Nitro's copies, given the ones it already does. */
  typePackages: (packages: string[]) => string[]
  /** The server auto-import presets under the `nitroLegacy` toggles of the app. */
  serverImportsPresets: () => Promise<Array<LegacyImportsPreset & { priority?: number }>>
  /** The Nitro v2 auto-imports that only the compat runtime provides, which are not auto-imported while `nitroLegacy.imports` is off. */
  legacyOnlyImportsPresets: () => LegacyImportsPreset[]
  /** Called before `nitro:config`. */
  beforeNitroConfig: (nitroConfig: NitroConfig) => void
  /** Called after `nitro:config`, once the server registrations are collected. */
  afterNitroConfig: (nitroConfig: NitroConfig, context: NitroConfigContext) => Promise<void>
  /** Reports rejected scan suffixes that are kept as part of the name, or `undefined` when they are not kept. */
  readonly keepScanSuffixes: ((report: ScanSuffixesReport) => void) | undefined
  /** Called after `createNitro`, with the storage mounts of the project sources. */
  afterCreateNitro: (nitro: Nitro, sourceMounts: StorageMounts) => Promise<void>
  /** Called after `nitro:init`, once modules can no longer register server code through Nuxt. */
  afterNitroInit: (nitro: Nitro) => void
  /** Add the paths and references of the server program, after the paths of the server aliases. */
  prepareServerTypes: (paths: Record<string, string[]>, references: Array<{ path: string } | { types: string }>) => void
  /** The module the server runtime reads its compatibility hooks from, while the layer is active. */
  runtimeEntry: () => string | undefined
  /**
   * Whether the layer is installed, which happens once server code in scope is Nitro v2 code
   * or a `nitroLegacy` toggle is set. While active, it provides the Nitro v2 runtime globals.
   */
  isActive: () => boolean
}

export function createNitroCompat (nuxt: Nuxt, options: NitroCompatOptions): NitroCompat {
  const legacy = resolveNitroLegacyOptions(nuxt, options.nuxt4Host)
  const storageMounts = getLegacyStorageMounts(nuxt.options.rootDir, nuxt.options.buildDir)
  let registerLateScope: ((nitro: Pick<Nitro, 'options' | 'hooks'>) => void) | undefined
  let isActive = () => false

  return {
    legacy,
    distDir: compatDistDir,
    setupApp () {
      if (!options.nuxt4Host) {
        return
      }
      addVitePlugin({
        name: 'nuxt:nitro:h3-v1-runtime',
        enforce: 'pre',
        applyToEnvironment: environment => environment.name === 'ssr',
        resolveId (id, importer) {
          if (id === options.hostH3Entry || (legacy.h3 && id === 'h3' && !H3_PROVIDER_RE.test(parseNodeModulePath(importer || '').name || ''))) {
            return getLegacyAppH3ShimPath()
          }
        },
      })
    },
    aliases () {
      return {
        // Nitro v2 runtime specifiers, wherever they are imported from
        ...getLegacyNitroAliases(),
        '#nuxt-compat/route-rules': options.routeRules,
        '#nuxt-compat/app-config': options.imports.appConfig,
        '#nuxt-compat/host': options.host,
        // Nuxt 4 app code reaches the h3 v1 helpers through this specifier
        ...options.nuxt4Host ? { [options.hostH3Entry]: getLegacyAppH3ShimPath() } : {},
      }
    },
    typePackages (packages) {
      // server code runs on Nitro's h3 under the h3 v1 layer, whichever `h3` the project lists
      return legacy.h3 && !packages.includes('h3') ? ['h3'] : []
    },
    serverImportsPresets () {
      return getServerImportsPresets(legacy, options.imports)
    },
    legacyOnlyImportsPresets () {
      return legacy.imports ? [] : getLegacyOnlyImportsPreset()
    },
    beforeNitroConfig (nitroConfig) {
      if (!options.nuxt4Host) {
        return
      }
      // an app bundle can reference the h3 v1 helpers, and `h3` itself, by the path the specifier resolves to
      const hostH3 = resolveModulePath(options.hostH3Entry, {
        from: [nuxt.options.appDir, ...nuxt.options.modulesDir].map(dir => directoryToURL(dir)),
        try: true,
      })
      const hostH3Path = hostH3 && normalize(hostH3)
      if (hostH3Path || legacy.h3) {
        nitroConfig.rollupConfig!.plugins!.push({
          name: 'nuxt:nitro:h3-v1-runtime',
          resolveId: {
            order: 'pre',
            handler (id: string) {
              if (normalize(id) === hostH3Path) {
                return getLegacyAppH3ShimPath()
              }
              if (legacy.h3 && parseNodeModulePath(id).name === 'h3') {
                return lookupNodeModuleSubpath(id).then(subpath => subpath === './' ? getLegacyAppH3ShimPath() : undefined)
              }
            },
          },
        })
      }
    },
    async afterNitroConfig (nitroConfig, { installedModules, unusedVariants }) {
      if (options.nuxt4Host && legacy.config) {
        keepCachedQuery(nitroConfig)
      }
      if (legacy.config) {
        addLegacyRuntimeMounts(nitroConfig, storageMounts)
      }
      // module runtime code is nitro v2 unless it says otherwise, so it always gets the v2
      // flavour of these; the global registry follows the `nitroLegacy` toggles
      let modulePresetsPromise: Promise<LegacyImportsPreset[]> | undefined
      const getModulePresets = () => modulePresetsPromise ??= getServerImportsPresets(ALL_NITRO_LEGACY_OPTIONS, options.imports)
      const setup = await setupNitroCompat(nuxt, nitroConfig, legacy, getModulePresets, {
        installedModules,
        unusedVariants,
        migratedPlugins: options.migratedPlugins,
        protectedDirs: [options.runtimeDir],
        nuxt4Host: options.nuxt4Host,
      })
      registerLateScope = setup.registerLateScope
      isActive = setup.isActive
    },
    keepScanSuffixes: legacy.config ? report => nitroCompatBuildDiagnostics.NUXT_B9013(report) : undefined,
    async afterCreateNitro (nitro, sourceMounts) {
      if (legacy.config) {
        // @ts-expect-error Nitro v3 has no build-time storage
        nitro.storage = await createLegacyBuildStorage(nitro, { ...sourceMounts, ...storageMounts })
      }
    },
    afterNitroInit (nitro) {
      registerLateScope?.(nitro)
    },
    prepareServerTypes (paths, references) {
      if (legacy.specifiers) {
        const declaration = getLegacyNitroTypesDeclaration()
        paths.nitropack = [declaration]
        paths['nitropack/types'] = [declaration]
        // first, so that it loads before any file augmenting `nitropack/types`
        references.unshift({ path: declaration })
      }
    },
    runtimeEntry () {
      return isActive() ? compatRuntimePath('entry') : undefined
    },
    isActive: () => isActive(),
  }
}

/**
 * Key cached handlers and cached routes on their whole query, and pass it to the handler,
 * unless the app sets a default `allowQuery` of its own.
 */
export function keepCachedQuery (nitroConfig: Pick<NitroConfig, 'cache'>): void {
  const cache = nitroConfig.cache ||= {}
  const defaults = cache.defaults ||= {}
  defaults.allowQuery ??= true
}
