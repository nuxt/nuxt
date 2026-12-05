import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { basename, dirname, extname, join, normalize, resolve } from 'pathe'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import type { NitroConfig } from 'nitro/types'

import { createHooks } from 'hookable'
import { createUnimport } from 'unimport'
import { resolveModulePath } from 'exsolve'
import { exec } from 'tinyexec'

import { getLegacyNitroAliases, getLegacyRuntimeConfigPath, getNitroPackageResolutions, getServerImportsPresets, resolveNitroLegacyOptions, scanLegacyScope, setupNitroCompat } from '../src/compat.ts'
import { getH3ImportsPreset, nuxtServerImportsPreset, v2ImportsPreset } from '../src/imports.ts'
import { nitroBuildDiagnostics } from '../src/diagnostics.ts'
import { migratedPlugins } from '../src/registrations.ts'
import { resolveNuxtOptions } from '../../nuxt/src/config/index.ts'
import { kServerApi } from '@nuxt/kit/internal'
import { H3 } from 'nitro/h3'
import { parseSync } from 'rolldown/utils'

vi.mock('rolldown/utils', async (importOriginal) => {
  const utils = await importOriginal<typeof import('rolldown/utils')>()
  return { ...utils, parseSync: vi.fn(utils.parseSync) }
})

vi.mock('exsolve', async (importOriginal) => {
  const exsolve = await importOriginal<typeof import('exsolve')>()
  return { ...exsolve, resolveModulePath: vi.fn(exsolve.resolveModulePath) }
})

/** An entry as `addServerHandler()` leaves it, having resolved the variant it registered. */
function declared<T extends object> (entry: T, api: string): any {
  return Object.defineProperty(entry, kServerApi, { value: api, configurable: true })
}

afterEach(() => {
  vi.restoreAllMocks()
})

function silence (code: keyof typeof nitroBuildDiagnostics) {
  return vi.spyOn(nitroBuildDiagnostics, code).mockImplementation(() => ({}) as any)
}

function compatPlugin (nitroConfig: NitroConfig): any {
  return (nitroConfig.rollupConfig!.plugins as any[])[0]
}

function createNuxt (options: Record<string, any> = {}) {
  const hooks = createHooks()
  return {
    _version: '5.0.0',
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
      ...options,
    },
  } as unknown as Nuxt
}

function createLateNitro (nitroConfig: NitroConfig) {
  return { options: { alias: {}, plugins: nitroConfig.plugins, handlers: nitroConfig.handlers }, hooks: createHooks() } as any
}

describe('getNitroPackageResolutions', () => {
  it('maps nitro subpaths to the copy this package resolved', () => {
    const resolutions = getNitroPackageResolutions()

    expect(resolutions['nitro/h3']).toMatch(/nitro/)
    expect(resolutions['nitro/cache']).toMatch(/nitro/)
    // builder-only entries must not become bundleable
    expect(resolutions['nitro/builder']).toBeUndefined()
    expect(resolutions['nitro/vite']).toBeUndefined()
  })
})

const legacyOptions = (nitroLegacy: NuxtConfig['nitroLegacy']) => resolveNuxtOptions({ nitroLegacy }).nitroLegacy

describe('resolveNitroLegacyOptions', () => {
  it('reads the resolved toggles', () => {
    const nuxt = createNuxt()
    nuxt._version = '5.0.0'
    nuxt.options.nitroLegacy = legacyOptions({ h3: false })
    expect(resolveNitroLegacyOptions(nuxt)).toBe(nuxt.options.nitroLegacy)
  })

  it.each<[unknown, Record<string, boolean>]>([
    [false, { imports: false, h3: false, specifiers: false, runtimeConfig: false, config: false }],
    [true, { imports: true, h3: true, specifiers: true, runtimeConfig: true, config: true }],
    [{ imports: false }, { imports: false, h3: true, specifiers: true, runtimeConfig: true, config: true }],
  ])('resolves `nitroLegacy: %j` on a Nuxt 4 host', (nitroLegacy, expected) => {
    const nuxt = createNuxt()
    nuxt._version = '4.0.0'
    ;(nuxt.options as { nitroLegacy: unknown }).nitroLegacy = nitroLegacy
    expect(resolveNitroLegacyOptions(nuxt)).toEqual(expected)
  })
})

