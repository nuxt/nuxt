import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { dirname, join, normalize, resolve } from 'pathe'
import { resolveModulePath } from 'exsolve'
import { withoutTrailingSlash } from 'ufo'
import { defu } from 'defu'
import { logger, resolvePath, tryUseNuxt, useNuxt } from '@nuxt/kit'
import { findWorkspaceDir } from 'pkg-types'
import { _generateTypes } from '../../kit/src/template.ts'
import { loadNuxt } from '../src/index.ts'
import type { NitroConfig, NuxtConfig } from '../schema.ts'
import type { Nitro } from 'nitropack/types'
import type { NuxtPerfProfiler } from '../src/core/perf.ts'

const repoRoot = await findWorkspaceDir()

vi.stubGlobal('console', {
  ...console,
  error: vi.fn(console.error),
  warn: vi.fn(console.warn),
})

const loggerWarn = vi.spyOn(logger, 'warn')
vi.mock('pkg-types', async (og) => {
  const originalPkgTypes = (await og<typeof import('pkg-types')>())
  return {
    ...originalPkgTypes,
    readPackageJSON: vi.fn(originalPkgTypes.readPackageJSON),
  }
})

beforeEach(() => {
  loggerWarn.mockClear()
})
afterEach(() => {
  vi.clearAllMocks()
})

