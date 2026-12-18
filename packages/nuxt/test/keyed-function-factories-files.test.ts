import { mkdir, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { basename, dirname, join, relative } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import type { VitestPluginContext } from 'vitest/node'
import type { FSWatcher } from 'vite'
import { addImports, addImportsDir, addKeyedComposableFactoryFiles, defineNuxtModule } from '@nuxt/kit'
import { buildDiagnostics } from '@nuxt/kit/internal'
import type { KeyedFunction, Nuxt, NuxtConfig, NuxtModule } from '@nuxt/schema'

import { createApp, generateApp } from '../src/core/app.ts'
import { build, loadNuxt } from '../src/index.ts'

type CacheKeyGenerator = Parameters<VitestPluginContext['defineCacheKeyGenerator']>[0]

const repoRoot = await findWorkspaceDir()
// outside of `node_modules`, so that the fixture app is auto-imported like a real one
const fixturesDir = join(repoRoot, '.test/keyed-factory-files')
afterAll(() => rm(fixturesDir, { recursive: true, force: true, maxRetries: 3 }))

// each factory with a valid call of the composable it creates, and that call with an injected key
const factories = [
  { factory: 'createUseFetch', source: '#app/composables/fetch', call: `useAPI('/foo')`, keyedCall: /useAPI\('\/foo', '\$[\w-]+' \/\* nuxt-injected \*\/\)/ },
  { factory: 'createUseAsyncData', source: '#app/composables/asyncData', call: `useAPI(() => Promise.resolve('foo'))`, keyedCall: /useAPI\(\(\) => Promise\.resolve\('foo'\), '\$[\w-]+' \/\* nuxt-injected \*\/\)/ },
] as const

const useAPISource = `import { createUseFetch } from '#app/composables/fetch'
export const useAPI = createUseFetch({ baseURL: '/api' })
`

async function createProject (files: Record<string, string>) {
  const rootDir = join(fixturesDir, randomUUID())
  onTestFinished(() => rm(rootDir, { recursive: true, force: true }))
  for (const [name, contents] of Object.entries({ 'nuxt.config.ts': 'export default {}', ...files })) {
    await mkdir(dirname(join(rootDir, name)), { recursive: true })
    await writeFile(join(rootDir, name), contents)
  }
  return rootDir
}

type TestModule = (rootDir: string) => NuxtModule

function createModule (setup: (rootDir: string) => void): TestModule {
  return rootDir => defineNuxtModule({
    meta: { name: 'keyed-factory-files-test' },
    setup: () => setup(rootDir),
  })
}

const registerFiles = (files: (rootDir: string) => string | string[]) => createModule(root => addKeyedComposableFactoryFiles(files(root)))

async function loadProject (rootDir: string, module: TestModule, overrides: NuxtConfig = {}) {
  const nuxt = await loadNuxt({
    cwd: rootDir,
    overrides: {
      logLevel: 'silent',
      ...overrides,
      modules: [module(rootDir)],
    },
  })
  onTestFinished(() => nuxt.close())
  const app = nuxt.apps.default = createApp(nuxt)
  await generateApp(nuxt, app)
  await nuxt.callHook('build:before')

  return { nuxt, ...inspectProject(nuxt, rootDir) }
}

function inspectProject (nuxt: Nuxt, rootDir: string) {
  const factoryKeyedComposables = () => nuxt.options.optimization.keyedComposables
    .filter(f => typeof f.source === 'string' && f.source.startsWith(rootDir))

  const config = { plugins: [] as any[] }
  const plugins = Promise.resolve(nuxt.callHook('vite:extend', { config } as any)).then(() => config.plugins.flat() as any[])

  // read the keyed functions the transform plugin currently sees (used for HMR assertions)
  const transformKeyedFunctions = async () => {
    let generator: CacheKeyGenerator | undefined
    ;(await plugins).find(plugin => plugin?.name === 'nuxt:compiler:keyed-functions')
      .configureVitest({ defineCacheKeyGenerator: (g: CacheKeyGenerator) => { generator = g } })
    const key = generator!({ id: join(rootDir, 'app/app.vue') } as Parameters<CacheKeyGenerator>[0]) as string
    return (JSON.parse(key) as KeyedFunction[]).filter(f => typeof f.source === 'string' && f.source.startsWith(rootDir))
  }

  // run a file through the auto-import and keyed function transforms in their registration order,
  // honouring their filters as the bundler does
  const pipeline = ['nuxt:imports-transform', 'nuxt:compiler:keyed-function-factories', 'nuxt:compiler:keyed-functions']
  const transform = async (id: string) => {
    let code = await readFile(id, 'utf-8')
    for (const plugin of (await plugins).filter(p => pipeline.includes(p?.name))) {
      if (plugin.transformInclude && !plugin.transformInclude(id)) { continue }
      const { filter, handler } = typeof plugin.transform === 'function' ? { filter: undefined, handler: plugin.transform } : plugin.transform
      if (filter && (!matchesFilter(filter.id, id) || !matchesFilter(filter.code, code))) { continue }
      const result = await handler.call({}, code, id)
      code = typeof result === 'string' ? result : result?.code ?? code
    }
    return code
  }

  return { factoryKeyedComposables, transformKeyedFunctions, transform }
}

type Filter = RegExp | RegExp[] | { include?: RegExp | RegExp[], exclude?: RegExp | RegExp[] } | undefined
function matchesFilter (filter: Filter, value: string) {
  const test = (patterns: RegExp | RegExp[]) => [patterns].flat().some(p => p.test(value))
  if (!filter) { return true }
  if (filter instanceof RegExp || Array.isArray(filter)) { return test(filter) }
  return (!filter.exclude || !test(filter.exclude)) && (!filter.include || test(filter.include))
}

const INJECTED_KEY_RE = /'\$[\w-]+' \/\* nuxt-injected \*\//

describe('addKeyedComposableFactoryFiles', () => {
  it('scans registered files outside of the composables directories', async () => {
    const rootDir = await createProject({ 'my-module/runtime/useAPI.ts': useAPISource })
    const { factoryKeyedComposables } = await loadProject(rootDir, registerFiles(root => join(root, 'my-module/runtime/useAPI.ts')))

    expect(factoryKeyedComposables()).toEqual([
      { name: 'useAPI', source: join(rootDir, 'my-module/runtime/useAPI.ts'), argumentLength: 3 },
    ])
  })

  it('resolves aliases and extensions, and deduplicates files', async () => {
    const rootDir = await createProject({
      'my-module/runtime/useAPI.ts': useAPISource,
      'app/composables/useOther.ts': `import { createUseFetch } from '#app/composables/fetch'\nexport const useOther = createUseFetch()\n`,
    })
    const { factoryKeyedComposables } = await loadProject(rootDir, registerFiles(root => [
      join(root, 'my-module/runtime/useAPI.ts'),
      join(root, 'my-module/runtime/useAPI'),
      '~~/my-module/runtime/useAPI.ts',
      // already part of the `composables/` scan
      '~/composables/useOther',
    ]))

    expect(factoryKeyedComposables()).toEqual(expect.arrayContaining([
      { name: 'useAPI', source: join(rootDir, 'my-module/runtime/useAPI.ts'), argumentLength: 3 },
      { name: 'useOther', source: join(rootDir, 'app/composables/useOther.ts'), argumentLength: 3 },
    ]))
    expect(factoryKeyedComposables()).toHaveLength(2)
  })

  it('does not scan registered files when `compiler.scan` is disabled', async () => {
    const rootDir = await createProject({ 'my-module/runtime/useAPI.ts': useAPISource })
    const { factoryKeyedComposables } = await loadProject(rootDir, registerFiles(root => join(root, 'my-module/runtime/useAPI.ts')), { compiler: { scan: false } })

    expect(factoryKeyedComposables()).toEqual([])
  })

  it.each(['my-module/runtime/missing.ts', 'my-module/runtime/missing'])('reports a registered file that does not exist (%s)', async (file) => {
    const rootDir = await createProject({})
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1006').mockImplementation(() => undefined as any)
    onTestFinished(() => report.mockRestore())

    const { factoryKeyedComposables } = await loadProject(rootDir, registerFiles(root => join(root, file)))

    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ file: expect.stringContaining(file) }))
    expect(factoryKeyedComposables()).toEqual([])
  })

  // registered paths that are not JS/TS files must be neither scanned nor handed to the watcher
  describe('only registers JavaScript and TypeScript files', () => {
    async function loadWatched (files: Record<string, string>, registered: string[], setup?: (rootDir: string) => Promise<void>) {
      const rootDir = await createProject(files)
      await setup?.(rootDir)
      const { nuxt, factoryKeyedComposables } = await loadProject(rootDir, registerFiles(root => registered.map(file => join(root, file))), { dev: true, experimental: { watcher: 'builder' } })
      // other `vite:serverCreated` handlers (such as Nitro's) only need a server that tolerates being used
      const noop: any = new Proxy(() => noop, { get: (_, key) => key === 'then' ? undefined : noop })
      const tolerant = <T extends object>(target: T): T => new Proxy(target, { get: (t, key) => key in t ? t[key as keyof T] : noop })
      const add = vi.fn()
      // the deprecated `env` argument matches what the Vite builder passes
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      await nuxt.callHook('vite:serverCreated', tolerant({ watcher: tolerant({ add }) }) as any, { isClient: true, isServer: true })
      return { rootDir, watched: add.mock.calls.flat(2), scanned: () => factoryKeyedComposables().map(f => f.source) }
    }

    it.each([
      ['a directory without an index file', 'NUXT_B1006', { 'my-module/runtime/composables/useAPI.ts': useAPISource }, 'my-module/runtime/composables'],
      ['a file that does not exist', 'NUXT_B1006', {}, 'my-module/runtime/missing.ts'],
      ['a file with an unsupported extension', 'NUXT_B1041', { 'my-module/runtime/useAPI.vue': `<script setup lang="ts">\n${useAPISource}</script>\n` }, 'my-module/runtime/useAPI.vue'],
    ] as const)('ignores and reports %s', async (_, code, files, registered) => {
      const report = vi.spyOn(buildDiagnostics, code).mockImplementation(() => undefined as any)
      onTestFinished(() => report.mockRestore())

      const { watched, scanned } = await loadWatched(files, [registered])

      expect(report).toHaveBeenCalledTimes(1)
      expect(report).toHaveBeenCalledWith(expect.objectContaining({ file: expect.stringContaining(registered) }))
      expect(watched).toEqual([])
      expect(scanned()).toEqual([])
    })

    it('ignores and reports a path that cannot be inspected, without failing the build', async () => {
      const report = vi.spyOn(buildDiagnostics, 'NUXT_B1006').mockImplementation(() => undefined as any)
      onTestFinished(() => report.mockRestore())

      // a symbolic link to itself makes `stat` fail with `ELOOP`
      const registered = 'my-module/runtime/loop.ts'
      const { watched, scanned } = await loadWatched({}, [registered], async (rootDir) => {
        await mkdir(dirname(join(rootDir, registered)), { recursive: true })
        await symlink(join(rootDir, registered), join(rootDir, registered))
      })

      expect(report).toHaveBeenCalledTimes(1)
      expect(report).toHaveBeenCalledWith({ file: expect.stringContaining(registered), cause: expect.objectContaining({ code: 'ELOOP' }) })
      expect(watched).toEqual([])
      expect(scanned()).toEqual([])
    })

    it('scans and watches JavaScript and TypeScript files', async () => {
      const { rootDir, watched, scanned } = await loadWatched({
        'my-module/runtime/useAPI.ts': useAPISource,
        'my-module/runtime/useOther.mjs': useAPISource.replace('useAPI', 'useOther'),
        'node_modules/some-module/dist/useThird.js': useAPISource.replace('useAPI', 'useThird'),
      }, ['my-module/runtime/useAPI', 'my-module/runtime/useOther.mjs', 'node_modules/some-module/dist/useThird'])

      const files = ['my-module/runtime/useAPI.ts', 'my-module/runtime/useOther.mjs', 'node_modules/some-module/dist/useThird.js'].map(f => join(rootDir, f))
      expect(scanned()).toEqual(files)
      // `node_modules` is not watched, consistent with the rest of Nuxt
      expect(watched).toEqual(files.slice(0, 2))
    })
  })

  describe.each(factories)('injects keys into calls of composables created with $factory', ({ factory, source, call, keyedCall }) => {
    const composable = `import { ${factory} } from '${source}'\nexport const useAPI = ${factory}()\n`
    const caller = `export const result = ${call}\n`

    it.each([
      ['addImportsDir', (root: string) => addImportsDir(join(root, 'my-module/runtime/composables'))],
      ['addImports', (root: string) => addImports({ name: 'useAPI', from: join(root, 'my-module/runtime/composables/useAPI') })],
    ])('exposed with %s', async (_, expose) => {
      const files = {
        'my-module/runtime/composables/useAPI.ts': composable,
        'app/utils/caller.ts': caller,
      }

      // without registering the file, the call is left untouched
      const unregistered = await loadProject(await createProject(files), createModule(root => expose(root)))
      const unregisteredRoot = unregistered.nuxt.options.rootDir
      expect(await unregistered.transform(join(unregisteredRoot, 'app/utils/caller.ts'))).not.toMatch(INJECTED_KEY_RE)

      const rootDir = await createProject(files)
      const { transform } = await loadProject(rootDir, createModule((root) => {
        expose(root)
        addKeyedComposableFactoryFiles(join(root, 'my-module/runtime/composables/useAPI.ts'))
      }))

      const callerOutput = await transform(join(rootDir, 'app/utils/caller.ts'))
      expect(callerOutput).toContain(`import { useAPI } from '${join(rootDir, 'my-module/runtime/composables/useAPI')}`)
      expect(callerOutput).toMatch(keyedCall)
      // the factory macro is replaced with the actual factory
      expect(await transform(join(rootDir, 'my-module/runtime/composables/useAPI.ts'))).toContain(`${factory}.__nuxt_factory()`)
    })

    it('in a module published under the `@nuxt` scope', async () => {
      const file = 'node_modules/@nuxt/example/dist/runtime/composables/useAPI.js'
      const rootDir = await createProject({ [file]: composable, 'app/utils/caller.ts': caller })
      const { transform, factoryKeyedComposables } = await loadProject(rootDir, createModule((root) => {
        addImports({ name: 'useAPI', from: join(root, file) })
        addKeyedComposableFactoryFiles(join(root, file))
      }))

      expect(factoryKeyedComposables()).toEqual([{ name: 'useAPI', source: join(rootDir, file), argumentLength: 3 }])
      expect(await transform(join(rootDir, file))).toContain(`${factory}.__nuxt_factory()`)
      expect(await transform(join(rootDir, 'app/utils/caller.ts'))).toMatch(keyedCall)
    })
  })

  it('leaves unregistered factories in `@nuxt` scoped modules alone', async () => {
    const file = 'node_modules/@nuxt/example/dist/runtime/composables/useAPI.js'
    const rootDir = await createProject({ [file]: useAPISource, 'node_modules/@nuxt/example/dist/runtime/other.js': useAPISource })
    const { transform } = await loadProject(rootDir, registerFiles(root => join(root, file)))

    expect(await transform(join(rootDir, 'node_modules/@nuxt/example/dist/runtime/other.js'))).toBe(useAPISource)
  })

  it('updates keyed functions when a registered file changes or is removed in dev', async () => {
    const rootDir = await createProject({ 'my-module/runtime/useAPI.ts': useAPISource })
    const file = join(rootDir, 'my-module/runtime/useAPI.ts')
    const { nuxt, transformKeyedFunctions } = await loadProject(rootDir, registerFiles(() => file), { dev: true })
    const relativePath = relative(nuxt.options.srcDir, file)

    expect((await transformKeyedFunctions()).map(f => f.name)).toEqual(['useAPI'])

    await writeFile(file, `${useAPISource}export const useOtherAPI = createUseFetch()\n`)
    await nuxt.callHook('builder:watch', 'change', relativePath)
    expect((await transformKeyedFunctions()).map(f => f.name)).toEqual(['useAPI', 'useOtherAPI'])

    await unlink(file)
    await nuxt.callHook('builder:watch', 'unlink', relativePath)
    expect(await transformKeyedFunctions()).toEqual([])

    await writeFile(file, useAPISource)
    await nuxt.callHook('builder:watch', 'add', relativePath)
    expect((await transformKeyedFunctions()).map(f => f.name)).toEqual(['useAPI'])
  })

  it('watches registered files outside of the source directory with the builder watcher', { timeout: 60_000 }, async () => {
    const rootDir = await createProject({
      'app/app.vue': '<template><div /></template>',
      'my-module/runtime/useAPI.ts': useAPISource,
    })
    const file = join(rootDir, 'my-module/runtime/useAPI.ts')
    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        logLevel: 'silent',
        dev: true,
        experimental: { watcher: 'builder' },
        vite: { cacheDir: join(rootDir, 'node_modules/.cache/vite') },
        modules: [registerFiles(() => file)(rootDir)],
      },
    })
    onTestFinished(() => nuxt.close())
    // registered after the compiler module's handler, which adds the file to the watcher
    let watcher: FSWatcher | undefined
    nuxt.hook('vite:serverCreated', (server) => { watcher = server.watcher })

    await build(nuxt)
    const { transformKeyedFunctions } = inspectProject(nuxt, rootDir)
    expect((await transformKeyedFunctions()).map(f => f.name)).toEqual(['useAPI'])

    // chokidar registers added paths asynchronously; it lists a file as watched in the same step
    // that it starts watching it, so a single write after this is reported
    await vi.waitFor(() => expect(watcher?.getWatched()[dirname(file)]).toContain(basename(file)), { timeout: 8000 })

    await writeFile(file, `${useAPISource}export const useOtherAPI = createUseFetch()\n`)
    await vi.waitFor(async () => {
      expect((await transformKeyedFunctions()).map(f => f.name)).toEqual(['useAPI', 'useOtherAPI'])
    }, { timeout: 8000 })
  })
})
