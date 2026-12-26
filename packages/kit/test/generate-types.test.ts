import { promises as fsp } from 'node:fs'
import { once } from 'node:events'
import { readFile, readdir } from 'node:fs/promises'
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import { defu } from 'defu'
import { findWorkspaceDir } from 'pkg-types'
import { isAbsolute, join, relative } from 'pathe'

import { DEFAULT_JS_FILE_EXTENSIONS } from '../src/constants.ts'
import { loadNuxtConfig } from '../src/loader/config.ts'
import { _generateTypes, resolveLayerPaths, writeTypes } from '../src/template.ts'
import { getLayerDirectories } from '../src/layers.ts'
import { fakePackage, withTempDir } from './utils.ts'

const typesFixtureDir = fileURLToPath(new URL('./types-fixture', import.meta.url))

vi.mock('../src/internal/package-json.ts', async (original) => {
  const mod = await original<typeof import('../src/internal/package-json.ts')>()
  return {
    ...mod,
    readPackageJSON: async (id: string, ...args: any[]) => {
      const delay = typeof id === 'string' ? Number(id.match(/^delayed-module-(\d+)$/)?.[1] ?? Number.NaN) : Number.NaN
      if (Number.isNaN(delay)) {
        return mod.readPackageJSON(id, ...args)
      }
      await new Promise(resolve => setTimeout(resolve, delay))
      return { name: id }
    },
  }
})

type DeepPartial<T> = {
  [P in keyof T]?: T[P] extends Record<string, any> ? DeepPartial<T[P]> : T[P]
}

const mockNuxt = {
  options: {
    rootDir: '/my-app',
    srcDir: '/my-app',
    alias: {
      '~': '/my-app',
      'some-custom-alias': '/my-app/some-alias',
    },
    typescript: { includeWorkspace: false },
    buildDir: '/my-app/.nuxt',
    modulesDir: ['/my-app/node_modules', '/node_modules'],
    modules: [],
    extensions: [...DEFAULT_JS_FILE_EXTENSIONS],
    _layers: [{ config: { rootDir: '/my-app', srcDir: '/my-app' } }],
    _installedModules: [],
    _modules: [],
  },
  callHook: () => {},
} satisfies DeepPartial<Nuxt> as unknown as Nuxt

const mockNuxtWithOptions = (options: NuxtConfig) => defu({ options }, mockNuxt) as Nuxt

const dependencyModule = { meta: { name: 'installed', rawPath: '/my-app/node_modules/installed/index.ts' }, entryPath: '/my-app/node_modules/installed/index.ts', timings: {} }

interface PrepareTypesContext { tsConfig: { include: string[], exclude: string[] } }
function onPrepareTypes (nuxt: Nuxt, handler: (ctx: PrepareTypesContext) => void) {
  nuxt.callHook = ((name: string, ctx: PrepareTypesContext) => {
    if (name === 'prepare:types') {
      handler(ctx)
    }
    return Promise.resolve()
  }) as Nuxt['callHook']
}