describe('loadNuxt', () => {
  it('resolves layer runtime imports through the consuming app', async () => {
    const layerDir = mkdtempSync(join(tmpdir(), 'nuxt-layer-runtime-'))
    onTestFinished(() => rmSync(layerDir, { recursive: true, force: true }))
    const layerNuxtDir = join(layerDir, 'node_modules/nuxt')
    mkdirSync(layerNuxtDir, { recursive: true })
    writeFileSync(join(layerNuxtDir, 'package.json'), JSON.stringify({
      name: 'nuxt',
      type: 'module',
      exports: { './app': './app.ts' },
    }))
    writeFileSync(join(layerNuxtDir, 'app.ts'), 'export const runtime = "layer"')

    const nuxt = await loadNuxt({ cwd: repoRoot })
    onTestFinished(() => nuxt.close())
    const resolverOptions = { cwd: layerDir, alias: nuxt.options.alias }

    expect(await resolvePath('nuxt/app', resolverOptions)).toBe(await resolvePath('#app', resolverOptions))
  })

  it('preserves a custom runtime import alias', async () => {
    const customRuntime = resolve(repoRoot, 'packages/nuxt/src/app/composables/router.ts')
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      overrides: { alias: { 'nuxt/app': customRuntime } },
    })
    onTestFinished(() => nuxt.close())

    expect(await resolvePath('nuxt/app', { alias: nuxt.options.alias })).toBe(customRuntime)
  })

  it.each([
    [{ staticRoutes: true }, true],
    [{ staticRoutes: true, early404: false }, false],
  ])('derives early404 from %o in overrides', async (experimental, early404) => {
    const nuxt = await loadNuxt({ cwd: repoRoot, overrides: { experimental } })
    onTestFinished(() => nuxt.close())
    expect(nuxt.options.experimental.early404).toBe(early404)
  })

  it('respects hook overrides', async () => {
    let hookRan = false
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      ready: true,
      overrides: {
        hooks: {
          ready () {
            hookRan = true
          },
        },
      },
    })
    await nuxt.close()
    expect(hookRan).toBe(true)
  })

  it('ensures layer CSS remains in order', async () => {
    const layerFixtureDir = withoutTrailingSlash(normalize(fileURLToPath(new URL('./layers-fixture', import.meta.url))))
    const nuxt = await loadNuxt({
      cwd: layerFixtureDir,
      overrides: {
        css: ['override.css'],
      },
    })
    await nuxt.close()

    expect(nuxt.options.css).toMatchInlineSnapshot(`
      [
        "custom.css",
        "auto.css",
        "final-project.css",
        "duplicate.css",
        "override.css",
        "new-css-added-by-module.css",
      ]
    `)
  })

  it('load multiple nuxt', async () => {
    await Promise.all([
      loadNuxt({
        cwd: repoRoot,
      }),
      loadNuxt({
        cwd: repoRoot,
      }),
    ])
    expect(loggerWarn).not.toHaveBeenCalled()
  })

  it('profiles CLI startup and config loading when `debug.perf` is set by the environment', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-perf-config-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    writeFileSync(join(rootDir, 'nuxt.config.ts'), 'await new Promise(resolve => setTimeout(resolve, 50))\nexport default {}\n')
    vi.stubEnv('NUXT_DEBUG_PERF', 'quiet')
    onTestFinished(() => { vi.unstubAllEnvs() })
    ;(globalThis as any).__nuxt_cli__ = { startTime: Date.now() - 1000 }
    onTestFinished(() => { delete (globalThis as any).__nuxt_cli__ })

    const nuxt = await loadNuxt({ cwd: rootDir, ready: false })
    onTestFinished(() => nuxt.close())

    const { phases } = (nuxt._perf as unknown as NuxtPerfProfiler).getReport()
    const startup = phases.find(p => p.name === 'startup')
    const config = phases.find(p => p.name === 'config')
    expect(startup!.duration).toBeGreaterThanOrEqual(950)
    expect(config).toMatchObject({ memoryUnmeasured: true })
    expect(config!.duration).toBeGreaterThanOrEqual(45)
  })

  it('profiles config loading without a CLI start time', async () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-perf-config-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    writeFileSync(join(rootDir, 'nuxt.config.ts'), 'await new Promise(resolve => setTimeout(resolve, 50))\nexport default {}\n')
    vi.stubEnv('NUXT_DEBUG_PERF', 'quiet')
    onTestFinished(() => { vi.unstubAllEnvs() })

    const nuxt = await loadNuxt({ cwd: rootDir, ready: false })
    onTestFinished(() => nuxt.close())

    const report = (nuxt._perf as unknown as NuxtPerfProfiler).getReport()
    const config = report.phases.find(p => p.name === 'config')
    expect(report.phases.find(p => p.name === 'startup')).toBeUndefined()
    expect(config!.duration).toBeGreaterThanOrEqual(45)
    expect(report.totalDuration).toBeGreaterThanOrEqual(config!.duration)
  })

  it('expect hooks to get the correct context outside of initNuxt', async () => {
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      overrides: { future: { compatibilityVersion: 5 } },
    })
    onTestFinished(() => nuxt.close())

    // @ts-expect-error - random hook
    nuxt.hook('test', () => {
      expect(useNuxt().__name).toBe(nuxt.__name)
    })

    expect(tryUseNuxt()?.__name).not.toBe(nuxt.__name)

    // second nuxt context
    const second = await loadNuxt({
      cwd: repoRoot,
      overrides: { future: { compatibilityVersion: 5 } },
    })
    onTestFinished(() => second.close())

    expect(second.__name).not.toBe(nuxt.__name)
    expect(tryUseNuxt()?.__name).not.toBe(nuxt.__name)
    expect(tryUseNuxt()?.__name).not.toBe(second.__name)

    // @ts-expect-error - random hook
    await nuxt.callHook('test')
    expect(second.runWithContext(() => useNuxt())).toBe(second)

    expect(loggerWarn).not.toHaveBeenCalled()
  })

  it('keeps layer modules in order and includes layer directories in the generated tsconfigs', async () => {
    const layerFixtureDir = withoutTrailingSlash(normalize(fileURLToPath(new URL('./layers-fixture', import.meta.url))))
    const nuxt = await loadNuxt({
      cwd: layerFixtureDir,
      overrides: { buildDir: join(layerFixtureDir, 'node_modules/.cache/nuxt/.nuxt') },
      ready: true,
    })
    onTestFinished(() => nuxt.close())

    const nitroTsConfigInclude: string[] = (nuxt as any)._nitro?.options.typescript?.tsConfig?.include ?? []
    expect(nitroTsConfigInclude.some(p => p.replace(/\\/g, '/').includes('layers/auto/server'))).toBe(true)
    const { nodeTsConfig } = await _generateTypes(nuxt)
    // relative to `typesDir`
    expect(nodeTsConfig.include).toContain('../nuxt.schema.*')
    expect(nodeTsConfig.include).toContain('../layers/*/nuxt.schema.*')

    const modules = nuxt.options._installedModules.map(item => item.meta.name ?? item.module.name)

    expect(modules).toMatchInlineSnapshot(`
      [
        "customLayerInlineModule",
        "customLayerModule",
        "customLayerAutoModule",
        "autoLayerInlineModule",
        "autoLayerModule",
        "autoLayerAutoModule",
        "projectModule",
        "projectInlineModule",
        "css",
        "projectAutoModule",
        "@nuxt/devtools-onboard",
        "nuxt:pages",
        "nuxt:meta",
        "nuxt:components",
        "nuxt:islands-v2",
        "nuxt:compiler",
        "nuxt:imports",
        "nuxt:nuxt-config-schema",
        "@nuxt/telemetry",
      ]
    `)
  })

  describe('when building into a relocated build directory', () => {
    async function generateTypesWithRelocatedBuildDir (existingServerTsConfig?: string) {
      const tmpDir = mkdtempSync(join(tmpdir(), 'nuxt-relocated-build-'))
      onTestFinished(() => rmSync(tmpDir, { recursive: true, force: true }))
      const typesDir = join(tmpDir, '.nuxt')
      mkdirSync(typesDir, { recursive: true })
      if (existingServerTsConfig) {
        writeFileSync(join(typesDir, 'tsconfig.server.json'), existingServerTsConfig)
      }
      const extendedTsConfigs: unknown[] = []
      const nuxt = await loadNuxt({
        cwd: repoRoot,
        ready: true,
        overrides: {
          buildDir: join(tmpDir, 'node_modules/.cache/nuxt/.nuxt'),
          typesDir,
          nitro: { hooks: { 'types:extend': (types) => { extendedTsConfigs.push(types.tsConfig) } } },
        },
      })
      onTestFinished(() => nuxt.close())
      await _generateTypes(nuxt)
      return {
        serverTsConfig: readFileSync(join(typesDir, 'tsconfig.server.json'), 'utf8'),
        extendedTsConfigs,
      }
    }

    it('does not overwrite an existing nitro tsconfig', async () => {
      const { serverTsConfig, extendedTsConfigs } = await generateTypesWithRelocatedBuildDir('{}')
      expect(serverTsConfig).toBe('{}')
      expect(extendedTsConfigs).not.toHaveLength(0)
      expect(extendedTsConfigs).not.toContain(undefined)
    })

    it('writes a missing nitro tsconfig', async () => {
      const { serverTsConfig } = await generateTypesWithRelocatedBuildDir()
      expect(JSON.parse(serverTsConfig)).toHaveProperty('compilerOptions.paths')
    })
  })

  it('does not leak debug mutation proxies into resolved options', async () => {
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      overrides: {
        experimental: { debugModuleMutation: true },
        modules: [
          (_options, nuxt) => {
            nuxt.options.runtimeConfig = defu(nuxt.options.runtimeConfig, {
              exampleModule: { apiKey: '' },
            }) as unknown as typeof nuxt.options.runtimeConfig
          },
        ],
      },
    })

    expect(() => structuredClone(nuxt.options.runtimeConfig)).not.toThrow()

    await nuxt.close()
  })

  it('maps `#app-manifest` to a path that does not depend on the build id', async () => {
    const generate = async (buildId: string) => {
      const nuxt = await loadNuxt({ cwd: repoRoot, ready: true, overrides: { buildId } })
      onTestFinished(() => nuxt.close())
      const { tsConfig, sharedTsConfig, legacyTsConfig } = await _generateTypes(nuxt)
      return [tsConfig, sharedTsConfig, legacyTsConfig].map(config => config.compilerOptions?.paths?.['#app-manifest'])
    }

    const first = await generate('first-build')
    const second = await generate('second-build')
    for (const paths of first) {
      expect(paths).toEqual([expect.stringMatching(/\/types\/app-manifest$/)])
    }
    expect(second).toEqual(first)
  })

  it('applies the hoist paths and `#app/types` to the nitro v3 server tsconfig', async () => {
    const nuxt = await loadNuxt({ cwd: repoRoot, ready: true, overrides: { _nitroMajor: 3 } })
    onTestFinished(() => nuxt.close())

    const { serverTsConfig } = await _generateTypes(nuxt)
    const paths = serverTsConfig.compilerOptions?.paths ?? {}

    expect(paths).toHaveProperty('@nuxt/schema')
    expect(paths['nuxt/schema']).toEqual(paths['@nuxt/schema'])
    expect(paths).toHaveProperty('nuxt')
    expect(paths).toHaveProperty('#app/types')
    for (const nitropack of ['nitropack', 'nitropack/types', 'nitropack/runtime']) {
      expect(paths[nitropack]?.[0]).toMatch(/nitro-compat.*runtime\/nitro-v2/)
    }
  })

  it('does not write a stub app manifest when only preparing types', async () => {
    const buildDir = mkdtempSync(join(tmpdir(), 'nuxt-prepare-manifest-'))
    onTestFinished(() => rmSync(buildDir, { recursive: true, force: true }))
    const nuxt = await loadNuxt({ cwd: repoRoot, ready: true, overrides: { _prepare: true, buildDir } })
    onTestFinished(() => nuxt.close())

    await nuxt.callHook('build:before')

    expect(existsSync(join(buildDir, 'manifest'))).toBe(false)
  })

  it('resolves `#server`, and h3 and crossws types from the copy nitropack-server depends on', async () => {
    const modulesDir = mkdtempSync(join(tmpdir(), 'nuxt-modules-dir-'))
    for (const pkg of ['h3', 'crossws']) {
      mkdirSync(join(modulesDir, pkg), { recursive: true })
      writeFileSync(join(modulesDir, pkg, 'package.json'), JSON.stringify({ name: pkg, version: '2.0.0', types: './index.d.ts' }))
      writeFileSync(join(modulesDir, pkg, 'index.d.ts'), 'export {}')
    }
    const nuxt = await loadNuxt({ cwd: repoRoot, ready: true, overrides: { modulesDir: [modulesDir] } })

    const nitroServerDir = resolve(repoRoot, 'packages/nitropack-server')
    const h3Dir = dirname(resolveModulePath('h3/package.json', { from: pathToFileURL(nitroServerDir + '/') }))
    const crosswsDir = realpathSync(resolve(h3Dir, '../crossws'))

    const nitroPaths = (nuxt as any)._nitro?.options.typescript?.tsConfig?.compilerOptions?.paths ?? {}
    expect(nitroPaths).toHaveProperty('#server')
    expect(nitroPaths).toHaveProperty('#server/*')
    expect(nitroPaths.h3?.[0]).toBe(h3Dir)
    expect(nitroPaths.crossws?.[0]).toBe(crosswsDir)

    await nuxt.close()
    rmSync(modulesDir, { recursive: true, force: true })
  })

  it('resolves nitro aliases pointing at bare module specifiers', async () => {
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      ready: true,
      overrides: {
        modules: [
          (_options, nuxt) => {
            nuxt.options.nitro.alias ||= {}
            nuxt.options.nitro.alias['#probe/defu'] = 'defu'
          },
        ],
      },
    })

    const tsConfigPaths = (nuxt as any)._nitro?.options.typescript?.tsConfig?.compilerOptions?.paths ?? {}

    expect(tsConfigPaths['#probe/defu']?.[0]?.replace(/\\/g, '/')).toMatch(/node_modules\/defu\//)

    await nuxt.close()
  })

  it('allows modules to enable `experimental.asyncContext`', async () => {
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      ready: true,
      overrides: {
        experimental: { asyncContext: false },
        modules: [
          (_options, nuxt) => {
            nuxt.options.experimental.asyncContext = true
          },
        ],
      },
    })

    const config = { environments: { ssr: {}, client: {} }, plugins: [] as Array<{ name?: string }> }
    await nuxt.callHook('vite:extend', { config } as any)
    const pluginNames = config.plugins.flat().map(p => p?.name)

    expect(pluginNames).toContain('nuxt:vue-async-context')
    expect((nuxt as any)._nitro?.options.experimental?.asyncContext).toBe(true)

    await nuxt.close()
  })

  it.each([
    {
      compatibilityVersion: 4,
      expectedAlias: 'legacy-base/probe-target',
      expectedBaseUrl: 'legacy-base',
    },
    {
      compatibilityVersion: 5,
      expectedAlias: 'probe-target',
      expectedBaseUrl: undefined,
    },
  ] as const)('resolves nitro aliases with compatibilityVersion $compatibilityVersion', async ({ compatibilityVersion, expectedAlias, expectedBaseUrl }) => {
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      ready: true,
      overrides: {
        future: {
          compatibilityVersion,
        },
        nitro: {
          alias: {
            '#probe/base-url': './probe-target',
          },
          typescript: {
            // eslint-disable-next-line @typescript-eslint/no-deprecated
            tsConfig: {
              compilerOptions: {
                // eslint-disable-next-line @typescript-eslint/no-deprecated
                baseUrl: 'legacy-base',
              },
            },
          },
        },
      },
    })

    const nitro = (nuxt as typeof nuxt & { _nitro?: Nitro })._nitro
    const compilerOptions = nitro?.options.typescript?.tsConfig?.compilerOptions ?? {}
    const aliasPath = compilerOptions.paths?.['#probe/base-url']?.[0]
    await nuxt.close()

    expect(aliasPath).toBe(resolve(nuxt.options.typesDir, expectedAlias))
    expect(Reflect.get(compilerOptions, 'baseUrl')).toBe(expectedBaseUrl)
  })

  it.each([
    ['global typescript.tsConfig compiler options', {}, true],
    ['typescript.serverTsConfig over the global tsConfig', { serverTsConfig: { compilerOptions: { noPropertyAccessFromIndexSignature: false } } }, false],
  ])('applies %s to the nitro tsconfig', async (_, typescript, expected) => {
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      ready: true,
      overrides: {
        typescript: { tsConfig: { compilerOptions: { noPropertyAccessFromIndexSignature: true } }, ...typescript },
      },
    })
    onTestFinished(() => nuxt.close())
    const compilerOptions = (nuxt as any)._nitro?.options.typescript?.tsConfig?.compilerOptions ?? {}
    expect(compilerOptions.noPropertyAccessFromIndexSignature).toBe(expected)
  })

  it('keeps typescript.serverTsConfig and nitro.typescript.tsConfig in sync', async () => {
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      ready: true,
      overrides: {
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        nitro: { typescript: { tsConfig: { compilerOptions: { noPropertyAccessFromIndexSignature: false } } } },
      },
    })
    expect(nuxt.options.typescript.serverTsConfig).toBe((nuxt.options.nitro as NitroConfig).typescript!.tsConfig)
    expect(nuxt.options.typescript.serverTsConfig?.compilerOptions?.noPropertyAccessFromIndexSignature).toBe(false)
    await nuxt.close()
  })
})