describe('setupNitroCompat', () => {
  const legacyOff = legacyOptions(false)

  function createModuleDir (prefix: string, symlinked: boolean) {
    const root = mkdtempSync(join(tmpdir(), prefix))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const target = join(root, 'module')
    mkdirSync(target)
    if (!symlinked) {
      return target
    }
    const dir = join(root, 'linked-module')
    symlinkSync(realpathSync(target), dir, 'junction')
    return dir
  }

  it('keeps the nitro package out of the v2 scope', async () => {
    const report = silence('NUXT_B9003')
    const manifest = resolveModulePath('nitro/package.json', { from: import.meta.url })
    // nitro v3 dev routes import bare `h3`, which resolves to h3 v2 for them
    const nitroRoute = join(dirname(manifest), 'dist/runtime/internal/routes/scalar.mjs')
    expect(readFileSync(nitroRoute, 'utf8')).toContain(`from "h3"`)
    expect(scanLegacyScope([nitroRoute], []).size).toBe(1)

    const nitroConfig: NitroConfig = {
      handlers: [{ route: '/_scalar', handler: nitroRoute } as any],
    }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    expect(report).not.toHaveBeenCalled()
    const plugin = compatPlugin(nitroConfig)
    const context = { resolve: () => Promise.resolve(null) }
    await expect(plugin.resolveId.handler.call(context, 'h3', nitroRoute)).resolves.toBeUndefined()
  })

  it('wraps v2-tagged handlers and hides the compatibility tag', async () => {
    const nitroConfig: NitroConfig = {
      handlers: [
        declared({ route: '/v2', handler: '/modules/handler.ts' }, 'nitro2'),
        declared({ route: '/v3', handler: '/modules/v3.ts' }, 'nitro3'),
        { route: '/untagged', handler: '/modules/untagged.ts' },
      ],
    }

    silence('NUXT_B9004')
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    expect(nitroConfig.handlers![0]).toEqual({ route: '/v2', handler: '#nuxt-compat/handler-0' })
    expect(nitroConfig.handlers![1]).toEqual({ route: '/v3', handler: '/modules/v3.ts' })
    expect(nitroConfig.handlers![2]).toEqual({ route: '/untagged', handler: '/modules/untagged.ts' })

    const virtual = (nitroConfig.virtual!['#nuxt-compat/handler-0'] as () => string)()
    expect(virtual).toContain('wrapLegacyHandler')
    expect(virtual).toContain('/modules/handler.ts')
  })

  it('gives a v2 middleware handler without a route a v3 route', async () => {
    const nitroConfig: NitroConfig = {
      handlers: [declared({ handler: '/modules/middleware.ts' }, 'nitro2')],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    expect(nitroConfig.handlers![0]).toMatchObject({ route: '/**', middleware: true })
  })

  it('registers route-less portable and nitro v3 handlers as global middleware without reporting them', async () => {
    const report = silence('NUXT_B9002')
    const handlers = [
      declared({ handler: '/modules/cors.ts' }, 'nuxt'),
      declared({ handler: '/modules/xss.ts' }, 'nuxt'),
      declared({ handler: '/modules/v3.ts' }, 'nitro3'),
      declared({ route: '/api', handler: '/modules/api.ts' }, 'nuxt'),
    ]
    const nitroConfig: NitroConfig = { handlers }
    const registerLate = await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])
    await registerLate({ options: { handlers, devHandlers: [], plugins: [], virtual: {} }, hooks: createHooks() } as any)

    expect(handlers.slice(0, 3).every(h => h.route === '/**' && h.middleware === true)).toBe(true)
    expect(handlers[3]).toMatchObject({ route: '/api' })
    expect(handlers[3]).not.toHaveProperty('middleware')
    expect(report).not.toHaveBeenCalled()
  })

  it('reports route-less v2 handlers once for the whole build', async () => {
    const report = silence('NUXT_B9002')
    const nitroConfig: NitroConfig = {
      handlers: [
        declared({ handler: '/project/modules/a.ts' }, 'nitro2'),
        declared({ handler: '/project/node_modules/.pnpm/b@1.0.0/node_modules/b/dist/runtime/b.js' }, 'nitro2'),
      ],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 2, handlers: '`modules/a.ts`\n  - `b/dist/runtime/b.js`' })
  })

  it('does not report a route-less v2 handler that already declares middleware', async () => {
    const report = silence('NUXT_B9002')
    const nitroConfig: NitroConfig = {
      handlers: [declared({ handler: '/project/modules/middleware.ts', middleware: true }, 'nitro2')],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    expect(nitroConfig.handlers![0]).toMatchObject({ route: '/**', middleware: true })
    expect(report).not.toHaveBeenCalled()
  })

  it('reports only route-less handlers that do not declare middleware with `nitroLegacy.config`', async () => {
    const report = silence('NUXT_B9002')
    const nitroConfig: NitroConfig = {
      handlers: [
        { handler: '/project/server/plain.ts' } as any,
        { route: '', middleware: true, handler: '/project/server/guard.ts' } as any,
      ],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOptions(true), [])

    expect(nitroConfig.handlers).toMatchObject([{ route: '/**', middleware: true }, { route: '/**', middleware: true }])
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, handlers: '`server/plain.ts`' })
  })

  it('maps h3 v1 and nitro v2 specifiers for a declared v2 entry', async () => {
    const nitroConfig: NitroConfig = {
      handlers: [declared({ route: '/v2', handler: '/modules/handler.ts' }, 'nitro2')],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const context = { resolve: () => Promise.resolve(null) }
    await expect(plugin.resolveId.handler.call(context, 'h3', '/modules/handler.ts')).resolves.toMatch(/compat[\\/]h3-v1/)
    await expect(plugin.resolveId.handler.call(context, 'nitropack/runtime', '/modules/handler.ts')).resolves.toMatch(/compat[\\/]nitro-v2/)
    await expect(plugin.resolveId.handler.call(context, '#internal/nitro', '/modules/handler.ts')).resolves.toMatch(/compat[\\/]nitro-v2/)
    await expect(plugin.resolveId.handler.call(context, 'h3', '/other/handler.ts')).resolves.toBeUndefined()
    await expect(plugin.resolveId.handler.call(context, 'ofetch', '/modules/handler.ts')).resolves.toBeUndefined()
  })

  it('reports a deep nitro v2 import that only resolves into the compatibility barrel', async () => {
    const report = vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9010').mockImplementation(p => new Error(`${p.file} ${p.specifier}`) as any)
    const nitroConfig: NitroConfig = {
      handlers: [declared({ route: '/v2', handler: '/modules/handler.ts' }, 'nitro2')],
    }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const deep = 'nitropack/runtime/internal/error/utils'
    const aliased = { resolve: () => Promise.resolve({ id: `${getLegacyNitroAliases()['nitropack/runtime']}/internal/error/utils` }) }

    await expect(plugin.resolveId.handler.call(aliased, deep, '/project/server/error.ts')).rejects.toThrow(`server/error.ts ${deep}`)
    await expect(plugin.resolveId.handler.call({ resolve: () => Promise.resolve(null) }, '#internal/nitro/utils', '/project/server/error.ts')).rejects.toThrow('#internal/nitro/utils')
    await expect(plugin.resolveId.handler.call(aliased, deep, '/modules/handler.ts')).resolves.toMatch(/compat[\\/]nitro-v2\.\w+$/)
    await expect(plugin.resolveId.handler.call({ resolve: () => Promise.resolve({ id: '\0virtual' }) }, '#internal/nitro/virtual', '#nitro/virtual/plugins')).resolves.toEqual({ id: '\0virtual' })
    await expect(plugin.resolveId.handler.call(aliased, 'nitropack/runtime', '/project/server/error.ts')).resolves.toBeUndefined()
    expect(report).toHaveBeenCalledTimes(2)
  })

  it('registers its plugins once, on the rollup config, with nitroViteEnvironment', async () => {
    const nuxt = createNuxt({ experimental: { nitroViteEnvironment: true } })
    const nitroConfig: NitroConfig = { handlers: [] }
    await setupNitroCompat(nuxt, nitroConfig, legacyOff, [])

    expect(nuxt.options.vite.plugins ?? []).toEqual([])
    expect((nitroConfig.rollupConfig!.plugins as any[]).map(plugin => plugin.name)).toEqual(['nuxt:nitro-v2-compat', 'nuxt:nitro-resolve-fallback'])
  })

  it('resolves nitro and its implicit dependencies for an importer that cannot reach them', async () => {
    const nitroConfig: NitroConfig = { handlers: [] }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const resolvers = nitroConfig.rollupConfig!.plugins as any[]
    // Simulate repeated resolution probes returning a previously resolved ID.
    let cached: string | undefined
    const context = { resolve: () => Promise.resolve(cached ? { id: cached } : null) }
    const resolveId = async (source: string) => {
      for (const plugin of resolvers) {
        const filter = plugin.resolveId?.filter?.id
        if (filter && !filter.test(source)) { continue }
        const id = await plugin.resolveId?.handler?.call(context, source, '/project/.nuxt/paths.mjs')
        if (id) {
          cached = id
          return id
        }
      }
    }

    await expect(resolveId('nitro/runtime-config')).resolves.toMatch(/runtime-config/)
    await expect(resolveId('nitro/runtime-config')).resolves.toMatch(/runtime-config/)
    for (const [source, pkg] of [['nitro', 'nitro'], ['h3', 'h3'], ['h3/rules', 'h3'], ['srvx', 'srvx'], ['defu', 'defu'], ['consola', 'consola'], ['ofetch', 'ofetch'], ['crossws', 'crossws']]) {
      await expect(resolveId(source!), source).resolves.toMatch(new RegExp(`[\\\\/]${pkg}[\\\\/]`))
    }
    // builder-only nitro subpaths must not become bundleable
    await expect(resolveId('nitro/builder')).resolves.toBeUndefined()
    await expect(resolveId('nitro/vite')).resolves.toBeUndefined()
    await expect(resolveId('nitropack/runtime')).resolves.toBeUndefined()
    await expect(resolveId('h3x')).resolves.toBeUndefined()

    const fallback = resolvers.find(plugin => plugin.name === 'nuxt:nitro-resolve-fallback')
    expect(fallback.resolveId.order).toBe('post')
  })

  it('resolves nitro for a virtual importer', async () => {
    const nitroConfig: NitroConfig = { handlers: [] }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const resolvable = { resolve: () => Promise.resolve({ id: '/project/node_modules/hoisted-nitro.mjs' }) }

    for (const importer of ['#internal/nuxt/paths', '\0virtual:#internal/nuxt/paths']) {
      await expect(plugin.resolveId.handler.call(resolvable, 'nitro/runtime-config', importer)).resolves.toBe(getNitroPackageResolutions()['nitro/runtime-config'])
    }
    await expect(plugin.resolveId.handler.call(resolvable, 'nitro/builder', '#internal/nuxt/paths')).resolves.toBeUndefined()
  })

  it('rewrites specifiers in scoped source', async () => {
    const nitroConfig: NitroConfig = {
      imports: {},
      handlers: [declared({ route: '/v2', handler: '/modules/handler.ts' }, 'nitro2')],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [
      { from: 'nitro/storage', imports: ['useStorage'] },
      { from: 'nitro', imports: [{ name: 'definePlugin', as: 'defineNitroPlugin' }] },
    ])

    const barrel = nitroConfig.virtual!['#nuxt-compat/imports'] as string
    expect(barrel).toContain(`export * from '#imports'`)
    expect(barrel).toContain(`export { useStorage } from "nitro/storage"`)
    expect(barrel).toContain(`export { definePlugin as defineNitroPlugin } from "nitro"`)

    const plugin = compatPlugin(nitroConfig)
    const result = await plugin.transform.handler.call(null,
      `import { useRuntimeConfig } from '#imports'\nimport { getQuery } from 'h3'\nconst m = await import("nitropack/runtime")\n`,
      '/modules/handler.ts',
    )

    expect(result.code).toContain(`from '#nuxt-compat/imports'`)
    expect(result.code).toMatch(/from '[^']*compat[\\/]h3-v1/)
    expect(result.code).toMatch(/import\("[^"]*compat[\\/]nitro-v2/)
    await expect(plugin.transform.handler.call(null, `import { getQuery } from 'h3'`, '/other/handler.ts')).resolves.toBeUndefined()
  })

  it('keeps module-local imports of a tagged entry in scope', async () => {
    const nitroConfig: NitroConfig = {
      handlers: [declared({ route: '/v2', handler: '/modules/handler.ts' }, 'nitro2')],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const context = { resolve: () => Promise.resolve({ id: '/modules/utils.ts' }) }

    await plugin.resolveId.handler.call(context, './utils', '/modules/handler.ts')

    await expect(plugin.resolveId.handler.call(context, 'h3', '/modules/utils.ts')).resolves.toMatch(/compat[\\/]h3-v1/)
  })

  it('wins the legacy `useRuntimeConfig` binding whichever pass runs first', async () => {
    const nitroConfig: NitroConfig = {
      imports: {},
      handlers: [declared({ route: '/v2', handler: '/modules/handler.ts' }, 'nitro2')],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [
      { from: getLegacyRuntimeConfigPath(), imports: ['useRuntimeConfig'] },
    ])

    const plugin = compatPlugin(nitroConfig)
    const code = `export default defineEventHandler(event => useRuntimeConfig(event).public)`
    const ours = await plugin.transform.handler.call(null, code, '/modules/handler.ts')

    expect(ours.code).toMatch(/import \{[^}]*useRuntimeConfig[^}]*\} from ['"][^'"]*compat[\\/]runtime-config/)

    const nitroPass = createUnimport({ presets: [{ from: 'nitro/runtime-config', imports: ['useRuntimeConfig'] }] })
    await nitroPass.init()
    const after = await nitroPass.injectImports(ours.code, '/modules/handler.ts')

    expect(after.imports.map(i => i.name)).not.toContain('useRuntimeConfig')
    expect(after.code.toString()).not.toContain('nitro/runtime-config')

    // the reverse order cannot be repaired after the fact, which is why the plugin
    // declares `order`
    const nitroFirst = await nitroPass.injectImports(code, '/modules/handler.ts')
    const oursSecond = await plugin.transform.handler.call(null, nitroFirst.code.toString(), '/modules/handler.ts')
    expect(oursSecond?.code ?? nitroFirst.code.toString()).toContain('nitro/runtime-config')
  })

  it('leaves code that has migrated to nitro v3 alone', async () => {
    const nitroConfig: NitroConfig = {
      imports: {},
      handlers: [declared({ route: '/v2', handler: '/modules/handler.ts' }, 'nitro2')],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [{ from: getLegacyRuntimeConfigPath(), imports: ['useRuntimeConfig'] }])

    const plugin = compatPlugin(nitroConfig)
    const migrated = await plugin.transform.handler.call(null, [
      `import { defineHandler } from 'nitro/h3'`,
      `import { getQuery } from 'h3'`,
      `import '#imports'`,
      `export default defineHandler(event => useRuntimeConfig().public && getQuery(event))`,
    ].join('\n'), '/modules/handler.ts')

    expect(migrated.code).toContain(`'#nuxt-compat/imports'`)
    expect(migrated.code).toContain(`from 'h3'`)
    expect(migrated.code).not.toMatch(/compat[\\/]h3-v1/)
    expect(migrated.code).not.toMatch(/compat[\\/]runtime-config/)

    const notMigrated = await plugin.transform.handler.call(null, `import { getQuery } from 'h3'`, '/modules/other.ts')
    expect(notMigrated.code).toMatch(/compat[\\/]h3-v1/)
  })

  it('leaves code written against `nuxt/server` alone', async () => {
    const nitroConfig: NitroConfig = {
      imports: {},
      handlers: [{ route: '/portable', handler: '/modules/portable.ts' } as any],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [{ from: 'nitro/storage', imports: ['useStorage'] }])

    const plugin = compatPlugin(nitroConfig)
    const portable = await plugin.transform.handler.call(null, [
      `import { defineEventHandler, createError } from 'nuxt/server'`,
      `export default defineEventHandler(() => { throw createError({ status: 418 }) })`,
    ].join('\n'), '/modules/portable.ts')

    expect(portable?.code ?? '').not.toMatch(/compat[\\/]h3-v1/)
    expect(portable?.code ?? '').not.toContain('useStorage')
  })

  it('classifies migration from imports only, not from comments or strings', async () => {
    const nitroConfig: NitroConfig = {
      imports: {},
      handlers: [declared({ route: '/v2', handler: '/modules/handler.ts' }, 'nitro2')],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const result = await plugin.transform.handler.call(null, [
      `// TODO: migrate this to import from 'nitro/h3'`,
      `/** Replaces \`import x from 'nitro/app'\` */`,
      `const hint = "import from 'nitro' instead of h3"`,
      `import { defineEventHandler } from 'h3'`,
      `export default defineEventHandler(() => 'ok')`,
    ].join('\n'), '/modules/handler.ts')

    expect(result.code).toMatch(/import \{ defineEventHandler \} from '[^']*compat[\\/]h3-v1/)
    expect(result.code).toContain(`// TODO: migrate this to import from 'nitro/h3'`)
    expect(result.code).toContain(`const hint = "import from 'nitro' instead of h3"`)
  })

  it('does not rewrite specifiers inside comments or strings', async () => {
    const nitroConfig: NitroConfig = {
      handlers: [declared({ route: '/v2', handler: '/modules/handler.ts' }, 'nitro2')],
    }

    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const result = await plugin.transform.handler.call(null, [
      `// migrated from 'h3'`,
      `/* import { x } from 'nitropack/runtime' */`,
      `const hint = "import 'h3' directly"`,
      `import { getQuery } from 'h3'`,
    ].join('\n'), '/modules/handler.ts')

    expect(result.code).toContain(`// migrated from 'h3'`)
    expect(result.code).toContain(`/* import { x } from 'nitropack/runtime' */`)
    expect(result.code).toContain(`const hint = "import 'h3' directly"`)
    expect(result.code).toMatch(/import \{ getQuery \} from '[^']*compat[\\/]h3-v1/)
  })

  it('installs nothing when the scope holds no nitro v2 code', async () => {
    const nitroConfig: NitroConfig = { handlers: [{ route: '/portable', handler: '/modules/portable/handler.ts' } as any] }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])
    expect(nitroConfig.plugins).toEqual([])

    const plugin = compatPlugin(nitroConfig)
    const context = { resolve: () => Promise.resolve(null) }
    await expect(plugin.resolveId.handler.call(context, 'h3', '/modules/portable/handler.ts')).resolves.toBeUndefined()
    expect(nitroConfig.virtual!['#nuxt-compat/flags']).toBeTypeOf('function')
    expect((nitroConfig.virtual!['#nuxt-compat/flags'] as () => string)()).toContain('legacyCompat = false')
  })

  it.each([false, true])('installs the runtime plugin and reports the module once a scoped file imports h3 v1 (symlinked: %s)', async (symlinked) => {
    const report = silence('NUXT_B9003')
    const dir = createModuleDir('nitro-compat-module-', symlinked)
    writeFileSync(join(dir, 'handler.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => 'legacy')`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/legacy', handler: join(dir, 'handler.ts') } as any] }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [], [{ dir, name: 'legacy-module' }])

    expect(nitroConfig.plugins!.map(String)).toEqual([expect.stringMatching(/compat[\\/]event-plugin/), expect.stringMatching(/compat[\\/]hooks-plugin/)])
    expect((nitroConfig.virtual!['#nuxt-compat/flags'] as () => string)()).toContain('legacyCompat = true')
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`legacy-module` (imports `h3`)') })
  })

  it('reports server code from a dependency by its package name', async () => {
    const report = silence('NUXT_B9003')
    const root = mkdtempSync(join(tmpdir(), 'nitro-compat-dependency-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const dist = join(root, 'node_modules/.pnpm/@scope+utils@1.0.0/node_modules/@scope/utils/dist')
    mkdirSync(dist, { recursive: true })
    writeFileSync(join(dist, 'index.mjs'), `import { getQuery } from 'h3'\nexport const query = getQuery`)

    const nitroConfig: NitroConfig = { imports: { imports: [{ name: 'query', from: join(dist, 'index.mjs') }] } as any }
    await setupNitroCompat(createNuxt({ rootDir: root, srcDir: root }), nitroConfig, legacyOff, [])

    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ modules: '`@scope/utils` (imports `h3`)' })
  })

  it('leaves the app\'s own shared auto-import directory out of the v2 scope', async () => {
    const report = silence('NUXT_B9003')
    const root = mkdtempSync(join(tmpdir(), 'nitro-compat-shared-'))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    mkdirSync(join(root, 'shared/utils'), { recursive: true })
    writeFileSync(join(root, 'shared/utils/errors.ts'), `import { createError } from 'h3'\nexport const fail = () => createError({ status: 400 })`)

    const nitroConfig: NitroConfig = { imports: { dirs: [join(root, 'shared/utils')] } as any }
    const layers = [{ config: { rootDir: root, srcDir: root }, cwd: root }]
    await setupNitroCompat(createNuxt({ rootDir: root, srcDir: root, serverDir: join(root, 'server'), _layers: layers }), nitroConfig, legacyOff, [])

    expect(report).not.toHaveBeenCalled()
    expect((nitroConfig.virtual!['#nuxt-compat/flags'] as () => string)()).toContain('legacyCompat = false')
  })

  it('installs the hooks bridge with the layer, which no option gates', async () => {
    silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-hooks-'))
    writeFileSync(join(dir, 'plugin.ts'), `import { defineNitroPlugin } from 'nitropack/runtime'\nexport default defineNitroPlugin(() => {})`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/legacy', handler: join(dir, 'plugin.ts') } as any] }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    expect(nitroConfig.plugins!.map(String)).toContainEqual(expect.stringMatching(/compat[\\/]hooks-plugin/))
  })

  it('wraps the v2 plugins in scope where nitro imports them', async () => {
    silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-plugins-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const legacy = join(dir, 'legacy.ts')
    const migrated = join(dir, 'migrated.ts')
    writeFileSync(join(dir, 'handler.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => 'legacy')`)
    writeFileSync(legacy, `export default (nitroApp) => { nitroApp.hooks.callHook('legacy').catch(() => {}) }`)
    writeFileSync(migrated, `import { definePlugin } from 'nitro'\nexport default definePlugin(() => {})`)
    const declared = join(dir, 'declared.ts')
    writeFileSync(declared, `export default (nitroApp) => {}`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/legacy', handler: join(dir, 'handler.ts') } as any] }
    const nuxt = createNuxt({ rootDir: dir, nitro: { plugins: [legacy, migrated, declared] } })
    migratedPlugins(nuxt).add(declared)
    await setupNitroCompat(nuxt, nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const resolveId = (id: string) => plugin.resolveId.handler.call({ resolve: () => Promise.resolve({ id }) }, id, '#nitro/virtual/plugins')

    const wrapped = await resolveId(legacy)
    expect(wrapped).toBe(`\0nuxt-compat/plugin:${legacy}`)
    expect(plugin.load.handler(wrapped)).toContain(`import plugin from ${JSON.stringify(legacy)}`)
    expect(plugin.load.handler(wrapped)).toContain('export default wrapLegacyPlugin(plugin, "legacy.ts")')
    await expect(resolveId(migrated)).resolves.toBeUndefined()
    await expect(resolveId(declared)).resolves.toBeUndefined()
    await expect(resolveId('/elsewhere/plugin.ts')).resolves.toBeUndefined()
  })

  it('wraps a module virtual plugin by what its source imports', async () => {
    silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-virtual-plugins-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'handler.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => 'legacy')`)

    const nitroConfig: NitroConfig = {
      handlers: [{ route: '/legacy', handler: join(dir, 'handler.ts') } as any],
      virtual: {
        '#module/legacy-plugin': `export default (nitroApp) => {}`,
        '#module/migrated-plugin': `import { useNitroApp } from 'nitro/app'\nexport default () => { useNitroApp() }`,
      },
    }
    await setupNitroCompat(createNuxt({ nitro: { plugins: ['#module/legacy-plugin', '#module/migrated-plugin'] } }), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const resolveId = (id: string) => plugin.resolveId.handler.call({ resolve: () => Promise.resolve({ id }) }, id, '#nitro/virtual/plugins')

    await expect(resolveId('#module/legacy-plugin')).resolves.toBe('\0nuxt-compat/plugin:#module/legacy-plugin')
    await expect(resolveId('#module/migrated-plugin')).resolves.toBeUndefined()
  })

  it('does not count a variant the builder did not pick as v2 code', async () => {
    const report = silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-variants-'))
    mkdirSync(join(dir, 'runtime'), { recursive: true })
    const v2 = join(dir, 'runtime/handler.v2.ts')
    writeFileSync(v2, `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => 'v2')`)
    writeFileSync(join(dir, 'runtime/handler.v3.ts'), `import { defineHandler } from 'nitro/h3'\nexport default defineHandler(() => 'v3')`)

    const nitroConfig: NitroConfig = { handlers: [declared({ route: '/test', handler: join(dir, 'runtime/handler.v3.ts') }, 'nitro3')] }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [], [{ dir, name: 'variants-module' }], [v2])

    expect(nitroConfig.plugins).toEqual([])
    expect((nitroConfig.virtual!['#nuxt-compat/flags'] as () => string)()).toContain('legacyCompat = false')
    expect(report).not.toHaveBeenCalled()
  })

  it('scopes a handler registered through a server-only alias', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-alias-'))
    writeFileSync(join(dir, 'handler.ts'), `import { getQuery } from 'h3'\nexport default (event: any) => getQuery(event)`)

    const nitroConfig: NitroConfig = {
      alias: { '#aliased-module': dir },
      handlers: [{ route: '/aliased', handler: '#aliased-module/handler.ts' } as any],
    }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const context = { resolve: () => Promise.resolve(null) }
    await expect(plugin.resolveId.handler.call(context, 'h3', join(dir, 'handler.ts'))).resolves.toMatch(/compat[\\/]h3-v1/)
    expect(nitroConfig.plugins!.map(String)).toEqual([expect.stringMatching(/compat[\\/]event-plugin/), expect.stringMatching(/compat[\\/]hooks-plugin/)])
  })

  it('scopes and scans a virtual handler and a server template', async () => {
    const report = silence('NUXT_B9003')
    const nitroConfig: NitroConfig = {
      virtual: {
        '#virtual-module/handler': () => Promise.resolve(`import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => 'virtual')`),
        '#virtual-module/template': `export { useStorage } from 'nitropack/runtime'`,
        '#internal/nuxt/own': `import { createError } from 'h3'`,
      },
      handlers: [{ route: '/virtual', handler: '#virtual-module/handler' } as any],
    }
    const registerLateScope = await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const transformed = await plugin.transform.handler.call(null, `import { useStorage } from 'nitropack/runtime'`, '#virtual-module/template')
    expect(transformed.code).toMatch(/compat[\\/]nitro-v2/)
    expect(await plugin.transform.handler.call(null, `import { createError } from 'h3'`, '#internal/nuxt/own')).toBeUndefined()

    expect(nitroConfig.plugins!.map(String)).toEqual([expect.stringMatching(/compat[\\/]event-plugin/), expect.stringMatching(/compat[\\/]hooks-plugin/)])
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`#virtual-module/template` (imports `nitropack/runtime`)') })

    const nitro = createLateNitro(nitroConfig)
    registerLateScope(nitro)
    await nitro.hooks.callHook('build:before', nitro)

    expect(report.mock.calls[1]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`#virtual-module/handler` (imports `h3`)') })
  })

  it('reports a module again only for imports it has not been reported for', async () => {
    const report = silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-late-module-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'handler.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => 'legacy')`)
    writeFileSync(join(dir, 'middleware.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => {})`)
    writeFileSync(join(dir, 'plugin.ts'), `import { defineNitroPlugin } from 'nitropack/runtime'\nexport default defineNitroPlugin(() => {})`)

    const build = async (lateFile: string) => {
      report.mockClear()
      const nitroConfig: NitroConfig = {
        virtual: { '#late-module/entry': () => Promise.resolve(`import ${JSON.stringify(join(dir, lateFile))}`) },
        handlers: [
          { route: '/legacy', handler: join(dir, 'handler.ts') } as any,
          { route: '/late', handler: '#late-module/entry' } as any,
        ],
      }
      const registerLateScope = await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [], [{ dir, name: 'late-module' }])
      const nitro = createLateNitro(nitroConfig)
      registerLateScope(nitro)
      await nitro.hooks.callHook('build:before', nitro)
    }

    await build('middleware.ts')
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toEqual({ count: 1, modules: '`late-module` (imports `h3`)' })

    await build('plugin.ts')
    expect(report).toHaveBeenCalledTimes(2)
    expect(report.mock.calls[1]![0]).toEqual({ count: 1, modules: '`late-module` (imports `nitropack/runtime`)' })
  })

  it('does not wait on a virtual template that needs the nitro instance', async () => {
    silence('NUXT_B9003')
    let nitroReady: () => void
    const nitroExists = new Promise<void>((resolve) => { nitroReady = resolve })
    const nitroConfig: NitroConfig = {
      virtual: {
        '#virtual-module/late': async () => {
          await nitroExists
          return `import { useStorage } from 'nitropack/runtime'`
        },
      },
      handlers: [{ route: '/late', handler: '#virtual-module/late' } as any],
    }

    const registerLateScope = await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const nitro = createLateNitro(nitroConfig)
    registerLateScope(nitro)
    nitroReady!()
    await nitro.hooks.callHook('build:before', nitro)

    const plugin = compatPlugin(nitroConfig)
    const transformed = await plugin.transform.handler.call(null, `import { useStorage } from 'nitropack/runtime'`, '#virtual-module/late')
    expect(transformed.code).toMatch(/compat[\\/]nitro-v2/)
    expect(nitroConfig.plugins!.map(String)).toEqual([expect.stringMatching(/compat[\\/]event-plugin/), expect.stringMatching(/compat[\\/]hooks-plugin/)])
  })

  it('renders virtual templates after `nitro:init` hooks have returned', async () => {
    silence('NUXT_B9003')
    let pagesResolved!: () => void
    const pages = new Promise<void>((resolve) => { pagesResolved = resolve })
    const template = vi.fn(async () => {
      await pages
      return `import { useStorage } from 'nitropack/runtime'`
    })
    const nitroConfig: NitroConfig = {
      virtual: { '#virtual-module/pages': template },
      handlers: [{ route: '/pages', handler: '#virtual-module/pages' } as any],
    }
    const registerLateScope = await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const nitro = createLateNitro(nitroConfig)
    await registerLateScope(nitro)

    pagesResolved()
    await nitro.hooks.callHook('build:before', nitro)
    expect(template).toHaveBeenCalledTimes(1)
    const plugin = compatPlugin(nitroConfig)
    const transformed = await plugin.transform.handler.call(null, `import { useStorage } from 'nitropack/runtime'`, '#virtual-module/pages')
    expect(transformed.code).toMatch(/compat[\\/]nitro-v2/)
  })

  it('does not attribute app-side module files the server build never sees', async () => {
    const report = silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-app-side-'))
    mkdirSync(join(dir, 'dist/runtime/server'), { recursive: true })
    mkdirSync(join(dir, 'dist/runtime/app'), { recursive: true })
    writeFileSync(join(dir, 'dist/runtime/server/handler.ts'), `import { defineEventHandler } from 'nuxt/server'
export default defineEventHandler(() => 'ok')`)
    writeFileSync(join(dir, 'dist/runtime/app/composable.ts'), `import { setHeader } from 'h3'
export const useRule = (event: any) => setHeader(event, 'x-rule', 'noindex')`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/server', handler: join(dir, 'dist/runtime/server/handler.ts') } as any] }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [], [{ dir, name: 'app-side-module' }])

    expect(report).not.toHaveBeenCalled()
    expect(nitroConfig.plugins).toEqual([])
  })

  it.each([false, true])('attributes module files the server build reaches through an import (symlinked: %s)', async (symlinked) => {
    const report = silence('NUXT_B9003')
    const dir = createModuleDir('nitro-compat-reachable-', symlinked)
    mkdirSync(join(dir, 'dist/runtime/server'), { recursive: true })
    writeFileSync(join(dir, 'dist/runtime/server/handler.ts'), `import { useRule } from './rule'
export default () => useRule()`)
    writeFileSync(join(dir, 'dist/runtime/server/rule.ts'), `import { setHeader } from 'h3'
export const useRule = () => setHeader`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/server', handler: join(dir, 'dist/runtime/server/handler.ts') } as any] }
    await setupNitroCompat(createNuxt({ extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [], [{ dir, name: 'reachable-module' }])

    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`reachable-module` (imports `h3`)') })
  })

  it('parses each file once across the scan passes', async () => {
    silence('NUXT_B9003')
    const dir = createModuleDir('nitro-compat-parse-once-', false)
    mkdirSync(join(dir, 'dist/runtime/server'), { recursive: true })
    writeFileSync(join(dir, 'dist/runtime/server/handler.ts'), `import { useRule } from './rule'
export default () => useRule()`)
    writeFileSync(join(dir, 'dist/runtime/server/rule.ts'), `import { setHeader } from 'h3'
export const useRule = () => setHeader`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/server', handler: join(dir, 'dist/runtime/server/handler.ts') } as any] }
    const parses = vi.mocked(parseSync)
    parses.mockClear()
    const registerLateScope = await setupNitroCompat(createNuxt({ extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [], [{ dir, name: 'parse-once-module' }])
    registerLateScope(createLateNitro(nitroConfig))

    const parsed = parses.mock.calls.map(([filename]) => filename).filter(filename => filename.startsWith(dir))
    expect(parsed.sort()).toEqual([join(dir, 'dist/runtime/server/handler.ts'), join(dir, 'dist/runtime/server/rule.ts')])
  })

  it('does not parse the dependencies of user server code', async () => {
    const report = silence('NUXT_B9003')
    const rootDir = normalize(realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-dependency-'))))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const dependency = join(rootDir, 'node_modules/dependency')
    const module = join(rootDir, 'node_modules/legacy-module')
    mkdirSync(join(dependency, 'dist'), { recursive: true })
    mkdirSync(join(module, 'dist/runtime/server'), { recursive: true })
    mkdirSync(join(rootDir, 'lib'))
    mkdirSync(join(rootDir, 'server/api'), { recursive: true })
    writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name: 'dependency', type: 'module', exports: './dist/index.mjs' }))
    writeFileSync(join(dependency, 'dist/index.mjs'), `export { a } from './a.mjs'`)
    writeFileSync(join(dependency, 'dist/a.mjs'), `export const a = 1`)
    writeFileSync(join(module, 'package.json'), JSON.stringify({ name: 'legacy-module', type: 'module', exports: { './server': './dist/runtime/server/index.mjs' } }))
    const runtime = join(module, 'dist/runtime/server/index.mjs')
    writeFileSync(runtime, `import { getCookie } from 'h3'\nexport const legacy = getCookie`)
    const lib = join(rootDir, 'lib/session.ts')
    writeFileSync(lib, `import { legacy } from 'legacy-module/server'\nexport const session = legacy`)
    const handler = join(rootDir, 'server/api/hello.ts')
    writeFileSync(handler, `import { defineHandler } from 'h3'\nimport { a } from 'dependency'\nimport { session } from '../../lib/session'\nexport default defineHandler(() => [a, session])`)

    const parses = vi.mocked(parseSync)
    parses.mockClear()
    const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, { handlers: [] }, legacyOptions(true), [], [{ dir: module, name: 'legacy-module' }])

    const parsed = parses.mock.calls.map(([filename]) => filename).filter(filename => filename.startsWith(rootDir))
    expect(parsed.sort()).toEqual([lib, runtime, handler].sort())
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`legacy-module` (imports `h3`)') })
  })

  it('follows the code of a layer installed under node_modules', async () => {
    const report = silence('NUXT_B9003')
    const rootDir = normalize(realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-layer-'))))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const layer = join(rootDir, 'node_modules/.pnpm/layer@1.0.0/node_modules/layer')
    // a layer is registered under the `node_modules` path it was installed at
    const installed = join(rootDir, 'node_modules/layer')
    const dependency = join(layer, 'node_modules/dependency')
    const module = join(rootDir, 'node_modules/legacy-module')
    mkdirSync(join(dependency, 'dist'), { recursive: true })
    mkdirSync(join(module, 'dist/runtime/server'), { recursive: true })
    mkdirSync(join(layer, 'lib'))
    mkdirSync(join(layer, 'server/api'), { recursive: true })
    symlinkSync(layer, installed, 'junction')
    writeFileSync(join(dependency, 'package.json'), JSON.stringify({ name: 'dependency', type: 'module', exports: './dist/index.mjs' }))
    writeFileSync(join(dependency, 'dist/index.mjs'), `export const a = 1`)
    writeFileSync(join(module, 'package.json'), JSON.stringify({ name: 'legacy-module', type: 'module', exports: { './server': './dist/runtime/server/index.mjs' } }))
    const runtime = join(module, 'dist/runtime/server/index.mjs')
    writeFileSync(runtime, `import { getCookie } from 'h3'\nexport const legacy = getCookie`)
    const lib = join(layer, 'lib/session.ts')
    writeFileSync(lib, `import { legacy } from 'legacy-module/server'\nexport const session = legacy`)
    const handler = join(layer, 'server/api/hello.ts')
    writeFileSync(handler, `import { defineHandler } from 'h3'\nimport { a } from 'dependency'\nimport { session } from '../../lib/session'\nexport default defineHandler(() => [a, session])`)

    const parses = vi.mocked(parseSync)
    parses.mockClear()
    const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }, { config: { rootDir: installed, srcDir: installed }, cwd: installed }] })
    await setupNitroCompat(nuxt, { handlers: [] }, legacyOptions(true), [], [{ dir: module, name: 'legacy-module' }])

    const parsed = parses.mock.calls.map(([filename]) => normalize(realpathSync(filename))).filter(filename => filename.startsWith(rootDir))
    expect(parsed.sort()).toEqual([lib, runtime, handler].sort())
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`legacy-module` (imports `h3`)') })
  })

  it('follows the code of a module outside its runtime directories', async () => {
    const report = silence('NUXT_B9003')
    const rootDir = normalize(realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-module-code-'))))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const module = join(rootDir, 'node_modules/legacy-module')
    mkdirSync(join(module, 'dist/runtime/server'), { recursive: true })
    mkdirSync(join(module, 'dist/server/utils'), { recursive: true })
    mkdirSync(join(module, 'dist/server/api'), { recursive: true })
    writeFileSync(join(module, 'package.json'), JSON.stringify({ name: 'legacy-module', type: 'module', exports: { './server': './dist/runtime/server/index.mjs' } }))
    const runtime = join(module, 'dist/runtime/server/index.mjs')
    writeFileSync(runtime, `import { getCookie } from 'h3'\nexport const legacy = getCookie`)
    const helper = join(module, 'dist/server/utils/session.mjs')
    writeFileSync(helper, `export { legacy as session } from '../../runtime/server/index.mjs'`)
    const handler = join(module, 'dist/server/api/hello.mjs')
    writeFileSync(handler, `import { session } from '../utils/session.mjs'\nexport default () => session`)

    const parses = vi.mocked(parseSync)
    parses.mockClear()
    const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, { handlers: [{ route: '/hello', handler } as any] }, legacyOff, [], [{ dir: module, name: 'legacy-module' }])

    const parsed = parses.mock.calls.map(([filename]) => filename)
    expect(parsed.sort()).toEqual([runtime, helper, handler].sort())
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`legacy-module` (imports `h3`)') })
  })

  it('reads a project directory named like node_modules', async () => {
    const report = silence('NUXT_B9003')
    const rootDir = normalize(realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-project-modules-'))))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const module = join(rootDir, 'node_modules/legacy-module')
    mkdirSync(join(module, 'dist/runtime/server'), { recursive: true })
    mkdirSync(join(rootDir, 'lib/custom_node_modules'), { recursive: true })
    mkdirSync(join(rootDir, 'server/api'), { recursive: true })
    writeFileSync(join(module, 'package.json'), JSON.stringify({ name: 'legacy-module', type: 'module', exports: { './server': './dist/runtime/server/index.mjs' } }))
    const runtime = join(module, 'dist/runtime/server/index.mjs')
    writeFileSync(runtime, `import { getCookie } from 'h3'\nexport const legacy = getCookie`)
    const lib = join(rootDir, 'lib/custom_node_modules/session.ts')
    writeFileSync(lib, `export { legacy as session } from 'legacy-module/server'`)
    const handler = join(rootDir, 'server/api/hello.ts')
    writeFileSync(handler, `import { session } from '../../lib/custom_node_modules/session'\nexport default () => session`)

    const parses = vi.mocked(parseSync)
    parses.mockClear()
    const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, { handlers: [] }, legacyOptions(true), [], [{ dir: module, name: 'legacy-module' }])

    const parsed = parses.mock.calls.map(([filename]) => filename)
    expect(parsed.sort()).toEqual([runtime, handler, lib].sort())
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`legacy-module` (imports `h3`)') })
  })

  it('keeps the code of a package in the scope of its own directory', async () => {
    const report = silence('NUXT_B9003')
    const rootDir = normalize(realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-package-scope-'))))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const pkg = join(rootDir, 'node_modules/handler-package')
    mkdirSync(join(pkg, 'dist/custom_node_modules'), { recursive: true })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'handler-package', type: 'module' }))
    const helper = join(pkg, 'dist/custom_node_modules/helper.mjs')
    writeFileSync(helper, `import { getCookie } from 'h3'\nexport const helper = getCookie`)
    const handler = join(pkg, 'dist/entry.mjs')
    writeFileSync(handler, `import { helper } from './custom_node_modules/helper.mjs'\nexport default () => helper`)

    const parses = vi.mocked(parseSync)
    parses.mockClear()
    const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, { handlers: [{ route: '/entry', handler } as any] }, legacyOff, [])

    const parsed = parses.mock.calls.map(([filename]) => filename)
    expect(parsed.sort()).toEqual([handler, helper].sort())
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`handler-package` (imports `h3`)') })
  })

  it.each([false, true])('follows a handler package into a directory outside the entry (symlinked: %s)', async (symlinked) => {
    const report = silence('NUXT_B9003')
    const rootDir = normalize(realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-package-walk-'))))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const pkg = symlinked
      ? join(rootDir, 'node_modules/.pnpm/handler-package@1.0.0/node_modules/handler-package')
      : join(rootDir, 'node_modules/handler-package')
    const installed = join(rootDir, 'node_modules/handler-package')
    mkdirSync(join(pkg, 'dist/api'), { recursive: true })
    mkdirSync(join(pkg, 'dist/utils'), { recursive: true })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: 'handler-package', type: 'module' }))
    const legacy = join(pkg, 'dist/api/legacy.mjs')
    writeFileSync(legacy, `import { getCookie } from 'h3'\nexport const legacy = getCookie`)
    const bridge = join(pkg, 'dist/utils/bridge.mjs')
    writeFileSync(bridge, `export { legacy as bridge } from '../api/legacy.mjs'`)
    const handler = join(pkg, 'dist/api/entry.mjs')
    writeFileSync(handler, `import { bridge } from '../utils/bridge.mjs'\nexport default () => bridge`)
    if (symlinked) {
      symlinkSync(pkg, installed, 'junction')
    }

    const parses = vi.mocked(parseSync)
    parses.mockClear()
    const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, { handlers: [{ route: '/entry', handler: join(installed, 'dist/api/entry.mjs') } as any] }, legacyOff, [])

    const parsed = [...new Set(parses.mock.calls.map(([filename]) => normalize(realpathSync(filename))))]
    expect(parsed.sort()).toEqual([bridge, handler, legacy].sort())
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`handler-package` (imports `h3`)') })
  })

  it('reads the imports a file gained between scan passes', async () => {
    const report = silence('NUXT_B9003')
    const dir = createModuleDir('nitro-compat-parse-changed-', false)
    mkdirSync(join(dir, 'dist/runtime/server'), { recursive: true })
    const handler = join(dir, 'dist/runtime/server/handler.ts')
    writeFileSync(handler, `export default () => 'portable'`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/server', handler } as any] }
    const registerLateScope = await setupNitroCompat(createNuxt({ extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [], [{ dir, name: 'parse-changed-module' }])
    const legacyCompat = () => (nitroConfig.virtual!['#nuxt-compat/flags'] as () => string)()
    expect(report).not.toHaveBeenCalled()
    expect(legacyCompat()).toContain('legacyCompat = false')
    expect(nitroConfig.plugins).toEqual([])

    writeFileSync(handler, `import { getQuery } from 'h3'
export default getQuery`)
    registerLateScope(createLateNitro(nitroConfig))

    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toEqual({ count: 1, modules: '`parse-changed-module` (imports `h3`)' })
    expect(legacyCompat()).toContain('legacyCompat = true')
    expect(nitroConfig.plugins!.map(String)).toEqual([expect.stringMatching(/compat[\\/]event-plugin/), expect.stringMatching(/compat[\\/]hooks-plugin/)])
    const plugin = compatPlugin(nitroConfig)
    const transformed = await plugin.transform.handler.call(null, readFileSync(handler, 'utf8'), handler)
    expect(transformed.code).toMatch(/compat[\\/]h3-v1/)
  })

  describe('parses kept across Nuxt instances', () => {
    function createModule (prefix: string) {
      const dir = createModuleDir(prefix, false)
      mkdirSync(join(dir, 'runtime'), { recursive: true })
      const handler = join(dir, 'runtime/handler.ts')
      writeFileSync(handler, `import { getQuery } from 'h3'\nexport default getQuery`)
      return { dir, handler }
    }

    const compatPlugins = [expect.stringMatching(/compat[\\/]event-plugin/), expect.stringMatching(/compat[\\/]hooks-plugin/)]

    async function scan (modules: Array<{ dir: string, handler: string }>, options: Record<string, any> = {}) {
      silence('NUXT_B9003')
      const parses = vi.mocked(parseSync)
      parses.mockClear()
      const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], ...options })
      const nitroConfig: NitroConfig = { handlers: modules.map(({ handler }, i) => ({ route: `/module-${i}`, handler }) as any) }
      await setupNitroCompat(nuxt, nitroConfig, legacyOff, [], modules.map(({ dir }, i) => ({ dir, name: `module-${i}` })))
      const handlers = new Set(modules.map(({ handler }) => handler))
      return {
        nuxt,
        parsed: parses.mock.calls.filter(([filename]) => handlers.has(filename)).length,
        flags: (nitroConfig.virtual!['#nuxt-compat/flags'] as () => string)(),
        plugins: nitroConfig.plugins!.map(String),
      }
    }

    it('reuses the parses of the previous dev instance and drops those it did not make', async () => {
      const first = createModule('nitro-compat-generation-a-')
      const second = createModule('nitro-compat-generation-b-')

      const initial = await scan([first], { dev: true })
      expect(initial.parsed).toBe(1)
      await (initial.nuxt as any).callHook('close', initial.nuxt)
      // a restart scanning the same files
      const restart = await scan([first], { dev: true })
      expect(restart.parsed).toBe(0)
      expect(restart.flags).toContain('legacyCompat = true')
      expect(restart.plugins).toEqual(compatPlugins)
      // an instance that no longer scans the first module, and the one after it
      expect((await scan([second], { dev: true })).parsed).toBe(1)
      const secondRestart = await scan([second], { dev: true })
      expect(secondRestart.parsed).toBe(0)
      expect(secondRestart.flags).toContain('legacyCompat = true')
      expect(secondRestart.plugins).toEqual(compatPlugins)
      expect((await scan([first], { dev: true })).parsed).toBe(1)
    })

    it('drops the parses once a build closes', async () => {
      const module = createModule('nitro-compat-generation-build-')

      expect((await scan([module])).parsed).toBe(1)
      const { nuxt, parsed } = await scan([module])
      expect(parsed).toBe(0)
      await (nuxt as any).callHook('close', nuxt)
      expect((await scan([module])).parsed).toBe(1)
    })
  })

  it.each(['linked', 'real'])('attributes files of a symlinked module nested in another module to the nested module (registered: %s)', async (registered) => {
    const report = silence('NUXT_B9003')
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-nested-')))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const parent = join(root, 'parent')
    const child = join(parent, 'child')
    mkdirSync(join(child, 'dist/runtime/server'), { recursive: true })
    const linked = join(root, 'linked-child')
    symlinkSync(child, linked, 'junction')
    writeFileSync(join(child, 'dist/runtime/server/handler.ts'), `import { defineEventHandler } from 'h3'
import { useRule } from './rule'
export default defineEventHandler(() => useRule())`)
    writeFileSync(join(child, 'dist/runtime/server/rule.ts'), `import { setHeader } from 'h3/utils'
export const useRule = () => setHeader`)

    const handlerDir = registered === 'linked' ? linked : child
    const nitroConfig: NitroConfig = { handlers: [{ route: '/server', handler: join(handlerDir, 'dist/runtime/server/handler.ts') } as any] }
    await setupNitroCompat(createNuxt({ extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [], [{ dir: parent, name: 'parent-module' }, { dir: linked, name: 'child-module' }])

    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toEqual({ count: 1, modules: '`child-module` (imports `h3`, `h3/utils`)' })
  })

  it.each([
    ['outside any module', undefined, 'linking-module'],
    ['inside another module', 'owning-module', 'owning-module'],
  ])('attributes module files linked from %s to the module holding their real path, else the linking module', async (_, owner, expected) => {
    const report = silence('NUXT_B9003')
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-linked-out-')))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const linking = join(root, 'linking')
    const target = join(root, 'target')
    mkdirSync(join(target, 'dist/runtime/server'), { recursive: true })
    mkdirSync(join(linking, 'dist/runtime'), { recursive: true })
    symlinkSync(join(target, 'dist/runtime/server'), join(linking, 'dist/runtime/server'), 'junction')
    writeFileSync(join(target, 'dist/runtime/server/handler.ts'), `import { defineEventHandler } from 'h3'
import { useRule } from './rule'
export default defineEventHandler(() => useRule())`)
    writeFileSync(join(target, 'dist/runtime/server/rule.ts'), `import { setHeader } from 'h3/utils'
export const useRule = () => setHeader`)

    const modules = [{ dir: linking, name: 'linking-module' }, ...owner ? [{ dir: target, name: owner }] : []]
    const nitroConfig: NitroConfig = { handlers: [{ route: '/server', handler: join(linking, 'dist/runtime/server/handler.ts') } as any] }
    await setupNitroCompat(createNuxt({ extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [], modules)

    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toEqual({ count: 1, modules: `\`${expected}\` (imports \`h3\`, \`h3/utils\`)` })
  })

  it('does not report a v2 user server handler registered through a symlinked project directory', async () => {
    const report = silence('NUXT_B9003')
    silence('NUXT_B9005')
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-linked-user-')))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const project = join(root, 'project')
    mkdirSync(join(project, 'server/api'), { recursive: true })
    const rootDir = join(root, 'linked-project')
    symlinkSync(project, rootDir, 'junction')
    writeFileSync(join(project, 'server/api/legacy.ts'), `import { defineEventHandler } from 'h3'
export default defineEventHandler(() => 'legacy')`)

    const nitroConfig: NitroConfig = { handlers: [declared({ route: '/api/legacy', handler: join(rootDir, 'server/api/legacy.ts') }, 'nitro2')] }
    const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, nitroConfig, legacyOff, [], [])

    expect(report).not.toHaveBeenCalled()
  })

  it('does not follow or count type-only imports from a reached file', async () => {
    const report = silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-type-only-'))
    mkdirSync(join(dir, 'dist/runtime/server'), { recursive: true })
    mkdirSync(join(dir, 'dist/runtime/composables'), { recursive: true })
    writeFileSync(join(dir, 'dist/runtime/server/handler.ts'), `import { defineEventHandler } from 'nuxt/server'
import { helper } from './helpers'
export default defineEventHandler(() => helper())`)
    writeFileSync(join(dir, 'dist/runtime/server/helpers.ts'), `import type { RouterMethod } from 'h3'
import { type NitroApp, type NitroRuntimeHooks } from 'nitropack'
import type { ApiClient } from '../composables/api'
export type { NitroApp, NitroRuntimeHooks, RouterMethod, ApiClient }
export const helper = () => 'ok'`)
    writeFileSync(join(dir, 'dist/runtime/composables/api.ts'), `import { useNuxtApp } from '#imports'
export type ApiClient = ReturnType<typeof useNuxtApp>`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/server', handler: join(dir, 'dist/runtime/server/handler.ts') } as any] }
    await setupNitroCompat(createNuxt({ extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [], [{ dir, name: 'type-only-module' }])

    expect(report).not.toHaveBeenCalled()
    expect(nitroConfig.plugins).toEqual([])
  })

  it('does not count unreferenced files in a directory a module aliased', async () => {
    const report = silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-alias-dir-'))
    mkdirSync(join(dir, 'dist/runtime/server/services'), { recursive: true })
    writeFileSync(join(dir, 'dist/runtime/server/services/index.ts'), `import { getCookie } from 'nuxt/server'
export const client = getCookie`)
    writeFileSync(join(dir, 'dist/runtime/server/services/unused.ts'), `import { getCookie } from 'h3'
export const legacy = getCookie`)

    const nitroConfig: NitroConfig = { handlers: [], alias: { '#module/server': join(dir, 'dist/runtime/server/services') } }
    await setupNitroCompat(createNuxt({ extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [], [{ dir, name: 'alias-module' }])

    expect(report).not.toHaveBeenCalled()
  })

  it.each([false, true])('does not count an aliased module file the server build never imports (symlinked: %s)', async (symlinked) => {
    const report = silence('NUXT_B9003')
    const dir = createModuleDir('nitro-compat-alias-file-', symlinked)
    mkdirSync(join(dir, 'dist/runtime/server'), { recursive: true })
    mkdirSync(join(dir, 'dist/runtime/composables'), { recursive: true })
    writeFileSync(join(dir, 'dist/runtime/server/plugin.js'), `import { definePlugin } from 'nitro'
export default definePlugin(() => {})`)
    writeFileSync(join(dir, 'dist/runtime/composables/index.js'), `import { useNuxtApp } from '#imports'
export const useModule = () => useNuxtApp()`)

    const alias = { '#module': join(dir, 'dist/runtime/composables/index') }
    const nitroConfig: NitroConfig = { handlers: [], alias, plugins: [join(dir, 'dist/runtime/server/plugin.js')] }
    await setupNitroCompat(createNuxt({ alias, extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [], [{ dir, name: 'alias-module' }])

    expect(report).not.toHaveBeenCalled()
    expect(nitroConfig.plugins).toEqual([join(dir, 'dist/runtime/server/plugin.js')])
  })

  it('resolves user server imports through the server alias over the app alias', async () => {
    const report = silence('NUXT_B9003')
    const dir = createModuleDir('nitro-compat-server-alias-', false)
    const rootDir = join(dir, 'project')
    mkdirSync(join(dir, 'dist/runtime/composables'), { recursive: true })
    mkdirSync(join(rootDir, 'server/api'), { recursive: true })
    writeFileSync(join(dir, 'dist/runtime/composables/index.js'), `import { useNuxtApp } from '#imports'\nexport const useModule = () => useNuxtApp()`)
    writeFileSync(join(dir, 'dist/runtime/composables/server.js'), `import { getQuery } from 'nuxt/server'\nexport const useModule = getQuery`)
    writeFileSync(join(rootDir, 'server/api/test.ts'), `import { useModule } from '#module'\nexport default useModule`)

    const nitroConfig: NitroConfig = { handlers: [], alias: { '#module': join(dir, 'dist/runtime/composables/server') } }
    const nuxt = createNuxt({ alias: { '#module': join(dir, 'dist/runtime/composables/index') }, extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, nitroConfig, legacyOff, [], [{ dir, name: 'alias-module' }])

    expect(report).not.toHaveBeenCalled()
  })

  it.each([
    ['nitro3', false, false],
    ['nitro3', true, false],
    [undefined, false, true],
    [undefined, true, true],
  ] as const)('scopes the registrations of a module by its declared server API (server: %s, symlinked: %s)', async (server, symlinked, scoped) => {
    const report = silence('NUXT_B9003')
    const dir = createModuleDir('nitro-compat-declared-', symlinked)
    const rootDir = join(dir, 'project')
    mkdirSync(join(dir, 'composables'), { recursive: true })
    mkdirSync(join(rootDir, 'server/api'), { recursive: true })
    writeFileSync(join(dir, 'composables/index.js'), `import { useNuxtApp } from '#imports'\nexport const useModule = () => useNuxtApp()`)
    writeFileSync(join(dir, 'composables/shared.js'), `import { getQuery } from 'h3'\nexport const defineModuleConfig = getQuery`)
    writeFileSync(join(rootDir, 'server/api/test.ts'), `import { useModule } from '#module'\nexport default useModule`)

    const alias = { '#module': join(dir, 'composables/index') }
    const nitroConfig: NitroConfig = { handlers: [], alias, imports: { imports: [{ name: 'defineModuleConfig', from: join(dir, 'composables/shared') }] } }
    const nuxt = createNuxt({ alias, extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, nitroConfig, legacyOff, [], [{ dir: realpathSync(dir), name: 'declared-module', server }])

    if (scoped) {
      expect(report.mock.calls[0]![0]).toEqual({ count: 1, modules: '`declared-module` (imports `#imports`, `h3`)' })
    } else {
      expect(report).not.toHaveBeenCalled()
    }
  })

  it.each([false, true])('counts files in an aliased module directory that user server code imports (symlinked: %s)', async (symlinked) => {
    const report = silence('NUXT_B9003')
    const dir = createModuleDir('nitro-compat-alias-user-', symlinked)
    const rootDir = join(dir, 'project')
    mkdirSync(join(dir, 'dist/runtime/server/services'), { recursive: true })
    mkdirSync(join(rootDir, 'server/api'), { recursive: true })
    writeFileSync(join(dir, 'dist/runtime/server/services/legacy.ts'), `import { getCookie } from 'h3'
export const legacy = getCookie`)
    writeFileSync(join(rootDir, 'server/api/test.ts'), `import { legacy } from '#module/server/legacy'
export default legacy`)

    const nitroConfig: NitroConfig = { handlers: [], alias: { '#module/server': join(dir, 'dist/runtime/server/services') } }
    const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, nitroConfig, legacyOff, [], [{ dir, name: 'alias-module' }])

    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, modules: expect.stringContaining('`alias-module` (imports `h3`)') })
  })

  it('scopes a file alias linked from a migrated module by the module holding its real path', async () => {
    const report = silence('NUXT_B9003')
    silence('NUXT_B9005')
    const rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-linked-file-')))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const migrated = join(rootDir, 'modules/migrated')
    const legacy = join(rootDir, 'modules/legacy')
    mkdirSync(join(migrated, 'dist'), { recursive: true })
    mkdirSync(join(legacy, 'lib'), { recursive: true })
    mkdirSync(join(rootDir, 'server/api'), { recursive: true })
    writeFileSync(join(legacy, 'lib/query.ts'), `import { getQuery } from 'h3'\nexport const query = getQuery`)
    symlinkSync(join(legacy, 'lib/query.ts'), join(migrated, 'dist/query.ts'))
    writeFileSync(join(rootDir, 'server/api/test.ts'), `import { query } from '#query'\nexport default query`)

    const alias = { '#query': join(migrated, 'dist/query.ts') }
    const nitroConfig: NitroConfig = { handlers: [], alias }
    const nuxt = createNuxt({ alias, extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, nitroConfig, legacyOff, [], [{ dir: migrated, name: 'migrated-module', server: 'nitro3' }, { dir: legacy, name: 'legacy-module' }])

    expect(report.mock.calls[0]![0]).toEqual({ count: 1, modules: '`legacy-module` (imports `h3`)' })
  })

  it('does not scope the directory of a migrated module holding a link to a v2 handler', async () => {
    silence('NUXT_B9003')
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-linked-handler-')))
    onTestFinished(() => rmSync(root, { recursive: true, force: true }))
    const migrated = join(root, 'migrated')
    const legacy = join(root, 'legacy')
    mkdirSync(join(migrated, 'dist'), { recursive: true })
    mkdirSync(join(legacy, 'lib'), { recursive: true })
    writeFileSync(join(legacy, 'lib/handler.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => 'ok')`)
    symlinkSync(join(legacy, 'lib/handler.ts'), join(migrated, 'dist/handler.ts'))
    writeFileSync(join(migrated, 'dist/sibling.ts'), `import { getQuery } from 'h3'\nexport const query = getQuery`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/linked', handler: join(migrated, 'dist/handler.ts') } as any] }
    await setupNitroCompat(createNuxt({ extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [], [{ dir: migrated, name: 'migrated-module', server: 'nitro3' }, { dir: legacy, name: 'legacy-module' }])

    const plugin = compatPlugin(nitroConfig)
    const context = { resolve: () => Promise.resolve(null) }
    await expect(plugin.resolveId.handler.call(context, 'h3', join(legacy, 'lib/handler.ts'))).resolves.toMatch(/compat[\\/]h3-v1/)
    await expect(plugin.resolveId.handler.call(context, 'h3', join(migrated, 'dist/sibling.ts'))).resolves.toBeUndefined()
  })

  it.each([['nitro3', false], [undefined, true]] as const)('scopes an alias of a module nested in a v2 module directory by the nested module (server: %s)', async (server, scoped) => {
    const report = silence('NUXT_B9003')
    silence('NUXT_B9005')
    const rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-nested-alias-')))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const modules = join(rootDir, 'modules')
    mkdirSync(join(modules, 'nested/runtime/server'), { recursive: true })
    mkdirSync(join(rootDir, 'server/api'), { recursive: true })
    writeFileSync(join(modules, 'nested/runtime/server/query.ts'), `import { getQuery } from 'h3'
export const query = getQuery`)
    writeFileSync(join(rootDir, 'server/api/test.ts'), `import { query } from '#nested/server/query'
export default query`)

    const nitroConfig: NitroConfig = { handlers: [], alias: { '#nested/server': join(modules, 'nested/runtime/server') } }
    const nuxt = createNuxt({ extensions: ['.js', '.mjs', '.ts'], rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    await setupNitroCompat(nuxt, nitroConfig, legacyOff, [], [{ dir: modules, name: 'parent-module' }, { dir: join(modules, 'nested'), name: 'nested-module', server }])

    if (scoped) {
      expect(report.mock.calls[0]![0]).toEqual({ count: 1, modules: '`nested-module` (imports `h3`)' })
    } else {
      expect(report).not.toHaveBeenCalled()
      expect(nitroConfig.plugins).toEqual([])
    }
  })

  it('reports user server code that relies on Nitro v2 when `nitroLegacy` is off', async () => {
    const report = silence('NUXT_B9005')
    const rootDir = mkdtempSync(join(tmpdir(), 'nitro-compat-user-'))
    mkdirSync(join(rootDir, 'server/middleware'), { recursive: true })
    writeFileSync(join(rootDir, 'server/middleware/auth.ts'), `import { eventHandler } from 'h3'
export default eventHandler(event => event.node.req.headers)`)
    writeFileSync(join(rootDir, 'server/middleware/ok.ts'), `import { defineEventHandler } from 'nuxt/server'
import type { H3Event } from 'h3'
export default defineEventHandler((event: H3Event) => event.req.headers)`)

    const nuxt = createNuxt({ rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    const nitroConfig: NitroConfig = { handlers: [] }
    const registerLate = await setupNitroCompat(nuxt, nitroConfig, legacyOff, [])
    const nitro = { options: { handlers: [], plugins: [] }, hooks: createHooks() } as any
    registerLate(nitro)
    await nitro.hooks.callHook('build:before', nitro)

    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toEqual({ count: 1, files: '`server/middleware/auth.ts` (uses `event.node`)' })

    report.mockClear()
    const registerLateLegacy = await setupNitroCompat(nuxt, { handlers: [] }, legacyOptions(true), [])
    const legacyNitro = { options: { handlers: [], plugins: [] }, hooks: createHooks() } as any
    registerLateLegacy(legacyNitro)
    await legacyNitro.hooks.callHook('build:before', legacyNitro)
    expect(report).not.toHaveBeenCalled()
  })

  it('parses only user server files that name a legacy specifier when reporting Nitro v2 usage', async () => {
    const report = silence('NUXT_B9005')
    const rootDir = mkdtempSync(join(tmpdir(), 'nitro-compat-user-parse-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    mkdirSync(join(rootDir, 'server/api'), { recursive: true })
    mkdirSync(join(rootDir, 'server/utils'), { recursive: true })
    writeFileSync(join(rootDir, 'server/api/storage.ts'), `import { useStorage } from 'nitropack/runtime'\nexport default () => useStorage()`)
    writeFileSync(join(rootDir, 'server/api/headers.ts'), `export default (event: any) => event.node.req.headers`)
    writeFileSync(join(rootDir, 'server/utils/plain.ts'), `export const plain = 1`)

    const nuxt = createNuxt({ rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    const registerLate = await setupNitroCompat(nuxt, { handlers: [] }, legacyOff, [])
    const nitro = { options: { handlers: [], plugins: [] }, hooks: createHooks() } as any
    registerLate(nitro)
    const parses = vi.mocked(parseSync)
    parses.mockClear()
    await nitro.hooks.callHook('build:before', nitro)

    expect(parses.mock.calls.map(([filename]) => filename).filter(filename => filename.startsWith(rootDir))).toEqual([join(rootDir, 'server/api/storage.ts')])
    expect(report).toHaveBeenCalledTimes(1)
    const { count, files } = report.mock.calls[0]![0] as { count: number, files: string }
    expect(count).toBe(2)
    expect(files.split('\n  - ').sort()).toEqual(['`server/api/headers.ts` (uses `event.node`)', '`server/api/storage.ts` (uses `nitropack/runtime`)'])
  })

  it.each([
    ['1.15.11', 'off', legacyOff, 1],
    ['1.15.11', 'on for specifiers', legacyOptions({ h3: false }), 1],
    ['1.15.11', 'on', legacyOptions(true), 0],
    ['2.0.8', 'off', legacyOff, 0],
  ] as const)('reports user server code importing a project dependency on h3@%s when `nitroLegacy` is %s', async (version, _, legacy, calls) => {
    const report = silence('NUXT_B9009')
    const signals = silence('NUXT_B9005')
    const rootDir = realpathSync(mkdtempSync(join(tmpdir(), 'nitro-compat-h3-')))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    mkdirSync(join(rootDir, 'node_modules/h3'), { recursive: true })
    writeFileSync(join(rootDir, 'node_modules/h3/package.json'), JSON.stringify({ name: 'h3', version, exports: { '.': './index.mjs', './package.json': './package.json' } }))
    mkdirSync(join(rootDir, 'server/api'), { recursive: true })
    writeFileSync(join(rootDir, 'server/api/query.ts'), `import { defineEventHandler, getQuery } from 'h3'
export default defineEventHandler(event => getQuery(event))`)
    writeFileSync(join(rootDir, 'server/api/typed.ts'), `import type { H3Event } from 'h3'
import { defineEventHandler } from 'nuxt/server'
export default defineEventHandler((event: H3Event) => event.req.url)`)

    const nuxt = createNuxt({ rootDir, srcDir: rootDir, serverDir: join(rootDir, 'server'), buildDir: join(rootDir, '.nuxt'), _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }] })
    const registerLate = await setupNitroCompat(nuxt, { handlers: [] }, legacy, [])
    const nitro = { options: { handlers: [], plugins: [] }, hooks: createHooks() } as any
    registerLate(nitro)
    await nitro.hooks.callHook('build:before', nitro)

    expect(signals).not.toHaveBeenCalled()
    expect(report).toHaveBeenCalledTimes(calls)
    if (calls) {
      expect(report.mock.calls[0]![0]).toEqual({ count: 1, version, files: '`server/api/query.ts`' })
    }
  })

  it('treats a file importing a module virtual of nitro v3 code as migrated', async () => {
    const report = silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-virtual-gate-'))
    writeFileSync(join(dir, 'handler.ts'), `import { defineCachedHandler } from '#module-virtual/server-runtime'
import { createError } from 'h3'
export default defineCachedHandler(() => createError({ statusCode: 404 }))`)

    const nitroConfig: NitroConfig = {
      virtual: { '#module-virtual/server-runtime': `export { defineCachedHandler } from 'nitro/cache'` },
      handlers: [{ route: '/icon', handler: join(dir, 'handler.ts') } as any],
    }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    expect(report).not.toHaveBeenCalled()
    expect(nitroConfig.plugins).toEqual([])
  })

  it('gives an undeclared v2 handler without a route the v2 middleware semantics', async () => {
    const report = silence('NUXT_B9002')
    silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-unrouted-'))
    writeFileSync(join(dir, 'guard.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => {})`)
    writeFileSync(join(dir, 'portable.ts'), `import { defineEventHandler } from 'nuxt/server'\nexport default defineEventHandler(() => {})`)

    const nitroConfig: NitroConfig = { handlers: [{ handler: join(dir, 'guard.ts') } as any, { handler: join(dir, 'portable.ts') } as any] }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    expect(nitroConfig.handlers![0]).toMatchObject({ route: '/**', middleware: true })
    expect(nitroConfig.handlers![1]).not.toHaveProperty('route')
    expect(report).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])('gives an undeclared v2 handler registered without an extension the v2 middleware semantics (symlinked: %s)', async (symlinked) => {
    const report = silence('NUXT_B9002')
    silence('NUXT_B9003')
    const dir = createModuleDir('nitro-compat-extensionless-', symlinked)
    writeFileSync(join(dir, 'guard.js'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => {})`)

    const nitroConfig: NitroConfig = { handlers: [{ handler: join(dir, 'guard') } as any] }
    await setupNitroCompat(createNuxt({ extensions: ['.js', '.mjs', '.ts'] }), nitroConfig, legacyOff, [])

    expect(nitroConfig.handlers![0]).toMatchObject({ route: '/**', middleware: true })
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('reports removed nitro v2 options without `nitroLegacy`', async () => {
    const report = silence('NUXT_B9001')

    await setupNitroCompat(createNuxt({ nitro: { esbuild: { options: {} } } as any }), { handlers: [] }, legacyOff, [])

    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ keys: '`esbuild`', replacements: expect.stringContaining('`oxc`') })

    report.mockClear()
    // still read: by nitro v3 (`ignore`) or by Nuxt itself (`imports`)
    await setupNitroCompat(createNuxt({ nitro: { ignore: ['**/*.md'], imports: { autoImport: false } } }), { handlers: [] }, legacyOff, [])
    expect(report).not.toHaveBeenCalled()

    await setupNitroCompat(createNuxt(), { handlers: [] }, legacyOff, [])
    expect(report).not.toHaveBeenCalled()
  })

  it('widens routed v2 middleware to a wildcard, and leaves a routed handler exact', async () => {
    const report = silence('NUXT_B9004')
    silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-prefix-'))
    writeFileSync(join(dir, 'fonts.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => 'fonts')`)
    writeFileSync(join(dir, 'portable.ts'), `import { defineHandler } from 'nitro/h3'\nexport default defineHandler(() => 'portable')`)

    const nitroConfig: NitroConfig = {
      handlers: [
        declared({ route: '/_tagged', middleware: true, handler: join(dir, 'fonts.ts') }, 'nitro2'),
        { route: '/_untagged', middleware: true, handler: join(dir, 'fonts.ts') } as any,
        { route: '/_wildcard/**', middleware: true, handler: join(dir, 'fonts.ts') } as any,
        declared({ route: '/_routed', handler: join(dir, 'fonts.ts') }, 'nitro2'),
        declared({ route: '/_migrated', middleware: true, handler: join(dir, 'portable.ts') }, 'nitro3'),
        { route: '/api/user', middleware: true, handler: '/project/server/api/user.ts' } as any,
      ],
    }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOptions(true), [])

    expect(nitroConfig.handlers![0]).toMatchObject({ route: '/_tagged/**' })
    expect(nitroConfig.handlers![1]).toMatchObject({ route: '/_untagged/**' })
    expect(nitroConfig.handlers![2]).toMatchObject({ route: '/_wildcard/**' })
    expect(nitroConfig.handlers![3]).toMatchObject({ route: '/_routed' })
    expect(nitroConfig.handlers![4]).toMatchObject({ route: '/_migrated' })
    expect(nitroConfig.handlers![5]).toMatchObject({ route: '/api/user' })
    expect(report.mock.calls.flat()).toEqual([
      expect.objectContaining({ handlers: expect.stringContaining('`/_tagged` as `/_tagged/**`') }),
      expect.objectContaining({ handlers: expect.stringContaining('`/_untagged` as `/_untagged/**`') }),
    ])

    // the wrapper strips the base the middleware was mounted at, as h3 v1 did
    expect(nitroConfig.handlers![0]).toMatchObject({ handler: '#nuxt-compat/handler-0' })
    expect((nitroConfig.virtual!['#nuxt-compat/handler-0'] as () => string)()).toContain('wrapLegacyHandler(_handler, "/_tagged")')

    // an undeclared handler the scan finds is wrapped for its base too
    const lateVirtual = nitroConfig.handlers![1]!.handler as string
    expect(lateVirtual.startsWith('#nuxt-compat/handler-')).toBe(true)
    expect((nitroConfig.virtual![lateVirtual] as () => string)()).toContain('wrapLegacyHandler(_handler, "/_untagged")')
  })

  it('mounts an untagged dev handler with v2 route semantics and wraps it', async () => {
    silence('NUXT_B9002')
    const report = silence('NUXT_B9004')
    const devServerHandlers = [
      { route: '/_module', middleware: true, handler: () => 'dev' },
      { route: '/_module-wildcard/**', middleware: true, handler: () => 'dev' },
      declared({ route: '/_module-migrated', middleware: true, handler: () => 'dev' }, 'nitro3'),
      { handler: () => 'dev' },
    ]
    const untouched = devServerHandlers.map(entry => entry.handler)
    const nitroConfig: NitroConfig = { handlers: [] }
    await setupNitroCompat(createNuxt({ devServerHandlers }), nitroConfig, legacyOff, [])

    expect(devServerHandlers[0]).toMatchObject({ route: '/_module/**' })
    expect(devServerHandlers[1]).toMatchObject({ route: '/_module-wildcard/**' })
    expect(devServerHandlers[2]).toMatchObject({ route: '/_module-migrated' })
    expect(devServerHandlers[3]).toMatchObject({ route: '/**', middleware: true })
    expect(report.mock.calls.flat()).toEqual([
      expect.objectContaining({ count: 1, handlers: '`/_module` as `/_module/**`' }),
    ])
    // wrapped in place, so the registered handler is no longer the function the module passed
    expect(devServerHandlers[0]!.handler).not.toBe(untouched[0])
    expect(devServerHandlers[3]!.handler).not.toBe(untouched[3])
    expect(devServerHandlers[2]!.handler).toBe(untouched[2])
  })

  it('wraps dev handlers without loading the nitro runtime stubs', async () => {
    const wrapper = pathToFileURL(fileURLToPath(new URL('../src/runtime/compat/legacy-handler.ts', import.meta.url))).href
    const { stdout, stderr } = await exec(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(wrapper)})`], {
      nodeOptions: { env: { ...process.env, NODE_ENV: 'development', TEST: '' } },
    })
    expect(stdout + stderr).not.toContain('Nitro runtime imports')
  })

  it('mounts a routed v2 dev handler on its route and every path below it', async () => {
    const report = silence('NUXT_B9004')
    const respond = (name: string) => (event: any) => `${name} ${event.path}`
    const devServerHandlers: any[] = [
      declared({ route: '/_tagged', handler: respond('tagged') }, 'nitro2'),
      { route: '/_untagged', handler: respond('untagged') },
      { route: '/_wildcard/**', handler: respond('wildcard') },
      { route: '/_skipped', handler: () => undefined },
      declared({ route: '/_migrated', handler: respond('migrated') }, 'nuxt'),
    ]
    await setupNitroCompat(createNuxt({ devServerHandlers }), { handlers: [] }, legacyOff, [])
    expect(report).not.toHaveBeenCalled()

    const app = new H3()
    for (const entry of devServerHandlers) {
      if (entry.middleware) {
        app.use(entry.route, entry.handler)
      } else {
        app.on('', entry.route, entry.handler)
      }
    }
    app.all('/**', () => 'fallback')
    const fetchText = async (path: string) => (await app.fetch(new Request(`http://nuxt${path}`))).text()

    expect(await fetchText('/_tagged')).toBe('tagged /')
    expect(await fetchText('/_tagged/deep')).toBe('tagged /deep')
    expect(await fetchText('/_untagged/deep')).toBe('untagged /deep')
    expect(await fetchText('/_wildcard')).toBe('wildcard /')
    expect(await fetchText('/_wildcard/deep')).toBe('wildcard /deep')
    expect(await fetchText('/_skipped/deep')).toBe('fallback')
    expect(await fetchText('/_migrated')).toBe('migrated /_migrated')
    expect(await fetchText('/_migrated/deep')).toBe('fallback')
  })

  it('mounts v2 middleware on `/` for every path', async () => {
    const report = silence('NUXT_B9004')
    silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-root-'))
    writeFileSync(join(dir, 'guard.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => {})`)
    writeFileSync(join(dir, 'untagged.ts'), `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => {})`)

    const nitroConfig: NitroConfig = {
      handlers: [
        declared({ route: '/', middleware: true, handler: join(dir, 'guard.ts') }, 'nitro2'),
        { route: '/', middleware: true, handler: join(dir, 'untagged.ts') } as any,
      ],
    }
    const devServerHandlers: any[] = [
      { route: '/', handler: (event: any) => `dev ${event.path}` },
      { route: '/', middleware: true, handler: (event: any) => `dev middleware ${event.path}` },
    ]
    await setupNitroCompat(createNuxt({ devServerHandlers }), nitroConfig, legacyOptions(true), [])

    expect(nitroConfig.handlers![0]).toMatchObject({ route: '/**', middleware: true })
    expect(nitroConfig.handlers![1]).toMatchObject({ route: '/**', middleware: true })
    expect((nitroConfig.virtual![nitroConfig.handlers![0]!.handler] as () => string)()).toContain('wrapLegacyHandler(_handler)')
    expect((nitroConfig.virtual![nitroConfig.handlers![1]!.handler] as () => string)()).toContain('wrapLegacyHandler(_handler)')
    expect(devServerHandlers[0]).toMatchObject({ route: '/**', middleware: true })
    expect(devServerHandlers[1]).toMatchObject({ route: '/**', middleware: true })
    expect(report.mock.calls.flat()).toEqual([
      { count: 2, handlers: '`/` as `/**`\n  - `/` as `/**`' },
      { count: 1, handlers: '`/` as `/**`' },
    ])

    const app = new H3()
    app.use(devServerHandlers[0].route, devServerHandlers[0].handler)
    expect(await (await app.fetch(new Request('http://nuxt/deep/path'))).text()).toBe('dev /deep/path')
  })

  it('absorbs handlers pushed straight into `nitro.options` after `nitro:config`', async () => {
    const report = silence('NUXT_B9003')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-late-'))
    const late = join(dir, 'handler.ts')
    writeFileSync(late, `import { getQuery } from 'h3'\nexport default (event: any) => getQuery(event)`)

    const nitroConfig: NitroConfig = { handlers: [] }
    const registerLateScope = await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const plugin = compatPlugin(nitroConfig)
    const context = { resolve: () => Promise.resolve(null) }
    await expect(plugin.resolveId.handler.call(context, 'h3', late)).resolves.toBeUndefined()
    expect(nitroConfig.plugins).toEqual([])

    const options = {
      handlers: [
        { route: '/late', handler: late },
        declared({ route: '/v3', handler: '/modules/v3/handler.ts' }, 'nitro3'),
        { route: '/user', handler: '/project/server/api/test.ts' },
      ],
      plugins: [],
    }
    registerLateScope({ options, hooks: createHooks() } as any)

    await expect(plugin.resolveId.handler.call(context, 'h3', late)).resolves.toMatch(/compat[\\/]h3-v1/)
    await expect(plugin.resolveId.handler.call(context, 'h3', join(dir, 'utils.ts'))).resolves.toMatch(/compat[\\/]h3-v1/)
    await expect(plugin.resolveId.handler.call(context, 'h3', '/modules/v3/handler.ts')).resolves.toBeUndefined()
    await expect(plugin.resolveId.handler.call(context, 'h3', '/project/server/api/test.ts')).resolves.toBeUndefined()
    expect(options.plugins.map(String)).toEqual([expect.stringMatching(/compat[\\/]event-plugin/), expect.stringMatching(/compat[\\/]hooks-plugin/)])
    expect(report).toHaveBeenCalledTimes(1)
  })

  it('gives a routeless v2 middleware handler pushed in late a v3 route', async () => {
    silence('NUXT_B9003')
    const report = silence('NUXT_B9002')
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-late-middleware-'))
    const late = join(dir, 'guard.ts')
    writeFileSync(late, `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => {})`)
    const plain = join(dir, 'plain.ts')
    writeFileSync(plain, `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => {})`)

    const nitroConfig: NitroConfig = { handlers: [] }
    const registerLateScope = await setupNitroCompat(createNuxt(), nitroConfig, legacyOff, [])

    const options = { handlers: [{ middleware: true, handler: late }, { handler: plain }], plugins: [] }
    registerLateScope({ options, hooks: createHooks() } as any)

    expect(options.handlers[0]).toMatchObject({ route: '/**', middleware: true })
    expect(options.handlers[1]).toMatchObject({ route: '/**', middleware: true })
    expect(report).toHaveBeenCalledTimes(1)
    expect(report.mock.calls[0]![0]).toMatchObject({ count: 1, handlers: expect.stringContaining('plain.ts') })
  })

  it('scopes userland server directories when `nitroLegacy` is enabled', async () => {
    const nitroConfig: NitroConfig = { handlers: [] }
    await setupNitroCompat(createNuxt(), nitroConfig, legacyOptions(true), [])

    const plugin = compatPlugin(nitroConfig)
    const context = { resolve: () => Promise.resolve(null) }

    await expect(plugin.resolveId.handler.call(context, 'h3', '/project/server/api/test.ts')).resolves.toMatch(/compat[\\/]h3-v1/)
    await expect(plugin.resolveId.handler.call(context, 'h3', '/project/app/app.vue')).resolves.toBeUndefined()
    expect(nitroConfig.plugins!.map(String)).toEqual([
      expect.stringMatching(/compat[\\/]event-plugin/),
      expect.stringMatching(/compat[\\/]hooks-plugin/),
    ])
  })

  it.for([
    [4, true, true],
    [4, false, false],
    [5, true, false],
  ] as const)('sends the Nitro v2 response headers on a Nuxt %i host with `nitroLegacy.config: %s`: %s', async ([major, config, expected]) => {
    const nuxt = createNuxt()
    nuxt._version = `${major}.0.0`
    const nitroConfig: NitroConfig = { handlers: [] }
    await setupNitroCompat(nuxt, nitroConfig, legacyOptions({ config }), [])

    expect((nitroConfig.virtual!['#nuxt-compat/flags'] as () => string)()).toContain(`legacyResponseHeaders = ${expected}`)
    expect((nitroConfig.plugins as string[]).some(plugin => /compat[\\/]cache-control-plugin/.test(plugin))).toBe(expected)
  })

  describe('server aliases of `h3`', () => {
    function createH3V1 (installName = 'h3') {
      const root = mkdtempSync(join(tmpdir(), 'nitro-compat-h3-alias-'))
      onTestFinished(() => rmSync(root, { recursive: true, force: true }))
      const dir = join(root, 'node_modules', installName)
      mkdirSync(join(dir, 'dist'), { recursive: true })
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'h3', version: '1.15.11', exports: { './package.json': './package.json', '.': { import: './dist/index.mjs', require: './dist/index.cjs' } } }))
      writeFileSync(join(dir, 'dist/index.cjs'), '')
      writeFileSync(join(dir, 'dist/index.mjs'), '')
      return dir
    }

    it('removes the ones that lead into h3 v1 with `nitroLegacy.h3`, and says where they were set', async () => {
      const h3V1 = createH3V1()
      const h3V2 = resolveModulePath('h3', { from: import.meta.url })
      const report = silence('NUXT_B9015')
      const nuxt = createNuxt({ nitro: { alias: { 'h3/utils': 'h3/dist/index.cjs' } } })
      const nitroConfig: NitroConfig = {
        alias: {
          'h3': '#h3-v1',
          '#h3-v1': h3V1,
          'h3/utils': 'h3/dist/index.cjs',
          '#module/h3': 'h3',
          '#module/h3-v2': h3V2,
        },
      }
      await setupNitroCompat(nuxt, nitroConfig, legacyOptions({ h3: true }), [])

      expect(nitroConfig.alias).toEqual({ '#h3-v1': h3V1, '#module/h3': 'h3', '#module/h3-v2': h3V2 })
      expect(report).toHaveBeenCalledTimes(1)
      expect(report).toHaveBeenCalledWith({
        count: 2,
        aliases: '`h3` to `h3@1.15.11`, set in a `nitro:config` hook\n  - `h3/utils` to `h3@1.15.11`, set in `nitro.alias`',
      })
    })

    it('removes the ones that lead into h3 v1 installed under another name', async () => {
      const h3V1 = createH3V1('h3-v1')
      const rootDir = join(h3V1, '../..')
      const report = silence('NUXT_B9015')
      const nitroConfig: NitroConfig = { alias: { 'h3': 'h3-v1', 'h3/utils': join(h3V1, 'dist/index.cjs') } }
      await setupNitroCompat(createNuxt({ rootDir }), nitroConfig, legacyOptions({ h3: true }), [])

      expect(nitroConfig.alias).toEqual({})
      expect(report).toHaveBeenCalledWith({
        count: 2,
        aliases: '`h3` to `h3@1.15.11`, set in a `nitro:config` hook\n  - `h3/utils` to `h3@1.15.11`, set in a `nitro:config` hook',
      })
    })

    it('keeps an alias of `h3` to h3 v2, or with `nitroLegacy.h3` off', async () => {
      const h3V1 = join(createH3V1(), 'dist/index.cjs')
      const h3V2 = resolveModulePath('h3', { from: import.meta.url })
      const report = silence('NUXT_B9015')

      const kept: NitroConfig = { alias: { h3: h3V2 } }
      await setupNitroCompat(createNuxt(), kept, legacyOptions(true), [])
      expect(kept.alias).toEqual({ h3: h3V2 })

      const off: NitroConfig = { alias: { h3: h3V1 } }
      await setupNitroCompat(createNuxt(), off, legacyOptions({ h3: false }), [])
      expect(off.alias).toEqual({ h3: h3V1 })
      expect(report).not.toHaveBeenCalled()
    })
  })

  it('does not resolve a module virtual through an alias to a file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-virtual-file-alias-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'meta.mjs'), '')

    const nitroConfig: NitroConfig = { virtual: { '#meta/nitro': '' } }
    await setupNitroCompat(createNuxt({ alias: { '#meta': join(dir, 'meta.mjs') } }), nitroConfig, legacyOff, [])

    expect(nitroConfig.plugins).toEqual([])
  })

  it('skips an import of nitro v2 code that resolves through a file', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-file-alias-subpath-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    silence('NUXT_B9003')
    writeFileSync(join(dir, 'meta.mjs'), '')
    writeFileSync(join(dir, 'handler.ts'), `import { getQuery } from 'h3'\nimport '#meta/other'\nexport default getQuery`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/meta', handler: join(dir, 'handler.ts') } as any] }
    await setupNitroCompat(createNuxt({ extensions: ['.ts'], alias: { '#meta': join(dir, 'meta.mjs') } }), nitroConfig, legacyOff, [])

    expect(nitroConfig.plugins!.map(String)).toEqual([expect.stringMatching(/compat[\\/]event-plugin/), expect.stringMatching(/compat[\\/]hooks-plugin/)])
  })

  it('does not walk server code imports when the scan finds no nitro v2 code', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-no-walk-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'util.ts'), `export const ok = () => 'ok'`)
    writeFileSync(join(dir, 'handler.ts'), `import { ok } from './util.ts'\nexport default ok`)

    const nitroConfig: NitroConfig = { handlers: [{ route: '/ok', handler: join(dir, 'handler.ts') } as any] }
    const resolves = vi.mocked(resolveModulePath)
    resolves.mockClear()
    await setupNitroCompat(createNuxt({ extensions: ['.ts'] }), nitroConfig, legacyOff, [])

    expect(nitroConfig.plugins).toEqual([])
    expect(resolves.mock.calls.map(([specifier]) => String(specifier))).not.toContain(join(dir, 'util.ts'))
  })

  it('follows a module virtual rather than a file its id would alias to', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-virtual-dir-alias-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'handler.ts'), `import '#meta/nitro'`)
    writeFileSync(join(dir, 'nitro.ts'), `import 'h3'`)

    const nitroConfig: NitroConfig = {
      virtual: { '#meta/nitro': '' },
      handlers: [{ route: '/meta', handler: join(dir, 'handler.ts') } as any],
    }
    await setupNitroCompat(createNuxt({ extensions: ['.ts'], alias: { '#meta': dir } }), nitroConfig, legacyOff, [])

    expect(nitroConfig.plugins).toEqual([])
  })

  it('wraps a v2 module virtual by its id rather than a file its id would alias to', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-virtual-handler-alias-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    writeFileSync(join(dir, 'nitro.ts'), '')

    const nitroConfig: NitroConfig = {
      virtual: { '#meta/nitro': `import { defineEventHandler } from 'h3'\nexport default defineEventHandler(() => 'meta')` },
      handlers: [
        { route: '/meta', middleware: true, handler: '#meta/nitro' } as any,
        declared({ route: '/tagged', middleware: true, handler: '#meta/nitro' }, 'nitro2'),
      ],
    }
    await setupNitroCompat(createNuxt({ extensions: ['.ts'], alias: { '#meta': dir } }), nitroConfig, legacyOff, [])

    for (const entry of nitroConfig.handlers!) {
      const wrapper = (nitroConfig.virtual![entry.handler as string] as () => string)()
      expect(wrapper).toContain('import _handler from "#meta/nitro"')
    }
  })
})

describe('scanLegacyScope', () => {
  function scoped (files: Record<string, string>) {
    const dir = mkdtempSync(join(tmpdir(), 'nitro-compat-scan-'))
    for (const name in files) {
      mkdirSync(dirname(join(dir, name)), { recursive: true })
      writeFileSync(join(dir, name), files[name]!)
    }
    return dir + '/'
  }

  it('is false for a module written against `nuxt/server`', () => {
    const dir = scoped({
      'handler.ts': `import { defineEventHandler } from 'nuxt/server'\nexport default defineEventHandler(() => 'ok')`,
      'util.ts': `export const helper = () => 1`,
    })
    expect(scanLegacyScope([], [dir]).size).toBe(0)
  })

  it('is true once any scoped file imports an h3 v1 or nitropack specifier', () => {
    const dir = scoped({
      'handler.ts': `import { defineEventHandler } from 'nuxt/server'\nexport default defineEventHandler(() => 'ok')`,
      'nested/legacy.ts': `import { createError } from 'h3'\nexport const fail = () => createError({ statusCode: 418 })`,
    })
    expect([...scanLegacyScope([], [dir])]).toEqual([[join(dir, 'nested/legacy.ts'), ['h3']]])
  })

  it('ignores type-only imports', () => {
    const dir = scoped({
      'types.ts': `import type { H3Event } from 'h3'\nimport { type RouterMethod } from 'h3'\nexport type { NitroApp } from 'nitropack'\nimport type * as Imports from '#imports'\nexport type Event = H3Event | RouterMethod | typeof Imports`,
      'value.ts': `import { type H3Event, getCookie } from 'h3'\nexport const read = (event: H3Event) => getCookie(event, 'a')`,
    })
    expect([...scanLegacyScope([], [dir])]).toEqual([[join(dir, 'value.ts'), ['h3']]])
  })

  it('treats a file importing both as migrated', () => {
    const dir = scoped({
      'mixed.ts': `import { readValidatedBody } from 'nitro/h3'\nimport { useStorage } from 'nitropack/runtime'\nexport { readValidatedBody, useStorage }`,
    })
    expect(scanLegacyScope([], [dir]).size).toBe(0)
  })

  it('ignores a nested `node_modules` and unreadable entries', () => {
    const dir = scoped({
      'node_modules/dep/index.js': `import { defineEventHandler } from 'h3'`,
      'clean.ts': `export default 1`,
    })
    expect(scanLegacyScope(['#virtual-template'], [dir]).size).toBe(0)
  })

  it('parses only files that name a legacy specifier', () => {
    const dir = scoped({
      'portable.ts': `import { helper } from './util'\nexport default helper`,
      'util.ts': `export const helper = () => 1`,
      'legacy.ts': `import { getQuery } from 'h3'\nexport default getQuery`,
    })
    const parses = vi.mocked(parseSync)
    parses.mockClear()

    expect([...scanLegacyScope([], [dir])]).toEqual([[join(dir, 'legacy.ts'), ['h3']]])
    expect(parses.mock.calls.map(([filename]) => filename)).toEqual([join(dir, 'legacy.ts')])
  })
})

describe('getServerImportsPresets', () => {
  const flatten = (presets: Array<{ from: string, imports: Array<string | { name: string, as?: string }> }>) =>
    presets.flatMap(preset => preset.imports.map(entry => [typeof entry === 'string' ? entry : entry.as ?? entry.name, preset.from] as const))

  it('is the default preset list with every toggle off', async () => {
    const presets = flatten(await getServerImportsPresets(legacyOptions(false)))
    const expected = flatten([nuxtServerImportsPreset, ...v2ImportsPreset, await getH3ImportsPreset()])

    expect(presets.sort()).toEqual(expected.sort())
  })

  it('redirects only the portable names the h3 shim provides', async () => {
    const presets = flatten(await getServerImportsPresets(legacyOptions(true)))
    const source = new Map(presets)

    expect(presets).toHaveLength(source.size)
    // covered by `nuxt/server` alone, so unaffected by the toggles
    expect(source.get('deriveSecret')).toBe('nuxt/server')
    expect(source.get('getRouteRules')).toBe('nuxt/server')
    expect(source.get('defineHandler')).toBe('nuxt/server')
    expect(source.get('defineEventHandler')).toMatch(/compat[\\/]h3-v1/)
    expect(source.get('getQuery')).toMatch(/compat[\\/]h3-v1/)
    expect(source.get('useRuntimeConfig')).toMatch(/compat[\\/]runtime-config/)
  })

  it.each([
    [{ h3: true, config: false }, /compat[\\/]cache/],
    [{ h3: false, config: true }, /compat[\\/]cache/],
    [{ h3: false, config: false }, /^nitro\/cache$/],
  ])('resolves the Nitro v2 cached handler and function names with %o', async (toggles, expected) => {
    const source = new Map(flatten(await getServerImportsPresets(legacyOptions(toggles))))

    expect(source.get('defineCachedEventHandler')).toMatch(expected)
    expect(source.get('cachedEventHandler')).toMatch(expected)
    expect(source.get('defineCachedFunction')).toMatch(expected)
    expect(source.get('cachedFunction')).toMatch(expected)
    expect(source.get('defineCachedHandler')).toBe('nitro/cache')
  })

  it('builds declarations for every compat file an auto-import is typed from', async () => {
    const { default: configs } = await import('../tsdown.config.ts')
    const declared = (configs as Array<{ dts?: unknown, entry?: unknown }>)
      .flatMap(config => config.dts && typeof config.dts === 'object' && 'emitDtsOnly' in config.dts ? config.entry as string[] : [])

    const compatDir = resolve(import.meta.dirname, '../src/runtime/compat')
    const sources = new Set((await getServerImportsPresets(legacyOptions(true)))
      .map(preset => preset.from)
      .filter(from => from.startsWith(compatDir)))

    expect(sources.size).toBeGreaterThan(0)
    for (const from of sources) {
      expect(declared).toContain(`src/runtime/compat/${basename(from, extname(from))}.ts`)
    }
  })
})