describe('tsConfig generation', () => {
  it('should include local layers outside the `layers/` directory', async () => {
    const nuxt = mockNuxtWithOptions({ srcDir: '/my-app/app', serverDir: '/my-app/server' })
    nuxt.options._layers = [
      { config: { rootDir: '/my-app', srcDir: '/my-app/app' }, cwd: '/my-app', configFile: '/my-app/nuxt.config.ts' },
      { config: { rootDir: '/my-app/my-layer', srcDir: '/my-app/my-layer/app', serverDir: '/my-app/my-layer/server' }, cwd: '/my-app/my-layer', configFile: '/my-app/my-layer/nuxt.config.ts' },
    ]

    const { tsConfig, nodeTsConfig, sharedTsConfig, serverTsConfig } = await _generateTypes(nuxt)
    expect(tsConfig.include).toEqual(expect.arrayContaining(['../my-layer/app/**/*', '../my-layer/shared/**/*.d.ts', '../my-layer/*.d.ts']))
    expect(tsConfig.exclude).toEqual(expect.arrayContaining(['../my-layer/server/**/*', '../my-layer/nuxt.config.*']))
    expect(nodeTsConfig.include).toContain('../my-layer/nuxt.config.*')
    expect(sharedTsConfig.include).toEqual(expect.arrayContaining(['../my-layer/shared/**/*', '../my-layer/*.d.ts']))
    expect(serverTsConfig.include).toEqual(expect.arrayContaining(['../my-layer/server/**/*', '../my-layer/shared/**/*']))
  })

  it('should include auto-scanned layers without an `app/` directory', async () => {
    const nuxt = mockNuxtWithOptions({ srcDir: '/my-app/app', serverDir: '/my-app/server' })
    nuxt.options._layers = [
      { config: { rootDir: '/my-app', srcDir: '/my-app/app' }, cwd: '/my-app', configFile: '/my-app/nuxt.config.ts' },
      { config: { rootDir: '/my-app/layers/foo', srcDir: '/my-app/layers/foo', serverDir: '/my-app/layers/foo/server' }, cwd: '/my-app/layers/foo', configFile: '/my-app/layers/foo/nuxt.config.ts' },
    ]

    const { tsConfig } = await _generateTypes(nuxt)
    expect(tsConfig.include).toContain('../layers/foo/**/*')
    expect(tsConfig.exclude).toEqual(expect.arrayContaining(['../layers/foo/server/**/*', '../layers/foo/nuxt.config.*']))
  })

  it('should add correct relative paths for aliases', async () => {
    const { tsConfig } = await _generateTypes(mockNuxt)
    expect(tsConfig.compilerOptions?.paths).toMatchInlineSnapshot(`
      {
        "some-custom-alias": [
          "../some-alias",
        ],
        "~": [
          "..",
        ],
      }
    `)
  })

  it('should not substitute an alias whose bare target does not resolve', async () => {
    const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
      future: { compatibilityVersion: 5 },
      alias: { '#vue-router': 'vue-router' },
      modulesDir: ['/my-app/node_modules'],
    }))

    expect(tsConfig.compilerOptions?.paths).not.toHaveProperty('#vue-router')
    const substitutions = Object.values(tsConfig.compilerOptions?.paths ?? {}).flat()
    expect(substitutions.filter(target => !target.startsWith('.') && !isAbsolute(target))).toEqual([])
  })

  it('should map the app and project root aliases in the server tsconfig', async () => {
    const { serverTsConfig } = await _generateTypes(mockNuxtWithOptions({
      alias: { '~': '/my-app/app/', '@': '/my-app/app/', '~~': '/my-app/', '@@': '/my-app/' },
    }))
    expect(serverTsConfig.compilerOptions?.paths).toMatchObject({
      '~': ['../app'],
      '~/*': ['../app/*'],
      '@': ['../app'],
      '@/*': ['../app/*'],
      '~~': ['..'],
      '~~/*': ['../*'],
      '@@': ['..'],
      '@@/*': ['../*'],
    })
  })

  it.each([
    {
      compatibilityVersion: 4,
      expectedAlias: './legacy-base/probe-target',
      expectedBaseUrl: 'legacy-base',
    },
    {
      compatibilityVersion: 5,
      expectedAlias: './probe-target',
      expectedBaseUrl: undefined,
    },
  ] as const)('should resolve aliases with compatibilityVersion $compatibilityVersion', async ({ compatibilityVersion, expectedAlias, expectedBaseUrl }) => {
    const generatedTypes = await _generateTypes(mockNuxtWithOptions({
      alias: {
        '#probe/base-url': './probe-target/',
      },
      future: {
        compatibilityVersion,
      },
      typescript: {
        tsConfig: {
          compilerOptions: {
            baseUrl: 'legacy-base',
          },
        },
      },
    }))

    expect(generatedTypes.tsConfig.compilerOptions?.paths?.['#probe/base-url']).toEqual([expectedAlias])
    for (const tsConfig of [generatedTypes.tsConfig, generatedTypes.nodeTsConfig, generatedTypes.sharedTsConfig, generatedTypes.legacyTsConfig]) {
      expect(Reflect.get(tsConfig.compilerOptions ?? {}, 'baseUrl')).toBe(expectedBaseUrl)
    }
  })

  it('should add exclude for module paths', async () => {
    const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
      modulesDir: ['/my-app/modules/test/node_modules', '/my-app/modules/node_modules', '/my-app/node_modules/@some/module/node_modules'],
    }))
    expect(tsConfig.exclude).toMatchInlineSnapshot(`
      [
        "../../node_modules",
        "../dist",
        "../.data",
        "../server/**/*",
        "../modules/*/runtime/server/**/*",
        "../layers/*/server/**/*",
        "../layers/*/modules/*/runtime/server/**/*",
        "../modules/*.mjs",
        "../modules/*.js",
        "../modules/*.cjs",
        "../modules/*.mts",
        "../modules/*.ts",
        "../modules/*.cts",
        "../modules/*.tsx",
        "../modules/*.jsx",
        "../nuxt.config.*",
        "../.config/nuxt.*",
        "../layers/*/nuxt.config.*",
        "../layers/*/.config/nuxt.*",
        "../layers/*/modules/*.mjs",
        "../layers/*/modules/*.js",
        "../layers/*/modules/*.cjs",
        "../layers/*/modules/*.mts",
        "../layers/*/modules/*.ts",
        "../layers/*/modules/*.cts",
        "../layers/*/modules/*.tsx",
        "../layers/*/modules/*.jsx",
        "../layers/*/modules/*/*.mjs",
        "../layers/*/modules/*/*.js",
        "../layers/*/modules/*/*.cjs",
        "../layers/*/modules/*/*.mts",
        "../layers/*/modules/*/*.ts",
        "../layers/*/modules/*/*.cts",
        "../layers/*/modules/*/*.tsx",
        "../layers/*/modules/*/*.jsx",
      ]
    `)
  })

  it('should not exclude module directories with a dot in their name', async () => {
    const { tsConfig, nodeTsConfig } = await _generateTypes(mockNuxtWithOptions({
      _installedModules: [{ meta: { name: 'dotted-module', rawPath: '/my-app/modules/1.dotted/index.ts' }, entryPath: '/my-app/modules/1.dotted/index.ts', timings: {} }],
    }))

    expect(tsConfig.include).toContain('../modules/1.dotted/runtime')
    expect(tsConfig.exclude).not.toEqual(expect.arrayContaining([expect.stringMatching(/\*\.\*$/)]))
    expect(tsConfig.exclude).toEqual(expect.arrayContaining(['../modules/*.ts', '../modules/1.dotted/*.ts']))
    expect(nodeTsConfig.include).toEqual(expect.arrayContaining(['../modules/*.ts', '../modules/1.dotted/*.ts']))
    expect(nodeTsConfig.include).not.toEqual(expect.arrayContaining([expect.stringMatching(/\*\.\*$/)]))
  })

  it('should not exclude dependency module files that no include can reach', async () => {
    const { tsConfig, serverTsConfig, legacyTsConfig } = await _generateTypes(mockNuxtWithOptions({
      _installedModules: [dependencyModule],
    }))
    expect(tsConfig.exclude).not.toEqual(expect.arrayContaining([expect.stringContaining('node_modules/installed/')]))
    expect(serverTsConfig.include).toContain('../node_modules/installed/runtime/server')
    expect(serverTsConfig.exclude).not.toEqual(expect.arrayContaining([expect.stringContaining('node_modules/installed/')]))
    expect(legacyTsConfig.exclude).toContain('../node_modules/installed/runtime/server')
  })

  it.each([
    { typescript: { tsConfig: { include: ['../i18n/**/*'] } } },
    { typescript: { appTsConfig: { include: ['./types/custom.d.ts'] } } },
    { typescript: { includeWorkspace: true }, workspaceDir: '/' },
  ])('should not exclude dependency module files when an include cannot reach them: %o', async (options) => {
    const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
      ...options,
      _installedModules: [dependencyModule],
    }))
    expect(tsConfig.exclude).not.toEqual(expect.arrayContaining([expect.stringContaining('node_modules/installed/')]))
  })

  it.each([
    { tsConfig: { include: ['../node_modules/installed/dist/runtime/**/*'] } },
    { appTsConfig: { include: ['../node_modules/installed/dist/runtime/**/*'] } },
  ])('should exclude only the dependency module files an include can reach: %o', async (typescript) => {
    const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript,
      _installedModules: [dependencyModule],
    }))
    expect(tsConfig.exclude).toContain('../node_modules/installed/dist/runtime/server')
    expect(tsConfig.exclude).not.toContain('../node_modules/installed/runtime/server')
    expect(tsConfig.exclude).not.toEqual(expect.arrayContaining([expect.stringMatching(/node_modules\/installed\/.*\*/)]))
  })

  it('should exclude the entry files of a dependency module when one of them is included', async () => {
    const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: { tsConfig: { include: ['../node_modules/installed/module.ts'] } },
      _installedModules: [dependencyModule],
    }))
    expect(tsConfig.exclude).toContain('../node_modules/installed/*.ts')
    expect(tsConfig.exclude).not.toContain('../node_modules/installed/dist/*.ts')
  })

  it('should exclude dependency module entry files the server includes can reach', async () => {
    const { serverTsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: { serverTsConfig: { include: ['../node_modules/installed/dist/*'] } },
      _installedModules: [dependencyModule],
    }))
    expect(serverTsConfig.exclude).toContain('../node_modules/installed/dist/*.ts')
    expect(serverTsConfig.exclude).not.toContain('../node_modules/installed/*.ts')
  })

  it('should resolve includes against the types directory when matching dependency excludes', async () => {
    const options = { buildDir: '/my-app/node_modules/.cache/nuxt', _installedModules: [dependencyModule] }

    const unreached = await _generateTypes(mockNuxtWithOptions(options))
    expect(unreached.tsConfig.exclude).not.toContain('../../installed/*.ts')

    const reached = await _generateTypes(mockNuxtWithOptions({ ...options, typescript: { tsConfig: { include: ['../../installed/**/*'] } } }))
    expect(reached.tsConfig.exclude).toContain('../../installed/*.ts')
  })

  it('should exclude dependency module files reached by an include that differs in case', async () => {
    const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: { tsConfig: { include: ['../node_modules/Installed/runtime/**/*'] } },
      _installedModules: [dependencyModule],
    }))
    expect(tsConfig.exclude).toContain('../node_modules/installed/runtime/server')
  })

  it('should exclude dependency module files reached by an include added in prepare:types', async () => {
    const nuxt = mockNuxtWithOptions({ _installedModules: [dependencyModule] })
    onPrepareTypes(nuxt, (ctx) => {
      ctx.tsConfig.include.push('../node_modules/installed/runtime/**/*')
    })

    const { tsConfig } = await _generateTypes(nuxt)
    expect(tsConfig.exclude).toContain('../node_modules/installed/runtime/server')
    expect(tsConfig.exclude).not.toContain('../node_modules/installed/dist/runtime/server')
    expect(tsConfig.exclude).not.toContain('../node_modules/installed/*.ts')
  })

  it('should keep excludes added in prepare:types when an added include cannot reach a dependency', async () => {
    const nuxt = mockNuxtWithOptions({ _installedModules: [dependencyModule] })
    onPrepareTypes(nuxt, (ctx) => {
      expect(ctx.tsConfig.exclude).toContain('../node_modules/installed/*.ts')
      ctx.tsConfig.include.push('./module/components.d.ts')
      ctx.tsConfig.exclude.push('../custom-exclude')
    })

    const { tsConfig } = await _generateTypes(nuxt)
    expect(tsConfig.exclude).not.toEqual(expect.arrayContaining([expect.stringContaining('node_modules/installed/')]))
    expect(tsConfig.exclude).toContain('../custom-exclude')
  })

  it('should keep user-configured dependency excludes', async () => {
    const { tsConfig, serverTsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: {
        appTsConfig: { exclude: ['../node_modules/installed/runtime/server'] },
        serverTsConfig: { exclude: ['../node_modules/installed/*.ts'] },
      },
      _installedModules: [dependencyModule],
    }))
    expect(tsConfig.exclude).toContain('../node_modules/installed/runtime/server')
    expect(tsConfig.exclude).not.toContain('../node_modules/installed/*.ts')
    expect(serverTsConfig.exclude).toContain('../node_modules/installed/*.ts')
    expect(serverTsConfig.exclude).not.toContain('../node_modules/installed/*.js')
  })

  it('should exclude dependency module files only for modules inside a layer in node_modules', async () => {
    const nuxt = mockNuxtWithOptions({
      _installedModules: [
        dependencyModule,
        { meta: { name: 'other', rawPath: '/my-app/node_modules/other/index.ts' }, entryPath: '/my-app/node_modules/other/index.ts', timings: {} },
      ],
    })
    nuxt.options._layers = [
      { config: { rootDir: '/my-app', srcDir: '/my-app' }, cwd: '/my-app', configFile: '/my-app/nuxt.config.ts' },
      { config: { rootDir: '/my-app/node_modules/installed', srcDir: '/my-app/node_modules/installed' }, cwd: '/my-app/node_modules/installed', configFile: '/my-app/node_modules/installed/nuxt.config.ts' },
    ]
    const { tsConfig } = await _generateTypes(nuxt)
    expect(tsConfig.exclude).toContain('../node_modules/installed/*.ts')
    expect(tsConfig.exclude).toContain('../node_modules/installed/runtime/server')
    expect(tsConfig.exclude).not.toEqual(expect.arrayContaining([expect.stringContaining('node_modules/other/')]))
  })

  it('should not exclude layer module runtime files from app tsconfig', async () => {
    const { tsConfig } = await _generateTypes(mockNuxt)
    // a module living in `layers/*/modules/<name>/runtime/**` is part of the app/runtime
    // context; the node-context glob must not be broad enough to exclude it
    // https://github.com/nuxt/nuxt/issues/35310
    expect(tsConfig.include).toEqual(expect.arrayContaining(['../layers/*/modules/*/runtime/**/*']))
    expect(tsConfig.exclude).not.toEqual(expect.arrayContaining(['../layers/*/modules/**/*']))
  })

  it('should not exclude node-context paths from legacy tsconfig', async () => {
    const { legacyTsConfig } = await _generateTypes(mockNuxt)
    // nuxt.config.* and .config/nuxt.* are intentionally in legacyInclude (node context)
    // and must NOT be excluded by the legacy tsconfig
    expect(legacyTsConfig.include).toEqual(expect.arrayContaining(['../nuxt.config.*', '../.config/nuxt.*']))
    expect(legacyTsConfig.exclude).not.toEqual(expect.arrayContaining(['../nuxt.config.*', '../.config/nuxt.*']))
  })

  it('should propagate user-defined excludes to legacy tsconfig', async () => {
    const { legacyTsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: { tsConfig: { exclude: ['my-custom-exclude'] }, appTsConfig: { exclude: ['my-app-exclude'] } },
    }))
    expect(legacyTsConfig.exclude).toEqual(expect.arrayContaining(['my-custom-exclude', 'my-app-exclude']))
    // but computed app-only paths must still be absent
    expect(legacyTsConfig.exclude).not.toContain('../nuxt.config.*')
  })

  it('should store build info for each project in the build cache', async () => {
    const { tsConfig, nodeTsConfig, sharedTsConfig, serverTsConfig, legacyTsConfig } = await _generateTypes(mockNuxt)
    expect(tsConfig.compilerOptions?.tsBuildInfoFile).toBe('./cache/typecheck/tsconfig.app.tsbuildinfo')
    expect(nodeTsConfig.compilerOptions?.tsBuildInfoFile).toBe('./cache/typecheck/tsconfig.node.tsbuildinfo')
    expect(sharedTsConfig.compilerOptions?.tsBuildInfoFile).toBe('./cache/typecheck/tsconfig.shared.tsbuildinfo')
    expect(serverTsConfig.compilerOptions?.tsBuildInfoFile).toBe('./cache/typecheck/tsconfig.server.tsbuildinfo')
    expect(legacyTsConfig.compilerOptions?.tsBuildInfoFile).toBe('./cache/typecheck/tsconfig.tsbuildinfo')
    for (const config of [tsConfig, nodeTsConfig, sharedTsConfig, serverTsConfig, legacyTsConfig]) {
      expect(config.compilerOptions?.incremental).toBeUndefined()
    }
  })

  it('should let user options override the build info location', async () => {
    const global = await _generateTypes(mockNuxtWithOptions({
      typescript: { tsConfig: { compilerOptions: { tsBuildInfoFile: './global.tsbuildinfo' } } },
    }))
    for (const config of [global.tsConfig, global.nodeTsConfig, global.sharedTsConfig, global.serverTsConfig, global.legacyTsConfig]) {
      expect(config.compilerOptions?.tsBuildInfoFile).toBe('./global.tsbuildinfo')
    }

    const perContext = await _generateTypes(mockNuxtWithOptions({
      typescript: {
        tsConfig: { compilerOptions: { tsBuildInfoFile: './global.tsbuildinfo' } },
        appTsConfig: { compilerOptions: { tsBuildInfoFile: './app.tsbuildinfo' } },
        nodeTsConfig: { compilerOptions: { tsBuildInfoFile: './node.tsbuildinfo' } },
        sharedTsConfig: { compilerOptions: { tsBuildInfoFile: './shared.tsbuildinfo' } },
        serverTsConfig: { compilerOptions: { tsBuildInfoFile: './server.tsbuildinfo' } },
      },
    }))
    expect(perContext.tsConfig.compilerOptions?.tsBuildInfoFile).toBe('./app.tsbuildinfo')
    expect(perContext.nodeTsConfig.compilerOptions?.tsBuildInfoFile).toBe('./node.tsbuildinfo')
    expect(perContext.sharedTsConfig.compilerOptions?.tsBuildInfoFile).toBe('./shared.tsbuildinfo')
    expect(perContext.serverTsConfig.compilerOptions?.tsBuildInfoFile).toBe('./server.tsbuildinfo')
    expect(perContext.legacyTsConfig.compilerOptions?.tsBuildInfoFile).toBe('./global.tsbuildinfo')
  })

  it('should apply global tsConfig to every tsconfig and appTsConfig to the app tsconfig only', async () => {
    const { tsConfig, nodeTsConfig, sharedTsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: {
        tsConfig: { compilerOptions: { noPropertyAccessFromIndexSignature: true, noFallthroughCasesInSwitch: true } },
        appTsConfig: { compilerOptions: { noPropertyAccessFromIndexSignature: false, exactOptionalPropertyTypes: true } },
      },
    }))
    expect(tsConfig.compilerOptions?.noFallthroughCasesInSwitch).toBe(true)
    expect(tsConfig.compilerOptions?.noPropertyAccessFromIndexSignature).toBe(false)
    expect(tsConfig.compilerOptions?.exactOptionalPropertyTypes).toBe(true)
    for (const config of [nodeTsConfig, sharedTsConfig]) {
      expect(config.compilerOptions?.noPropertyAccessFromIndexSignature).toBe(true)
      expect(config.compilerOptions?.exactOptionalPropertyTypes).toBeUndefined()
    }
  })

  it('should let user options replace the default ES lib version', async () => {
    const global = await _generateTypes(mockNuxtWithOptions({
      typescript: {
        tsConfig: { compilerOptions: { lib: ['ES2022'] } },
        serverTsConfig: { compilerOptions: { lib: ['ES2021'] } },
      },
    }))
    expect(global.tsConfig.compilerOptions?.lib).toEqual(['ES2022', 'dom', 'dom.iterable', 'webworker'])
    expect(global.serverTsConfig.compilerOptions?.lib).toEqual(['ES2021', 'webworker', 'dom.iterable'])
    expect(global.legacyTsConfig.compilerOptions?.lib).toEqual(['ES2022', 'dom', 'dom.iterable', 'webworker'])

    const app = await _generateTypes(mockNuxtWithOptions({
      typescript: {
        tsConfig: { compilerOptions: { lib: ['ES2022'] } },
        appTsConfig: { compilerOptions: { lib: ['ES2023', 'DOM'] } },
      },
    }))
    expect(app.tsConfig.compilerOptions?.lib).toEqual(['ES2023', 'DOM', 'dom.iterable', 'webworker'])
  })

  it('should keep the default ES lib when user lib only adds sub-libs', async () => {
    const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: {
        tsConfig: { compilerOptions: { lib: ['esnext.decorators'] } },
      },
    }))
    expect(tsConfig.compilerOptions?.lib).toEqual(['esnext.decorators', 'ESNext', 'dom', 'dom.iterable', 'webworker'])
  })

  it('should resolve the node tsconfig as nodenext so unloadable syntax is reported', async () => {
    const { tsConfig, nodeTsConfig, sharedTsConfig } = await _generateTypes(mockNuxtWithOptions({
      future: { compatibilityVersion: 5 },
    }))
    expect(nodeTsConfig.compilerOptions?.module).toBe('nodenext')
    expect(nodeTsConfig.compilerOptions?.moduleResolution).toBe('nodenext')
    expect(nodeTsConfig.compilerOptions?.allowImportingTsExtensions).toBe(true)
    expect(nodeTsConfig.compilerOptions?.erasableSyntaxOnly).toBe(true)
    for (const config of [tsConfig, sharedTsConfig]) {
      expect(config.compilerOptions?.moduleResolution).not.toBe('nodenext')
      expect(config.compilerOptions?.erasableSyntaxOnly).toBeUndefined()
    }
  })

  it('should keep the previous node tsconfig module resolution before v5', async () => {
    const { nodeTsConfig } = await _generateTypes(mockNuxtWithOptions({
      future: { compatibilityVersion: 4 },
    }))
    expect(nodeTsConfig.compilerOptions?.moduleResolution).not.toBe('nodenext')
    expect(nodeTsConfig.compilerOptions?.erasableSyntaxOnly).toBeUndefined()
  })

  it('should let a user override the node tsconfig module resolution', async () => {
    const { nodeTsConfig } = await _generateTypes(mockNuxtWithOptions({
      future: { compatibilityVersion: 5 },
      typescript: { nodeTsConfig: { compilerOptions: { module: 'preserve', moduleResolution: 'bundler' } } },
    }))
    expect(nodeTsConfig.compilerOptions?.module).toBe('preserve')
    expect(nodeTsConfig.compilerOptions?.moduleResolution).toBe('bundler')
  })

  it('should let per-context options override the global tsConfig', async () => {
    const { nodeTsConfig, sharedTsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: {
        tsConfig: { compilerOptions: { noPropertyAccessFromIndexSignature: true } },
        nodeTsConfig: { compilerOptions: { noPropertyAccessFromIndexSignature: false } },
        sharedTsConfig: { compilerOptions: { noPropertyAccessFromIndexSignature: false } },
      },
    }))
    expect(nodeTsConfig.compilerOptions?.noPropertyAccessFromIndexSignature).toBe(false)
    expect(sharedTsConfig.compilerOptions?.noPropertyAccessFromIndexSignature).toBe(false)
  })

  it('should not propagate global include, exclude or vueCompilerOptions to node and shared tsconfigs', async () => {
    const { nodeTsConfig, sharedTsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: {
        tsConfig: {
          include: ['my-global-include'],
          exclude: ['my-global-exclude'],
          vueCompilerOptions: { strictTemplates: true },
        },
      },
    }))
    for (const config of [nodeTsConfig, sharedTsConfig]) {
      expect(config.include).not.toContain('my-global-include')
      expect(config.exclude).not.toContain('my-global-exclude')
      expect(config).not.toHaveProperty('vueCompilerOptions')
    }
  })

  it('should reference module types in the order modules are registered', async () => {
    const modules = ['delayed-module-30', 'delayed-module-0', 'delayed-module-15']
    const { declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({ modules }))
    const references = modules.map(id => `/// <reference types="${id}" />`).join('\n')
    expect(declaration).toContain(references)
    expect(nodeDeclaration).toContain(references)
  })

  it('should not reference types for modules registered by path', async () => {
    const modules = ['./modules/local', '~/modules/aliased', '/my-app/modules/absolute', 'delayed-module-0']
    const { declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({ modules }))
    for (const contents of [declaration, nodeDeclaration]) {
      expect(contents.match(/\/\/\/ <reference types="[^"]*" \/>/g)).toEqual(['/// <reference types="delayed-module-0" />'])
    }
  })

  describe('content mapper', () => {
    const contentMapperPackage = () => fakePackage('@vue/content-mapper', 'export default {}')

    it('should not configure the content mapper when it is not installed', async () => {
      const { tsConfig, legacyTsConfig } = await _generateTypes(mockNuxt)
      expect(tsConfig.contentMappers).toBeUndefined()
      expect(legacyTsConfig.contentMappers).toBeUndefined()
    })

    it('should configure the content mapper with the final app `include`', async () => {
      await withTempDir(contentMapperPackage(), async (rootDir) => {
        const nuxt = mockNuxtWithOptions({ modulesDir: [join(rootDir, 'node_modules')] })
        onPrepareTypes(nuxt, ({ tsConfig }) => {
          tsConfig.include.push('/my-app/from-module/**/*')
        })

        const { tsConfig, legacyTsConfig, nodeTsConfig, serverTsConfig } = await _generateTypes(nuxt)

        expect(tsConfig.contentMappers).toEqual([{ package: '@vue/content-mapper', extensions: ['.vue'], include: tsConfig.include }])
        expect(tsConfig.contentMappers![0]!.include).toContain('../from-module/**/*')
        expect(tsConfig.contentMappers![0]!.include).toContain('./nuxt.d.ts')
        // the legacy tsconfig has its own `include`
        expect(legacyTsConfig.contentMappers).toEqual([{ package: '@vue/content-mapper', extensions: ['.vue'], include: legacyTsConfig.include }])
        expect(legacyTsConfig.include).not.toEqual(tsConfig.include)
        expect(nodeTsConfig).not.toHaveProperty('contentMappers')
        expect(serverTsConfig).not.toHaveProperty('contentMappers')
      })
    })

    it('should keep user-provided content mappers and fill in a missing `include`', async () => {
      await withTempDir(contentMapperPackage(), async (rootDir) => {
        const userMappers = [
          { package: 'other-mapper', extensions: ['.svelte'] },
          { package: '@vue/content-mapper', extensions: ['.vue'], options: { plugins: ['my-plugin'] } },
        ]
        const nuxt = mockNuxtWithOptions({
          modulesDir: [join(rootDir, 'node_modules')],
          typescript: { appTsConfig: { contentMappers: userMappers } },
        })

        const { tsConfig } = await _generateTypes(nuxt)

        expect(tsConfig.contentMappers).toEqual([
          { package: 'other-mapper', extensions: ['.svelte'] },
          { package: '@vue/content-mapper', extensions: ['.vue'], options: { plugins: ['my-plugin'] }, include: tsConfig.include },
        ])
        // the user's config is not modified
        expect(userMappers[1]).not.toHaveProperty('include')
      })
    })

    it('should keep a user-provided `include`', async () => {
      await withTempDir(contentMapperPackage(), async (rootDir) => {
        const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
          modulesDir: [join(rootDir, 'node_modules')],
          typescript: { tsConfig: { contentMappers: [{ package: '@vue/content-mapper', include: ['app/**/*'] }] } },
        }))
        expect(tsConfig.contentMappers).toEqual([{ package: '@vue/content-mapper', include: ['app/**/*'] }])
      })
    })

    it('should keep user-provided content mappers when the content mapper is not installed', async () => {
      const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
        typescript: { appTsConfig: { contentMappers: [{ package: 'other-mapper' }] } },
      }))
      expect(tsConfig.contentMappers).toEqual([{ package: 'other-mapper' }])
    })

    it('should copy content mapper options that hold functions', async () => {
      const transform = () => {}
      const { tsConfig, legacyTsConfig } = await _generateTypes(mockNuxtWithOptions({
        typescript: { appTsConfig: { contentMappers: [{ package: 'other-mapper', options: { transform } }] } },
      }))
      expect(tsConfig.contentMappers![0]!.options).toEqual({ transform })
      expect(legacyTsConfig.contentMappers![0]!.options).toEqual({ transform })
    })
  })

  it('should keep type references for a package registered by path', async () => {
    await withTempDir(fakePackage('installed-by-path', 'export default {}'), async (rootDir) => {
      const { declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({
        modules: [join(rootDir, 'node_modules/installed-by-path/dist/module.mjs')],
      }))
      for (const contents of [declaration, nodeDeclaration]) {
        expect(contents).toContain('/// <reference types="installed-by-path" />')
      }
    })
  })

  it('should keep type references for scoped package ids', async () => {
    const { declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({
      alias: { '@': '/my-app' },
      modules: ['@scope/module', '@/modules/aliased'],
    }))
    for (const contents of [declaration, nodeDeclaration]) {
      expect(contents.match(/\/\/\/ <reference types="[^"]*" \/>/g)).toEqual(['/// <reference types="@scope/module" />'])
    }
  })

  it('should keep type references for a package registered through an alias', async () => {
    await withTempDir(fakePackage('installed-by-alias', 'export default {}'), async (rootDir) => {
      const { declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({
        alias: { '#installed': join(rootDir, 'node_modules/installed-by-alias') },
        modules: ['#installed'],
      }))
      for (const contents of [declaration, nodeDeclaration]) {
        expect(contents).toContain('/// <reference types="installed-by-alias" />')
      }
    })
  })

  it('should add type references for modules registered with options', async () => {
    const { declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({
      modules: [
        ['delayed-module-0', { flag: true }],
        ['@scope/module', { flag: true }],
        ['./modules/local', { flag: true }],
        ['~/modules/aliased', { flag: true }],
        ['/my-app/modules/absolute', { flag: true }],
        [() => {}, { flag: true }],
      ],
    }))
    for (const contents of [declaration, nodeDeclaration]) {
      expect(contents.match(/\/\/\/ <reference types="[^"]*" \/>/g)).toEqual([
        '/// <reference types="delayed-module-0" />',
        '/// <reference types="@scope/module" />',
      ])
    }
  })

  it('should add the declarations of a module registered by a path outside the project root', async () => {
    await withTempDir({
      'shared/module.mjs': 'export default {}',
      'shared/module.d.mts': 'declare global { interface ExternalAugmentation { value: string } }\nexport {}\n',
    }, async (dir) => {
      const entryPath = join(dir, 'shared/module.mjs')
      const { tsConfig, nodeTsConfig, legacyTsConfig, declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({
        _installedModules: [{ meta: { name: 'external-module', rawPath: entryPath }, entryPath, timings: {} }],
      }))

      const moduleDir = relative('/my-app/.nuxt', join(dir, 'shared'))
      expect(tsConfig.files).toContain(join(moduleDir, 'module.d.mts'))
      expect(legacyTsConfig.files).toContain(join(moduleDir, 'module.d.mts'))
      expect(tsConfig.files?.[0]).toBe('./nuxt.d.ts')
      expect(legacyTsConfig.files?.[0]).toBe('./nuxt.d.ts')
      expect(nodeTsConfig.include).toContain(join(moduleDir, '*.mts'))
      expect(tsConfig.exclude).toContain(join(moduleDir, '*.mts'))
      for (const contents of [declaration, nodeDeclaration]) {
        expect(contents).not.toContain('/// <reference types=')
      }
    })
  })

  it('should include the source of a module registered by a path outside the project root', async () => {
    await withTempDir({ 'shared/module.ts': 'export default {}' }, async (dir) => {
      const entryPath = join(dir, 'shared/module.ts')
      const { tsConfig, nodeTsConfig, declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({
        _installedModules: [{ meta: { name: 'external-module', rawPath: entryPath }, entryPath, timings: {} }],
      }))

      const moduleDir = relative('/my-app/.nuxt', join(dir, 'shared'))
      expect(nodeTsConfig.include).toContain(join(moduleDir, '*.ts'))
      expect(tsConfig.include).not.toContain(join(moduleDir, '*.ts'))
      expect(tsConfig.exclude).toContain(join(moduleDir, '*.ts'))
      expect(tsConfig.files).toBeUndefined()
      for (const contents of [declaration, nodeDeclaration]) {
        expect(contents).not.toContain('/// <reference types=')
      }
    })
  })

  it('should add declarations from the dist directory of a module registered outside the project root', async () => {
    await withTempDir({
      'package/index.mjs': 'export default {}',
      'package/dist/module.d.mts': 'declare global { interface ExternalAugmentation { value: string } }\nexport {}\n',
    }, async (dir) => {
      const moduleDirPath = join(dir, 'package')
      const { tsConfig, legacyTsConfig } = await _generateTypes(mockNuxtWithOptions({
        _installedModules: [{ meta: { name: 'external-module', rawPath: moduleDirPath }, entryPath: join(moduleDirPath, 'dist/module.mjs'), timings: {} }],
      }))

      const moduleDir = relative('/my-app/.nuxt', moduleDirPath)
      expect(tsConfig.files).toContain(join(moduleDir, 'dist/module.d.mts'))
      expect(legacyTsConfig.files).toContain(join(moduleDir, 'dist/module.d.mts'))
    })
  })

  it('should add the declarations of a module outside the project root registered by a relative path or alias', async () => {
    await withTempDir({
      'app/package.json': '{}',
      'shared/module.mjs': 'export default {}',
      'shared/module.d.mts': 'declare global { interface ExternalAugmentation { value: string } }\nexport {}\n',
    }, async (dir) => {
      const rootDir = join(dir, 'app')
      const moduleDir = relative(join(rootDir, '.nuxt'), join(dir, 'shared'))
      for (const [entryPath, rawPath] of [['../shared/module.mjs', undefined], [join(dir, 'shared/module.mjs'), '#shared/module.mjs']]) {
        const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
          rootDir,
          srcDir: rootDir,
          buildDir: join(rootDir, '.nuxt'),
          alias: { '#shared': join(dir, 'shared') },
          _installedModules: [{ meta: { name: 'external-module', rawPath }, entryPath, timings: {} }],
        }))
        expect(tsConfig.files).toEqual(['./nuxt.d.ts', join(moduleDir, 'module.d.mts')])
      }
    })
  })

  it('should only reference the types of a module registered by name that resolves outside the project root', async () => {
    await withTempDir({
      'app/package.json': '{}',
      'packages/linked-module/package.json': { name: 'linked-module', type: 'module', exports: { '.': { types: './dist/module.d.mts', import: './dist/module.mjs' } } },
      'packages/linked-module/dist/module.mjs': 'export default {}',
      'packages/linked-module/dist/module.d.mts': 'export {}\n',
      'packages/linked-module/dist/module.d.cts': 'export {}\n',
    }, async (dir) => {
      const rootDir = join(dir, 'app')
      await fsp.mkdir(join(rootDir, 'node_modules'))
      await fsp.symlink(join(dir, 'packages/linked-module'), join(rootDir, 'node_modules/linked-module'), 'junction')
      const { tsConfig, legacyTsConfig, declaration } = await _generateTypes(mockNuxtWithOptions({
        rootDir,
        srcDir: rootDir,
        buildDir: join(rootDir, '.nuxt'),
        modulesDir: [join(rootDir, 'node_modules')],
        modules: ['linked-module'],
        _installedModules: [{ meta: { name: 'linked-module' }, entryPath: 'linked-module', timings: {} }],
      }))
      expect(tsConfig.files).toBeUndefined()
      expect(legacyTsConfig.files).toBeUndefined()
      expect(declaration).toContain('/// <reference types="linked-module" />')
    })
  })

  it('should reference the declaration file of modules not resolvable from typesDir', async () => {
    await withTempDir({
      'app/package.json': '{}',
      'base/node_modules/layer-only/package.json': { name: 'layer-only', type: 'module', exports: { '.': { types: './dist/module.d.mts', import: './dist/module.mjs' } } },
      'base/node_modules/layer-only/dist/module.mjs': 'export default {}',
      'base/node_modules/layer-only/dist/module.d.mts': 'export {}\n',
      'base/node_modules/subpath-only/package.json': { name: 'subpath-only', type: 'module', exports: { './nuxt': { types: './dist/nuxt.d.mts', import: './dist/nuxt.mjs' } } },
      'base/node_modules/subpath-only/dist/nuxt.mjs': 'export default {}',
      'base/node_modules/subpath-only/dist/nuxt.d.mts': 'export {}\n',
      'base/node_modules/aliased-only/package.json': { name: 'aliased-only', type: 'module', exports: { '.': { types: './dist/module.d.mts', import: './dist/module.mjs' } } },
      'base/node_modules/aliased-only/dist/module.mjs': 'export default {}',
      'base/node_modules/aliased-only/dist/module.d.mts': 'export {}\n',
      'dep/node_modules/dep-only/package.json': { name: 'dep-only', type: 'module', exports: { '.': { types: './dist/module.d.mts', import: './dist/module.mjs' } } },
      'dep/node_modules/dep-only/dist/module.mjs': 'export default {}',
      'dep/node_modules/dep-only/dist/module.d.mts': 'export {}\n',
      ...Object.fromEntries(Object.entries(fakePackage('root-module', 'export default {}', { types: './index.d.ts' })).map(([path, contents]) => [join('app', path), contents])),
      'app/node_modules/root-module/index.d.ts': 'export {}\n',
    }, async (dir) => {
      const rootDir = join(dir, 'app')
      const nuxt = mockNuxtWithOptions({
        rootDir,
        srcDir: rootDir,
        buildDir: join(rootDir, '.nuxt'),
        alias: { '#aliased-only': join(dir, 'base/node_modules/aliased-only/dist/module.mjs') },
        modulesDir: [join(rootDir, 'node_modules'), join(dir, 'base/node_modules'), join(dir, 'dep/node_modules')],
        modules: ['root-module', 'layer-only', 'subpath-only/nuxt', '#aliased-only', 'dep-only'],
      })
      nuxt.options._layers = [
        { config: { rootDir, srcDir: rootDir }, cwd: rootDir, configFile: join(rootDir, 'nuxt.config.ts') },
        { config: { rootDir: join(dir, 'base'), srcDir: join(dir, 'base') }, cwd: join(dir, 'base'), configFile: join(dir, 'base/nuxt.config.ts') },
      ]
      const { declaration, nodeDeclaration } = await _generateTypes(nuxt)
      for (const contents of [declaration, nodeDeclaration]) {
        expect(contents).toContain('/// <reference types="root-module" />')
        expect(contents).toContain('/// <reference path="../../base/node_modules/layer-only/dist/module.d.mts" />')
        expect(contents).toContain('/// <reference path="../../base/node_modules/subpath-only/dist/nuxt.d.mts" />')
        expect(contents).toContain('/// <reference path="../../base/node_modules/aliased-only/dist/module.d.mts" />')
        expect(contents).toContain('/// <reference path="../../dep/node_modules/dep-only/dist/module.d.mts" />')
        expect(contents).not.toContain('/// <reference types="layer-only" />')
        expect(contents).not.toContain('/// <reference types="subpath-only" />')
        expect(contents).not.toContain('/// <reference types="aliased-only" />')
        expect(contents).not.toContain('/// <reference types="dep-only" />')
      }
    })
  })

  it('should follow modulesDir order when resolving declarations for modules not resolvable from typesDir', async () => {
    const manifest = { name: 'shared-layer-mod', type: 'module', exports: { '.': { types: './dist/module.d.mts', import: './dist/module.mjs' } } }
    await withTempDir({
      'app/package.json': '{}',
      'z-layer/node_modules/shared-layer-mod/package.json': manifest,
      'z-layer/node_modules/shared-layer-mod/dist/module.mjs': 'export default {}',
      'z-layer/node_modules/shared-layer-mod/dist/module.d.mts': 'export {}\n',
      'a-layer/node_modules/shared-layer-mod/package.json': manifest,
      'a-layer/node_modules/shared-layer-mod/dist/module.mjs': 'export default {}',
      'a-layer/node_modules/shared-layer-mod/dist/module.d.mts': 'export {}\n',
    }, async (dir) => {
      const rootDir = join(dir, 'app')
      const { declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({
        rootDir,
        srcDir: rootDir,
        buildDir: join(rootDir, '.nuxt'),
        modulesDir: [join(rootDir, 'node_modules'), join(dir, 'z-layer/node_modules'), join(dir, 'a-layer/node_modules')],
        modules: ['shared-layer-mod'],
      }))
      for (const contents of [declaration, nodeDeclaration]) {
        expect(contents).toContain('/// <reference path="../../z-layer/node_modules/shared-layer-mod/dist/module.d.mts" />')
        expect(contents).not.toContain('a-layer/node_modules/shared-layer-mod')
      }
    })
  })

  it('should not emit declaration path references for internal _modules not resolvable from typesDir', async () => {
    await withTempDir({
      'app/package.json': '{}',
      'nuxt-pkg/node_modules/internal-mod/package.json': { name: 'internal-mod', type: 'module', exports: { '.': { types: './dist/types.d.mts', import: './dist/module.mjs' } } },
      'nuxt-pkg/node_modules/internal-mod/dist/module.mjs': 'export default {}',
      'nuxt-pkg/node_modules/internal-mod/dist/types.d.mts': 'export {}\n',
    }, async (dir) => {
      const rootDir = join(dir, 'app')
      const { declaration, nodeDeclaration } = await _generateTypes(mockNuxtWithOptions({
        rootDir,
        srcDir: rootDir,
        buildDir: join(rootDir, '.nuxt'),
        modulesDir: [join(rootDir, 'node_modules'), join(dir, 'nuxt-pkg/node_modules')],
        _modules: ['internal-mod'],
      }))
      for (const contents of [declaration, nodeDeclaration]) {
        expect(contents).toContain('/// <reference types="internal-mod" />')
        expect(contents).not.toContain('nuxt-pkg/node_modules/internal-mod')
      }
    })
  })

  it('should resolve an installed module from the modules directories of the nuxt instance', async () => {
    await withTempDir({
      'app/package.json': '{}',
      ...Object.fromEntries(Object.entries(fakePackage('layer-module', 'export default {}')).map(([path, contents]) => [join('layer', path), contents])),
    }, async (dir) => {
      const rootDir = join(dir, 'app')
      const { legacyTsConfig } = await _generateTypes(mockNuxtWithOptions({
        rootDir,
        srcDir: rootDir,
        buildDir: join(rootDir, '.nuxt'),
        modulesDir: [join(dir, 'layer/node_modules')],
        _installedModules: [{ meta: { name: 'layer-module', rawPath: 'layer-module' }, entryPath: 'layer-module', timings: {} }],
      }))

      expect(legacyTsConfig.include).toContain(join(relative(join(rootDir, '.nuxt'), join(dir, 'layer/node_modules/layer-module')), 'runtime'))
    })
  })

  it('should add the declarations of the index of a module directory registered outside the project root', async () => {
    await withTempDir({
      'shared/index.mjs': 'export default {}',
      'shared/index.d.mts': 'declare global { interface ExternalAugmentation { value: string } }\nexport {}\n',
    }, async (dir) => {
      const entryPath = join(dir, 'shared')
      const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
        _installedModules: [{ meta: { name: 'external-module' }, entryPath, timings: {} }],
      }))

      const moduleDir = relative('/my-app/.nuxt', join(dir, 'shared'))
      expect(tsConfig.files).toEqual(['./nuxt.d.ts', join(moduleDir, 'index.d.mts')])
    })
  })

  it('should add the declarations of the entry the module loader picks for a module directory registered outside the project root', async () => {
    await withTempDir({
      'shared/module.mjs': 'export default {}',
      'shared/module.d.mts': 'declare global { interface ExternalAugmentation { value: string } }\nexport {}\n',
      'shared/index.mjs': 'export default {}',
      'shared/index.d.mts': 'declare global { interface IndexAugmentation { value: string } }\nexport {}\n',
    }, async (dir) => {
      const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
        _installedModules: [{ meta: { name: 'external-module' }, entryPath: join(dir, 'shared'), timings: {} }],
      }))

      const moduleDir = relative('/my-app/.nuxt', join(dir, 'shared'))
      expect(tsConfig.files).toEqual(['./nuxt.d.ts', join(moduleDir, 'module.d.mts')])
    })
  })

  it('should only list declarations named after the module registered outside the project root', async () => {
    await withTempDir({
      'shared/module.mjs': 'export default {}',
      'shared/module.d.mts': 'declare global { interface ExternalAugmentation { value: string } }\nexport {}\n',
      'shared/other.mjs': 'export default {}',
      'shared/other.d.ts': 'declare global { interface OtherAugmentation { value: string } }\nexport {}\n',
    }, async (dir) => {
      const entryPath = join(dir, 'shared/module.mjs')
      const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
        _installedModules: [{ meta: { name: 'external-module', rawPath: entryPath }, entryPath, timings: {} }],
      }))

      const moduleDir = relative('/my-app/.nuxt', join(dir, 'shared'))
      expect(tsConfig.files).toEqual(['./nuxt.d.ts', join(moduleDir, 'module.d.mts')])
    })
  })

  it('should keep the workspace from adding a module outside the project root to the app program', async () => {
    await withTempDir({
      'packages/example/module.mjs': 'export default {}',
      'packages/example/module.d.mts': 'declare global { interface ExternalAugmentation { value: string } }\nexport {}\n',
    }, async (dir) => {
      const entryPath = join(dir, 'packages/example/module.mjs')
      const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
        workspaceDir: dir,
        typescript: { includeWorkspace: true },
        _installedModules: [{ meta: { name: 'external-module', rawPath: entryPath }, entryPath, timings: {} }],
      }))

      const moduleDir = relative('/my-app/.nuxt', join(dir, 'packages/example'))
      expect(tsConfig.include).toContain(join(relative('/my-app/.nuxt', dir), '**/*'))
      expect(tsConfig.exclude).toContain(join(moduleDir, '*.mts'))
      expect(tsConfig.files).toContain(join(moduleDir, 'module.d.mts'))
    })
  })

  it('should keep the generated declaration first in `include`', async () => {
    const { tsConfig, nodeTsConfig, sharedTsConfig, serverTsConfig, legacyTsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: {
        tsConfig: { include: ['../global/**/*.ts'] },
        appTsConfig: { include: ['../test/**/*.ts'] },
        nodeTsConfig: { include: ['../node/**/*.ts'] },
        sharedTsConfig: { include: ['../shared-extra/**/*.ts'] },
        serverTsConfig: { include: ['../server-extra/**/*.ts'] },
      },
    }))
    expect(tsConfig.include?.slice(0, 3)).toEqual(['./nuxt.d.ts', '../test/**/*.ts', '../global/**/*.ts'])
    expect(legacyTsConfig.include?.[0]).toBe('./nuxt.d.ts')
    expect(nodeTsConfig.include?.slice(0, 2)).toEqual(['./nuxt.node.d.ts', '../node/**/*.ts'])
    expect(sharedTsConfig.include?.slice(0, 2)).toEqual(['./nuxt.shared.d.ts', '../shared-extra/**/*.ts'])
    expect(serverTsConfig.include?.slice(0, 2)).toEqual(['./nuxt.server.d.ts', '../server-extra/**/*.ts'])
  })

  it('should keep the generated declaration first in `files`', async () => {
    const { tsConfig, legacyTsConfig } = await _generateTypes(mockNuxtWithOptions({
      typescript: { tsConfig: { files: ['../global/extra.d.ts'] } },
    }))
    expect(tsConfig.files).toEqual(['./nuxt.d.ts', '../global/extra.d.ts'])
    expect(legacyTsConfig.files).toEqual(['./nuxt.d.ts', '../global/extra.d.ts'])
  })

  it('should keep a `files` entry on another drive absolute', async () => {
    const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
      buildDir: 'C:/my-app/.nuxt',
      typescript: { tsConfig: { files: ['D:/shared/extra.d.ts'] } },
    }))
    expect(tsConfig.files).toEqual(['./nuxt.d.ts', 'D:/shared/extra.d.ts'])
  })

  it('should rewrite `paths` substitutions so TS resolves them to declarations', async () => {
    const fixtureAliases = {
      'nitro/h3': `${typesFixtureDir}/h3.d.mts`,
      'nitro/h3-cjs': `${typesFixtureDir}/h3.d.cts`,
      'nitro/util-ts': `${typesFixtureDir}/util.ts`,
      'nitro/cjs-src': `${typesFixtureDir}/cjs-src.cts`,
      'nitro/runtime-with-dts': `${typesFixtureDir}/runtime.mjs`,
      'nitro/h3-runtime': `${typesFixtureDir}/h3-runtime.mjs`,
      'nitro/cache-lonely': `${typesFixtureDir}/cache.mjs`,
    }
    const nuxt = mockNuxtWithOptions({ alias: fixtureAliases })
    nuxt.callHook = ((name: string, ctx: unknown) => {
      if (name === 'prepare:types') {
        const { tsConfig } = ctx as { tsConfig: { compilerOptions: { paths: Record<string, string[]> } } }
        for (const [alias, target] of Object.entries(fixtureAliases)) {
          tsConfig.compilerOptions.paths[`${alias}-hooked`] = [target]
        }
      }
      return Promise.resolve()
    }) as Nuxt['callHook']

    const { tsConfig } = await _generateTypes(nuxt)
    const paths = tsConfig.compilerOptions?.paths ?? {}

    const expectations: Record<string, RegExp> = {
      // declaration files are preserved as-is
      'nitro/h3': /\/h3\.d\.mts$/,
      'nitro/h3-cjs': /\/h3\.d\.cts$/,
      // `.ts` is in TS's extensionless retry list; strip so a sibling `.d.ts` could be found
      'nitro/util-ts': /\/util$/,
      // `.cts` is not in the retry list and has no declaration sibling; preserved literally
      'nitro/cjs-src': /\/cjs-src\.cts$/,
      // `.mjs` with a sibling `.d.ts` strips so TS retries `.d.ts`
      'nitro/runtime-with-dts': /\/runtime$/,
      // `.mjs` with a sibling `.d.mts` rewrites to the declaration directly
      'nitro/h3-runtime': /\/h3-runtime\.d\.mts$/,
      // `.mjs` with no declarations is preserved literally (TS7016 beats TS2307)
      'nitro/cache-lonely': /\/cache\.mjs$/,
    }

    for (const [alias, pattern] of Object.entries(expectations)) {
      expect(paths[alias]?.[0], `alias-loop substitution for ${alias}`).toMatch(pattern)
      expect(paths[`${alias}-hooked`]?.[0], `resolveConfig substitution for ${alias}-hooked`).toMatch(pattern)
    }
  })

  it('should fall back to `.d.mts` declarations for an alias to a directory that holds them', async () => {
    await withTempDir({
      'node_modules/pkg/dist/app/index.mjs': 'export {}',
      'node_modules/pkg/dist/app/index.d.mts': 'export {}',
      'src/index.ts': 'export {}',
    }, async (dir) => {
      const nuxt = mockNuxtWithOptions({
        rootDir: dir,
        srcDir: dir,
        buildDir: join(dir, '.nuxt'),
        modulesDir: [join(dir, 'node_modules')],
        alias: { '#esm': join(dir, 'node_modules/pkg/dist/app/'), '#src': join(dir, 'src/') },
        _layers: [{ config: { rootDir: dir, srcDir: dir } }],
      } as NuxtConfig)

      const { tsConfig, serverTsConfig } = await _generateTypes(nuxt)

      for (const config of [tsConfig, serverTsConfig]) {
        const paths = config.compilerOptions?.paths
        expect(paths?.['#esm']).toEqual(['../node_modules/pkg/dist/app', '../node_modules/pkg/dist/app/index.d.mts'])
        expect(paths?.['#esm/*']).toEqual(['../node_modules/pkg/dist/app/*', '../node_modules/pkg/dist/app/*.d.mts', '../node_modules/pkg/dist/app/*/index.d.mts'])
        expect(paths?.['#src']).toEqual(['../src'])
        expect(paths?.['#src/*']).toEqual(['../src/*'])
      }
    })
  })

  it('should add #build after #components to paths', async () => {
    const { tsConfig } = await _generateTypes(mockNuxtWithOptions({
      alias: {
        '~': '/my-app',
        '@': '/my-app',
        'some-custom-alias': '/my-app/some-alias',
        '#build': './build-dir',
        '#build/*': './build-dir/*',
        '#imports': './imports',
        '#components': './components',
      },
    }))

    expect(tsConfig.compilerOptions?.paths).toMatchObject({
      '~': [
        '..',
      ],
      'some-custom-alias': [
        '../some-alias',
      ],
      '@': [
        '..',
      ],
      '#imports': [
        './imports',
      ],
      '#components': [
        './components',
      ],
      '#build': [
        './build-dir',
      ],
      '#build/*': [
        './build-dir/*',
      ],
    })
  })

  // https://github.com/nuxt/nuxt/issues/33528
  it('should sort aliases pointing into layer directories before ~ and @', async () => {
    const nuxt = mockNuxtWithOptions({
      alias: {
        '@': '/my-app/',
        '#build': '/my-app/.nuxt/',
        'vue': '/my-app/node_modules/vue/',
        '#layers/foo': '/my-app/layers/foo/',
        '@layer-foo': '/my-app/layers/foo/app/',
      },
      typescript: {
        hoist: ['vue'],
      },
    })
    nuxt.options._layers = [
      ...nuxt.options._layers,
      { config: { rootDir: '/my-app/layers/foo', srcDir: '/my-app/layers/foo/app' }, cwd: '/my-app/layers/foo', configFile: '/my-app/layers/foo/nuxt.config.ts' },
    ]

    const { tsConfig } = await _generateTypes(nuxt)
    const pathKeys = Object.keys(tsConfig.compilerOptions?.paths ?? {})

    expect(pathKeys.indexOf('vue')).toBeLessThan(pathKeys.indexOf('@layer-foo'))
    expect(pathKeys.indexOf('@layer-foo')).toBeLessThan(pathKeys.indexOf('#layers/foo'))
    expect(pathKeys.indexOf('#layers/foo')).toBeLessThan(pathKeys.indexOf('~'))
    expect(pathKeys.indexOf('#layers/foo')).toBeLessThan(pathKeys.indexOf('@'))
    expect(pathKeys.indexOf('@layer-foo')).toBeLessThan(pathKeys.indexOf('~'))
    expect(pathKeys.indexOf('@layer-foo')).toBeLessThan(pathKeys.indexOf('@'))
    expect(pathKeys.filter(key => key.startsWith('#build')).at(-1)).toBe(pathKeys.at(-1))
  })

  it('should not treat ~ and @ as layer aliases when a layer contains the root directory', async () => {
    const nuxt = mockNuxtWithOptions({
      rootDir: '/repo/apps/web',
      srcDir: '/repo/apps/web',
      buildDir: '/repo/apps/web/.nuxt',
      alias: {
        '~': '/repo/apps/web/',
        '@': '/repo/apps/web/',
        '#layers/base': '/repo/',
        '#layers/foo': '/repo/apps/web/layers/foo/',
      },
    })
    nuxt.options._layers = [
      { config: { rootDir: '/repo/apps/web', srcDir: '/repo/apps/web' }, cwd: '/repo/apps/web', configFile: '/repo/apps/web/nuxt.config.ts' },
      { config: { rootDir: '/repo', srcDir: '/repo' }, cwd: '/repo', configFile: '/repo/nuxt.config.ts' },
      { config: { rootDir: '/repo/apps/web/layers/foo', srcDir: '/repo/apps/web/layers/foo' }, cwd: '/repo/apps/web/layers/foo', configFile: '/repo/apps/web/layers/foo/nuxt.config.ts' },
    ] as typeof nuxt.options._layers

    const { tsConfig } = await _generateTypes(nuxt)
    const pathKeys = Object.keys(tsConfig.compilerOptions?.paths ?? {})

    expect(pathKeys.indexOf('#layers/foo')).toBeLessThan(pathKeys.indexOf('~'))
    expect(pathKeys.indexOf('#layers/foo')).toBeLessThan(pathKeys.indexOf('@'))
    expect(pathKeys.indexOf('#layers/foo')).toBeLessThan(pathKeys.indexOf('#layers/base'))
  })
})