const pagesDetectionTests: [test: string, overrides: NuxtConfig, result: NuxtConfig['pages']][] = [
  ['pages dir', {}, { enabled: true }],
  ['pages dir empty', { dir: { pages: 'empty-dir' } }, { enabled: false }],
  ['user config', { pages: false }, { enabled: false }],
  ['user config', { pages: { enabled: false } }, { enabled: false }],
  ['user config', { pages: { enabled: true, pattern: '**/*{.vue}' } }, { enabled: true, pattern: '**/*{.vue}' }],
]

const pagesFixtureDir = withoutTrailingSlash(normalize(fileURLToPath(new URL('./pages-fixture', import.meta.url))))
describe('pages detection', () => {
  it.each(pagesDetectionTests)('%s `%s`', async (_, overrides, result) => {
    const nuxt = await loadNuxt({ cwd: pagesFixtureDir, overrides, ready: true })
    // @ts-expect-error should resolve to object?
    expect(nuxt.options.pages).toMatchObject(result)
    await nuxt.close()
  })

  it('generates layout types even when pages are disabled', async () => {
    const nuxt = await loadNuxt({ cwd: pagesFixtureDir, overrides: { pages: false }, ready: true })
    expect(nuxt.options.build.templates.some(t => t.filename === 'types/layouts.d.ts')).toBe(true)
    await nuxt.close()
  })
})
