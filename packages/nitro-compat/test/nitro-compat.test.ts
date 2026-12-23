import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import type { NitroConfig } from 'nitro/types'
import { createHooks } from 'hookable'

import { createNitroCompat, keepCachedQuery } from '../src/index.ts'
import { nitroCompatBuildDiagnostics } from '../src/diagnostics.ts'
import { getLegacyAppH3ShimPath, getLegacyNitroTypesDeclaration } from '../src/paths.ts'
import { resolveNuxtOptions } from '../../nuxt/src/config/index.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

function createCompat (nitroLegacy: NuxtConfig['nitroLegacy'], nuxt4Host = false) {
  const hooks = createHooks()
  const nuxt = {
    _version: nuxt4Host ? '4.0.0' : '5.0.0',
    hooks,
    hook: hooks.hook,
    callHook: hooks.callHook,
    options: {
      alias: {},
      rootDir: '/project',
      srcDir: '/project',
      serverDir: '/project/server',
      buildDir: '/project/.nuxt',
      dir: { shared: 'shared', public: 'public' },
      devServerHandlers: [],
      experimental: {},
      vite: {},
      nitro: {},
      _layers: [{ config: { rootDir: '/project', srcDir: '/project' }, cwd: '/project' }],
      nitroLegacy: resolveNuxtOptions({ nitroLegacy }).nitroLegacy,
    },
  } as unknown as Nuxt
  return createNitroCompat(nuxt, {
    nuxt4Host,
    migratedPlugins: new Set(),
    hostH3Entry: '@nuxt/nitro-server/h3',
    runtimeDir: '/runtime',
    routeRules: '/runtime/utils/route-rules',
    host: '/runtime/host/nuxt5',
    imports: {
      portable: { from: 'nuxt/server', imports: ['defineHandler'] },
      v2: [],
      h3: () => Promise.resolve({ from: 'nitro/h3', imports: ['getQuery'] }),
      appConfig: '/runtime/utils/app-config',
    },
  })
}

describe('createNitroCompat', () => {
  it('reports kept scan suffixes only with `nitroLegacy.config`', () => {
    const report = vi.spyOn(nitroCompatBuildDiagnostics, 'NUXT_B9013').mockImplementation(() => ({}) as any)

    expect(createCompat(false).keepScanSuffixes).toBeUndefined()
    createCompat({ config: true }).keepScanSuffixes!({ count: 1, files: 'a', suffixes: 'b' })
    expect(report).toHaveBeenCalledWith({ count: 1, files: 'a', suffixes: 'b' })
  })

  it('aliases the host h3 entry only on a Nuxt 4 host', () => {
    expect(createCompat(false).aliases()).not.toHaveProperty(['@nuxt/nitro-server/h3'])
    expect(createCompat(false, true).aliases()).toMatchObject({ '@nuxt/nitro-server/h3': getLegacyAppH3ShimPath() })
  })

  it('resolves the types of `h3` from nitro only under the h3 v1 layer', () => {
    expect(createCompat(false).typePackages([])).toEqual([])
    expect(createCompat({ h3: true }).typePackages(['nitro/h3'])).toEqual(['h3'])
    expect(createCompat({ h3: true }).typePackages(['h3'])).toEqual([])
  })

  it('types the Nitro v2 specifiers with `nitroLegacy.specifiers`', () => {
    const paths: Record<string, string[]> = {}
    const references: Array<{ path: string } | { types: string }> = [{ types: 'node' }]

    createCompat(false).prepareServerTypes(paths, references)
    expect(paths).toEqual({})

    createCompat({ specifiers: true }).prepareServerTypes(paths, references)
    const declaration = getLegacyNitroTypesDeclaration()
    expect(paths).toEqual({ 'nitropack': [declaration], 'nitropack/types': [declaration] })
    expect(references[0]).toEqual({ path: declaration })
  })

  it('provides the compat runtime only once the layer is active', async () => {
    const compat = createCompat(false)
    expect(compat.runtimeEntry()).toBeUndefined()
    expect(compat.isActive()).toBe(false)

    const nitroConfig: NitroConfig = { handlers: [] }
    const active = createCompat(true)
    vi.spyOn(nitroCompatBuildDiagnostics, 'NUXT_B9003').mockImplementation(() => ({}) as any)
    await active.afterNitroConfig(nitroConfig, { installedModules: [], unusedVariants: [] })
    expect(active.runtimeEntry()).toMatch(/runtime[\\/]entry\.ts$/)
    expect(active.isActive()).toBe(true)
  })

  it('returns legacy-only import presets only when `nitroLegacy.imports` is off', () => {
    const names = (presets: ReturnType<ReturnType<typeof createCompat>['legacyOnlyImportsPresets']>) =>
      presets.flatMap(preset => preset.imports.map(entry => typeof entry === 'string' ? entry : entry.as ?? entry.name)).sort()

    expect(names(createCompat(false).legacyOnlyImportsPresets())).toEqual(['defineRenderHandler', 'useEvent'])
    expect(names(createCompat({ h3: true, imports: false }).legacyOnlyImportsPresets())).toEqual(['defineRenderHandler', 'useEvent'])
    expect(createCompat({ imports: true }).legacyOnlyImportsPresets()).toEqual([])
    expect(createCompat(true).legacyOnlyImportsPresets()).toEqual([])
  })
})

describe('keepCachedQuery', () => {
  it('keys cached responses on their query by default', () => {
    const config: Pick<NitroConfig, 'cache'> = {}
    keepCachedQuery(config)
    expect(config.cache?.defaults?.allowQuery).toBe(true)
  })

  it.each<[NonNullable<NonNullable<NitroConfig['cache']>['defaults']>['allowQuery']]>([
    [false],
    [[]],
    [['page']],
  ])('keeps a configured default (%j)', (allowQuery) => {
    const config: Pick<NitroConfig, 'cache'> = { cache: { driver: 'memory', defaults: { allowQuery, maxAge: 60 } } }
    keepCachedQuery(config)
    expect(config.cache).toEqual({ driver: 'memory', defaults: { allowQuery, maxAge: 60 } })
  })
})