describe('resolveLayerPaths', async () => {
  const repoRoot = await findWorkspaceDir()

  it('should respect custom nuxt options', async () => {
    const nuxtOptions = await loadNuxtConfig({
      cwd: repoRoot,
      overrides: {
        _prepare: true,
        srcDir: 'app',
        dir: {
          modules: 'custom-modules',
          shared: 'custom-shared',
        },
      },
    })
    const [layer] = getLayerDirectories({ options: nuxtOptions } as Nuxt)
    const paths = resolveLayerPaths(layer!, nuxtOptions.buildDir)
    expect(paths).toMatchInlineSnapshot(`
      {
        "globalDeclarations": [
          "../*.d.ts",
          "../layers/*/*.d.ts",
        ],
        "node": [
          "../custom-modules/*.mjs",
          "../custom-modules/*.js",
          "../custom-modules/*.cjs",
          "../custom-modules/*.mts",
          "../custom-modules/*.ts",
          "../custom-modules/*.cts",
          "../custom-modules/*.tsx",
          "../custom-modules/*.jsx",
          "../nuxt.config.*",
          "../.config/nuxt.*",
          "../layers/*/nuxt.config.*",
          "../layers/*/.config/nuxt.*",
          "../layers/*/modules/*.mjs",
          "../layers/*/modules/*.js",
          "../layers/*/modules/*.cjs",
          "../layers/*/modules/*.mts",
          "../layers/*/modules/*.ts",
          "../layers/*/modules/*.cts",
          "../layers/*/modules/*.tsx",
          "../layers/*/modules/*.jsx",
          "../layers/*/modules/*/*.mjs",
          "../layers/*/modules/*/*.js",
          "../layers/*/modules/*/*.cjs",
          "../layers/*/modules/*/*.mts",
          "../layers/*/modules/*/*.ts",
          "../layers/*/modules/*/*.cts",
          "../layers/*/modules/*/*.tsx",
          "../layers/*/modules/*/*.jsx",
        ],
        "nuxt": [
          "../app/**/*",
          "../custom-modules/*/runtime/**/*",
          "../test/nuxt/**/*",
          "../tests/nuxt/**/*",
          "../layers/*/app/**/*",
          "../layers/*/modules/*/runtime/**/*",
        ],
        "server": [
          "../server/**/*",
          "../custom-modules/*/runtime/server/**/*",
          "../layers/*/server/**/*",
          "../layers/*/modules/*/runtime/server/**/*",
        ],
        "shared": [
          "../custom-shared/**/*",
          "../custom-modules/*/shared/**/*",
          "../layers/*/shared/**/*",
        ],
        "sharedDeclarations": [
          "../custom-shared/**/*.d.ts",
          "../custom-modules/*/shared/**/*.d.ts",
          "../layers/*/shared/**/*.d.ts",
        ],
      }
    `)
  })
})

