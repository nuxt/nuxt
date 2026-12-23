import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runWithNuxtContext } from '@nuxt/kit'
import { installModules } from '@nuxt/kit/internal'
import { ImpoundPlugin } from 'impound'
import { addImportProtectionPlugins, createImportProtectionIdFilter, createImportProtectionPatterns } from '../src/core/plugins/import-protection.ts'
import type { Nuxt, NuxtOptions } from '../schema.ts'

const testsToTriggerOn = [
  ['~/nuxt.config', 'app.vue', true],
  ['./nuxt.config', 'app.vue', true],
  ['./nuxt.config.ts', 'app.vue', true],
  ['nuxt.config.ts', 'app.vue', true],
  ['./.nuxt/nuxt.config', 'app.vue', false],
  ['.nuxt/nuxt.config', 'app.vue', false],
  ['nuxt', 'components/Component.vue', true],
  ['nuxt-nightly', 'components/Component.vue', true],
  ['/root/node_modules/@vue/composition-api', 'components/Component.vue', true],
  ['@vue/composition-api', 'components/Component.vue', true],
  ['@nuxt/kit', 'components/Component.vue', true],
  ['nuxt/config', 'components/Component.vue', true],
  ['nuxt/kit', 'components/Component.vue', true],
  ['nuxt/schema', 'components/Component.vue', true],
  ['/root/node_modules/@nuxt/kit', 'components/Component.vue', true],
  ['@nuxt/cli', 'components/Component.vue', true],
  ['@nuxt/cli-nightly/dist/index.mjs', 'components/Component.vue', true],
  ['/root/node_modules/@nuxt/cli/runtime/dev-close-sockets.mjs', 'components/Component.vue', false],
  ['/root/node_modules/@nuxt/cli-nightly/runtime/dev-close-sockets.mjs', 'components/Component.vue', false],
  ['some-nuxt-module', 'components/Component.vue', true],
  ['some-nuxt-module/runtime/something.vue', 'components/Component.vue', false],
  ['/root/src/server/api/test.ts', 'components/Component.vue', true],
  ['src/server/api/test.ts', 'components/Component.vue', true],
  ['node_modules/nitropack/node_modules/crossws/dist/adapters/bun.mjs', 'node_modules/nitropack/dist/presets/bun/runtime/bun.mjs', false],
  ['nitro/builder', 'components/Component.vue', true],
  ['nitro/meta', 'components/Component.vue', true],
  ['nitro/vite', 'components/Component.vue', true],
  ['nitro-nightly/vite', 'components/Component.vue', true],
  ['nitro/vite/runtime', 'components/Component.vue', false],
  ['nitro/h3', 'components/Component.vue', false],
  ['nitro/app', 'components/Component.vue', false],
  ['nitro/runtime-config', 'components/Component.vue', false],
  ['nitro/types', 'components/Component.vue', false],
  ['nitro', 'components/Component.vue', false],
  ['node_modules/some-pkg/server/api/helper.ts', 'components/Component.vue', false],
  ['nuxt/server', 'components/Component.vue', true],
  ['nuxt/internal/server-app-config', 'components/Component.vue', true],
  ['nuxt/app', 'components/Component.vue', false],
] as const