describe('writeTypes', () => {
  it('should only write missing types when building into a relocated build directory', async () => {
    const [missing, ...existing] = ['tsconfig.app.json', 'tsconfig.json', 'tsconfig.server.json', 'tsconfig.node.json', 'tsconfig.shared.json', 'nuxt.d.ts', 'nuxt.node.d.ts', 'nuxt.shared.d.ts', 'nuxt.server.d.ts']
    await withTempDir(Object.fromEntries(existing.map(file => [`.nuxt/${file}`, '{}'])), async (rootDir) => {
      const typesDir = join(rootDir, '.nuxt')
      await writeTypes(mockNuxtWithOptions({
        rootDir,
        srcDir: rootDir,
        buildDir: join(rootDir, 'node_modules/.cache/nuxt/.nuxt'),
        typesDir,
        dev: false,
      }))
      expect(await readFile(join(typesDir, missing!), 'utf8')).not.toBe('{}')
      for (const file of existing) {
        expect(await readFile(join(typesDir, file), 'utf8')).toBe('{}')
      }
    })
  })

  it('should retry transient rename failures without removing the destination', async () => {
    await withTempDir({}, async (rootDir) => {
      const buildDir = join(rootDir, '.nuxt')
      const nuxt = mockNuxtWithOptions({ rootDir, srcDir: rootDir, buildDir, dev: true })
      await writeTypes(nuxt)
      const path = join(buildDir, 'tsconfig.json')
      const existing = await readFile(path, 'utf8')
      const rename = fsp.rename.bind(fsp)
      let attempts = 0
      const spy = vi.spyOn(fsp, 'rename').mockImplementation(async (source, destination) => {
        if (destination === path && ++attempts < 3) {
          expect(await readFile(path, 'utf8')).toBe(existing)
          throw Object.assign(new Error('File is locked'), { code: 'EPERM' })
        }
        await rename(source, destination)
      })
      try {
        nuxt.options.alias.changing = join(rootDir, 'changed')
        await writeTypes(nuxt)
      } finally {
        spy.mockRestore()
      }
      expect(attempts).toBe(3)
      expect(await readFile(path, 'utf8')).not.toBe(existing)
      expect((await readdir(buildDir)).filter(file => file.endsWith('.tmp'))).toEqual([])
    })
  })

  it('should never expose a partially written tsconfig to concurrent readers', async () => {
    await withTempDir({}, async (rootDir) => {
      const buildDir = join(rootDir, '.nuxt')
      const nuxt = mockNuxtWithOptions({ rootDir, srcDir: rootDir, buildDir, dev: true })
      await writeTypes(nuxt)

      const state = new Int32Array(new SharedArrayBuffer(4))
      const reader = new Worker(`
        const { readFileSync } = require('node:fs')
        const { parentPort, workerData } = require('node:worker_threads')
        const state = new Int32Array(workerData.state)
        let activeReads = 0
        let invalid = 0
        let stopped = false
        parentPort.on('message', () => { stopped = true })
        function poll () {
          const active = Atomics.load(state, 0) === 1
          try { JSON.parse(readFileSync(workerData.path, 'utf8')) } catch { invalid++ }
          if (active) { activeReads++ }
          if (stopped) { parentPort.postMessage({ activeReads, invalid }) } else { setImmediate(poll) }
        }
        parentPort.postMessage('ready')
        poll()
      `, { eval: true, workerData: { path: join(buildDir, 'tsconfig.json'), state: state.buffer } })

      try {
        expect(await once(reader, 'message')).toEqual(['ready'])
        Atomics.store(state, 0, 1)
        for (let i = 0; i < 50; i++) {
          nuxt.options.alias.changing = join(rootDir, 'aliases', String(i))
          await writeTypes(nuxt)
        }
        Atomics.store(state, 0, 0)
        const result = await new Promise<{ activeReads: number, invalid: number }>((resolve, reject) => {
          reader.once('error', reject)
          reader.once('message', resolve)
          reader.postMessage('stop')
        })
        expect(result.activeReads).toBeGreaterThan(0)
        expect(result.invalid).toBe(0)
      } finally {
        await reader.terminate()
      }
    })
  })
})