describe('import protection', () => {
  it.each(testsToTriggerOn)('should protect %s', async (id, importer, isProtected) => {
    const result = await transformWithImportProtection(id, importer, 'nuxt-app')
    if (!isProtected) {
      expect(result).toBeFalsy()
    } else {
      expect(result).toBeDefined()
      expect(result).toContain('impound:proxy')
    }
  })

  it('should deny `nuxt/server` in app and shared code, and allow it on the server', async () => {
    for (const context of ['nuxt-app', 'shared'] as const) {
      const errors: string[] = []
      await transformWithImportProtection('nuxt/server', 'components/Component.vue', context, errors)
      expect(errors.join('\n'), context).toContain('`nuxt/server` cannot be imported in')
    }

    expect(await transformWithImportProtection('nuxt/server', 'server/api/hello.ts', 'nitro-app')).toBeFalsy()
  })

  it('should build a native resolveId filter that passes all denied specifiers and rejects safe ones', () => {
    const patterns = createImportProtectionPatterns({
      options: {
        _installedModules: [
          // @ts-expect-error an incomplete module
          { entryPath: 'some-nuxt-module' },
        ],
        rootDir: '/root',
        srcDir: '/root/src/',
        serverDir: '/root/src/server',
      } satisfies Partial<NuxtOptions> as NuxtOptions,
    }, { context: 'nuxt-app' })

    const filter = createImportProtectionIdFilter([{ patterns }])
    expect(filter).toBeInstanceOf(RegExp)

    for (const [id, , isProtected] of testsToTriggerOn) {
      if (isProtected) {
        expect(filter!.test(id), `expected filter to allow denied id ${id}`).toBe(true)
      }
    }
    expect(filter!.test('../server/api/test.ts')).toBe(true)
    expect(filter!.test('./some-nuxt-module')).toBe(true)
    expect(filter!.test('./some-nuxt-module?raw')).toBe(true)
    expect(filter!.test('vue')).toBe(false)
    expect(filter!.test('./Button.vue')).toBe(false)
    expect(filter!.test('../utils/tv')).toBe(false)
    expect(filter!.test('#imports')).toBe(false)
  })

  it('should not set hook-level order pre on Vite import protection resolveId', async () => {
    const added: Array<{ resolveId?: unknown }> = []
    const hooks: Array<(ctx: { config: { plugins: unknown[], environments: Record<string, object> } }) => Promise<void>> = []
    const nuxt = {
      options: {
        dev: false,
        rootDir: '/root',
        srcDir: '/root/app',
        serverDir: '/root/server',
        dir: { shared: 'shared' },
        _installedModules: [],
      },
      hook: (name: string, fn: (ctx: { config: { plugins: unknown[], environments: Record<string, object> } }) => Promise<void>) => {
        if (name === 'vite:extend') {
          hooks.push(fn)
        }
      },
    } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => addImportProtectionPlugins(nuxt))
    const config = { plugins: [] as unknown[], environments: { client: {}, ssr: {} } }
    for (const fn of hooks) {
      await fn({ config })
    }
    for (const plugin of config.plugins.flat()) {
      added.push(plugin as { resolveId?: unknown })
    }
    const resolveIds = added.map(p => p.resolveId).filter(Boolean) as Array<{ order?: string, filter?: { id?: RegExp } }>
    expect(resolveIds.length).toBeGreaterThan(0)
    for (const hook of resolveIds) {
      expect(hook.filter?.id).toBeInstanceOf(RegExp)
      expect(hook.order).toBeUndefined()
    }
  })

  function collectHooks<T> (hookName: string, appServerBuildName?: string, unprotected = ['unprotected']) {
    const hooks: Array<(arg: T) => Promise<void>> = []
    const nuxt = {
      options: {
        dev: false,
        rootDir: '/root',
        srcDir: '/root/app',
        serverDir: '/root/server',
        dir: { shared: 'shared' },
        _installedModules: [],
      },
      _appServerBuildName: appServerBuildName,
      _appServerEnvironments: new Set(['protected', ...unprotected]),
      _appServerEnvironmentOptions: new Map(unprotected.map(name => [name, { importProtection: false }])),
      hook: (name: string, fn: (arg: T) => Promise<void>) => {
        if (name === hookName) {
          hooks.push(fn)
        }
      },
    } as unknown as Nuxt
    runWithNuxtContext(nuxt, () => addImportProtectionPlugins(nuxt))
    return hooks
  }

  it('should skip app server environments declared without import protection', async () => {
    const config = { plugins: [] as unknown[], environments: { client: {}, ssr: {} } }
    for (const fn of collectHooks<{ config: typeof config }>('vite:extend')) {
      await fn({ config })
    }
    const environmentsOf = async (name: string) => {
      const applied: string[] = []
      for (const plugin of config.plugins.flat() as Array<{ name: string, applyToEnvironment: (env: object) => unknown }>) {
        if (await plugin.applyToEnvironment({ name, config: { consumer: 'server' } })) {
          applied.push(plugin.name)
        }
      }
      return applied
    }

    expect(await environmentsOf('ssr')).not.toEqual([])
    expect(await environmentsOf('protected')).toEqual(await environmentsOf('ssr'))
    expect(await environmentsOf('unprotected')).toEqual([])
  })

  async function collectRspackApplies (names: string[], appServerBuildName?: string, unprotected?: string[]) {
    const apply = vi.fn()
    const rspack = vi.spyOn(ImpoundPlugin, 'rspack').mockReturnValue({ apply })
    const configs = names.map(name => ({ name, plugins: [] as Array<{ apply: (compiler: object) => void }> }))
    for (const fn of collectHooks<typeof configs>('rspack:config', appServerBuildName, unprotected)) {
      await fn(configs)
    }
    rspack.mockRestore()

    return (name: string) => {
      apply.mockClear()
      for (const plugin of configs.find(config => config.name === name)!.plugins) {
        plugin.apply({ options: { name } })
      }
      return apply.mock.calls.length
    }
  }

  it('should skip Rsbuild environments declared without import protection', async () => {
    const appliedIn = await collectRspackApplies(['ssr', 'protected', 'unprotected', 'server'], 'ssr', ['unprotected', 'server'])
    expect(appliedIn('ssr')).toBeGreaterThan(0)
    expect(appliedIn('protected')).toBe(appliedIn('ssr'))
    expect(appliedIn('unprotected')).toBe(0)
    expect(appliedIn('server')).toBe(0)
  })

  it('should keep the main server build of the rspack builder protected', async () => {
    const appliedIn = await collectRspackApplies(['client', 'server'], undefined, ['server'])
    expect(appliedIn('server')).toBeGreaterThan(0)
  })

  it('should let a `server` environment opt out when the builder names its server build `ssr`', async () => {
    const appliedIn = await collectRspackApplies(['client', 'server'], 'ssr', ['server'])
    expect(appliedIn('server')).toBe(0)
  })
})

describe('import protection of a linked module', () => {
  let dir: string
  let installedModules: NuxtOptions['_installedModules']

  beforeAll(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-import-protection-')))
    const packages = {
      'linked-library': { '.': './index.mjs', './nuxt': './module.mjs' },
      'linked-module': { '.': './module.mjs', './runtime': './index.mjs' },
    }
    await mkdir(join(dir, 'app/node_modules'), { recursive: true })
    for (const [name, exports] of Object.entries(packages)) {
      await mkdir(join(dir, name))
      await writeFile(join(dir, name, 'package.json'), JSON.stringify({ name, exports }))
      await writeFile(join(dir, name, 'index.mjs'), 'export const library = true\n')
      await writeFile(join(dir, name, 'module.mjs'), 'export default () => {}\n')
      await symlink(join(dir, name), join(dir, 'app/node_modules', name), 'junction')
    }

    const nuxt = {
      hook: () => () => {},
      callHook: () => Promise.resolve(),
      options: {
        rootDir: join(dir, 'app'),
        alias: {},
        build: { transpile: [] },
        modulesDir: [join(dir, 'app/node_modules')],
        _layers: [],
        _installedModules: [],
      },
    } as unknown as Nuxt
    await installModules(new Map(Object.keys(packages).map(name => [name, {}])), new Set(), nuxt)
    installedModules = nuxt.options._installedModules
  })

  afterAll(() => rm(dir, { recursive: true, force: true }))

  it.each([
    ['linked-library', false],
    ['linked-library/nuxt', true],
    ['linked-module', true],
    ['linked-module/runtime', false],
  ])('should handle an import of %s (protected: %s)', async (id, isProtected) => {
    const result = await transformWithImportProtection(id, 'components/Component.vue', 'nuxt-app', [], installedModules)
    expect(!!result).toBe(isProtected)
  })
})

// @ts-expect-error an incomplete module
const someNuxtModule: NuxtOptions['_installedModules'][number] = { entryPath: 'some-nuxt-module' }

const transformWithImportProtection = (id: string, importer: string, context: 'nitro-app' | 'nuxt-app' | 'shared', errors: string[] = [], installedModules = [someNuxtModule]) => {
  const plugin = ImpoundPlugin.rollup({
    cwd: '/root',
    patterns: createImportProtectionPatterns({
      options: {
        _installedModules: installedModules,
        rootDir: '/root',
        srcDir: '/root/src/',
        serverDir: '/root/src/server',
      } satisfies Partial<NuxtOptions> as NuxtOptions,
    }, { context }),
  })

  return (plugin as any).resolveId.call({ error: (error: unknown) => { errors.push(String((error as { message?: string })?.message ?? error)) } }, id, importer)
}
