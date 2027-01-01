import { execFile, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { RUNTIME_FILE_RE, getNativeRuntimeApi } from '@nuxt/kit/internal'
import type { NativeManifest } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import { basename, join, normalize } from 'pathe'
import { and, code, exclude, id, include, moduleType } from 'rolldown/filter'
import { parseSync } from 'rolldown/utils'
import { glob } from 'tinyglobby'
import type { DevEnvironment, Plugin, ViteDevServer } from 'vite'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { NativeRuntimePlugin } from '../src/plugins/native-runtime.ts'
import { getRuntimeImports, transformWithPlugins } from '../src/utils/runtime-modules.ts'
import { writeFiles } from './utils.ts'

const root = normalize(await realpath(await mkdtemp(join(tmpdir(), 'nuxt-native-runtime-'))))
const temporaryDir = join(root, 'tmp')
await mkdir(temporaryDir)
for (const name of ['TMPDIR', 'TEMP', 'TMP']) { vi.stubEnv(name, temporaryDir) }
afterAll(async () => {
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

// not replaced in this file by the test config
const META = ['import', 'meta'].join('.')

const nuxtSrc = fileURLToPath(new URL('../../nuxt/src', import.meta.url))

describe('RUNTIME_FILE_RE', () => {
  it.each(['nuxt.mjs', 'nuxt.js', 'nuxt.ts', 'payload.server.mjs'])('matches %s', name => expect(name).toMatch(RUNTIME_FILE_RE))
  it.each(['nuxt.d.ts', 'nuxt-root.d.vue.ts', 'nuxt-root.vue', 'payload.client.mjs'])('does not match %s', name => expect(name).not.toMatch(RUNTIME_FILE_RE))
})

describe('transformWithPlugins', () => {
  const transform = (filter: unknown) => transformWithPlugins({ config: { root: '/' }, plugins: [{ name: 'test', transform: { filter, handler: () => 'changed' } } as Plugin] }, 'export {}', '/nuxt/dist/app/nuxt.mjs', () => true)

  it.each([
    [{ id: /\.mjs$/ }, 'changed'],
    [{ id: { exclude: /nuxt/ } }, 'export {}'],
    [{ id: '**/nuxt/dist/**' }, 'changed'],
    [{ id: 'nuxt' }, 'export {}'],
    [{ code: 'export' }, 'changed'],
    [{ moduleType: ['css'] }, 'export {}'],
    [[include(id(/\.mjs$/))], 'changed'],
    [[exclude(id(/nuxt/)), include(id(/\.mjs$/))], 'export {}'],
    [[include(and(id(/\.mjs$/), code('import')))], 'export {}'],
    [[include(moduleType('js'))], 'changed'],
  ])('applies the filter %j', async (filter, expected) => {
    await expect(transform(filter)).resolves.toBe(expected)
  })
})

describe('getRuntimeImports', () => {
  it('finds an import that follows an export without a source', () => {
    expect(getRuntimeImports('export { a }\nimport b, { c as d } from "./e"')).toEqual([{ id: './e', names: ['c', 'default'] }])
  })

  it('finds the same imports as a parser in each runtime file of Nuxt', async () => {
    const files = await glob(['app/**/*.ts', '*/runtime/**/*.ts', 'runtime/server/**/*.ts', 'server/**/*.ts'], { cwd: nuxtSrc, absolute: true, ignore: ['**/*.d.ts'] })
    expect(files.length).toBeGreaterThan(100)
    vi.spyOn(process, 'emitWarning').mockImplementation(() => {})

    const format = (imports: Array<{ id: string, names: string[] }>) => imports.map(({ id, names }) => `${id} ${[...names].sort().join()}`).sort()
    for (const file of files) {
      const code = stripTypeScriptTypes(await readFile(file, 'utf8'))
      const { module } = parseSync('file.ts', code)
      const toName = (name: { kind: string, name: string | null }) => name.kind === 'Default' ? ['default'] : name.name ? [name.name] : []
      const expected = module.staticImports.map(({ moduleRequest, entries }) => ({ id: moduleRequest.value, names: entries.flatMap(({ importName }) => toName(importName)) }))
      for (const { entries } of module.staticExports) {
        const source = entries.find(entry => entry.moduleRequest)?.moduleRequest
        // a local import that is exported again also has a source
        if (source && !module.staticImports.some(({ moduleRequest }) => moduleRequest.start === source.start)) { expected.push({ id: source.value, names: entries.flatMap(({ importName }) => toName(importName)) }) }
      }
      const actual = getRuntimeImports(code)
      expect(format(actual.filter(({ isDynamic }) => !isDynamic)), file).toEqual(format(expected))

      const dynamic = module.dynamicImports.map(({ moduleRequest }) => code.slice(moduleRequest.start, moduleRequest.end)).filter(id => /^["']/.test(id)).map(id => id.slice(1, -1))
      expect(actual.filter(({ isDynamic }) => isDynamic).map(({ id }) => id), file).toEqual(expect.arrayContaining(dynamic))
    }
  })
})

describe('native loader', () => {
  const loader = new URL('../src/runtime/native-loader.ts', import.meta.url).href

  /** Evaluate `script` in a process with a runtime made of `files`, and return what it assigns to `result`. */
  async function run (name: string, files: Record<string, string>, modules: NativeManifest['modules'], script: string) {
    await writeFiles(join(root, name), files)
    const url = (file: string) => pathToFileURL(join(root, name, file)).href
    const manifest: NativeManifest = {
      id: 'a',
      base: url('runtime/index'),
      directories: [url('runtime/')],
      packages: {},
      modules: { '#app/entry': url('runtime/entry.mjs'), ...modules },
      sources: {},
      meta: { dev: 'true', server: 'true' },
      constants: { __VERSION__: '"1.0.0"' },
    }
    const code = [
      `const loader = await import(${JSON.stringify(loader)})`,
      `const manifest = ${JSON.stringify(manifest)}`,
      'const { writeFileSync } = await import("node:fs")',
      `const directory = ${JSON.stringify(join(root, name))}`,
      'const writeManifest = manifest => writeFileSync(directory + "/" + manifest.id + ".json", JSON.stringify(manifest))',
      'const install = (manifest) => { writeManifest(manifest); loader.install(directory) }',
      `const load = (file, id = 'a') => import(${JSON.stringify(url('runtime/'))} + file + '?nuxt-runtime=' + id)`,
      'let result',
      script,
      'console.log(JSON.stringify(result))',
    ].join('\n')
    const { stdout } = await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', code])
    return JSON.parse(stdout)
  }

  const live = (name = 'default') => ({ names: [name], request: `/@id/${name}`, isLazy: false })

  it('defines the constants that runtime files use', async () => {
    const files = { 'runtime/entry.mjs': 'export { flags } from "./flags"', 'runtime/flags.ts': `export const flags: unknown[] = [${META}.dev, ${META}.client, __VERSION__]` }
    expect(await run('constants', files, {}, `
      install(manifest)
      result = (await load('entry.mjs')).flags
    `)).toEqual([true, null, '1.0.0'])
  })

  it('sets the latest version of a module loaded with Vite before each app is created', async () => {
    const files = { 'runtime/entry.mjs': 'import plugins from "#build/plugins"\nexport default () => plugins' }
    const modules = {
      '#build/plugins': live(),
      'nuxt/internal/entry': { names: ['default'], request: '', isLazy: false, code: 'export { default } from "#app/entry"' },
    }
    expect(await run('live', { ...files, 'runtime/renderer.mjs': 'export { default } from "nuxt/internal/entry"' }, modules, `
      let version = 1
      install(manifest)
      loader.setLoader('a', async id => ({ default: id + version }))
      const { default: createApp } = await load('renderer.mjs')
      result = [await createApp()]
      version = 2
      result.push(await createApp())
    `)).toEqual(['/@id/default1', '/@id/default2'])
  })

  it('updates a module, and the modules that export it again', async () => {
    const config = { names: ['value'], request: '', isLazy: false, code: 'export const value = 1' }
    const files = { 'runtime/entry.mjs': 'import { value } from "#build/reexport"\nexport const read = () => value' }
    const modules = { '#build/config': config, '#build/reexport': { ...config, code: 'export { value } from "#build/config"' } }
    expect(await run('update', files, modules, `
      install(manifest)
      const { read } = await load('entry.mjs')
      result = [read()]
      loader.update('a', { '#build/config': ${JSON.stringify({ ...config, code: 'export const value = 2' })} })
      await loader.loadApp('a')
      result.push(read())
    `)).toEqual([1, 2])
  })

  it('updates a module that imports an alias it did not before', async () => {
    const files = { 'runtime/entry.mjs': 'import { value } from "#build/config"\nexport const read = () => value', 'runtime/state.mjs': 'export const value = 2' }
    const config = { names: ['value'], request: '', isLazy: false, code: 'export const value = 1' }
    expect(await run('alias', files, { '#build/config': config }, `
      install(manifest)
      const { read } = await load('entry.mjs')
      result = [read()]
      loader.update('a', { '#app/state': manifest.modules['#app/entry'].replace('entry', 'state'), '#build/config': ${JSON.stringify({ ...config, code: 'export { value } from "#app/state"' })} })
      await loader.loadApp('a')
      result.push(read())
    `)).toEqual([1, 2])
  })

  it('does not create an app after a module fails to update, until it is fixed', async () => {
    const module = (code: string) => ({ names: ['value'], request: '', isLazy: false, code })
    const files = { 'runtime/entry.mjs': 'import { value as a } from "#build/a"\nimport { value as b } from "#build/b"\nexport const read = () => [a, b]' }
    expect(await run('failed', files, { '#build/a': module('export const value = 1'), '#build/b': module('export const value = 1') }, `
      install(manifest)
      const { read } = await load('entry.mjs')
      loader.update('a', { '#build/a': ${JSON.stringify(module('export { value } from "#build/b"'))}, '#build/b': ${JSON.stringify(module('throw new Error("broken")\nexport const value = 2'))} })
      result = [await loader.loadApp('a').then(() => 'created', error => error.message)]
      loader.update('a', { '#build/b': ${JSON.stringify(module('export const value = 3'))} })
      result.push(await loader.loadApp('a').then(read))
    `)).toEqual(['broken', [3, 3]])
  })

  it('updates a module that computes a value from another', async () => {
    const module = (code: string) => ({ names: ['value'], request: '', isLazy: false, code })
    const derived = module('import { value as b } from "#build/b"\nexport const value = b + 1')
    const files = { 'runtime/entry.mjs': 'import { value as a } from "#build/a"\nexport const read = () => a' }
    expect(await run('derived', files, { '#build/a': derived, '#build/b': module('export const value = 1') }, `
      install(manifest)
      const { read } = await load('entry.mjs')
      result = [read()]
      loader.update('a', { '#build/b': ${JSON.stringify(module('await new Promise(resolve => setTimeout(resolve, 20))\nexport const value = 2'))}, '#build/a': ${JSON.stringify(derived)} })
      await loader.loadApp('a')
      result.push(read())
    `)).toEqual([2, 3])
  })

  it('reports that runtime files could not be evaluated', async () => {
    const files = { 'runtime/entry.mjs': 'import { value } from "#build/config"\nexport { value }' }
    const config = { names: ['value'], request: '', isLazy: false, code: 'throw new Error("broken")\nexport const value = 1' }
    expect(await run('unevaluated', files, { '#build/config': config }, `
      let failures = 0
      install(manifest)
      loader.setLoader('a', async () => ({}), () => failures++)
      result = [await loader.loadApp('a').then(() => 'created', error => error.message), failures]
    `)).toEqual(['broken', 1])
  })

  it('does not create an app if a module fails to update while the app is loading', async () => {
    const module = (code: string) => ({ names: ['value'], request: '', isLazy: false, code })
    const files = { 'runtime/entry.mjs': 'import { value } from "#build/config"\nimport plugins from "#build/plugins"\nexport { value, plugins }' }
    expect(await run('loading', files, { '#build/config': module('export const value = 1'), '#build/plugins': live() }, `
      install(manifest)
      loader.setLoader('a', async () => {
        loader.update('a', { '#build/config': ${JSON.stringify(module('throw new Error("broken")\nexport const value = 2'))} })
        await new Promise(resolve => setTimeout(resolve, 20))
        return { default: [] }
      })
      result = await loader.loadApp('a').then(() => 'created', error => error.message)
    `)).toBe('broken')
  })

  it('supports a module in an import cycle with a runtime file', async () => {
    const files = { 'runtime/entry.mjs': 'import { useRoute as own } from "#build/pages"\nexport const useRoute = () => "route"\nexport const read = () => own()' }
    const modules = { '#build/pages': { names: ['useRoute'], request: '', isLazy: false, code: 'export { useRoute } from "#app/entry"' } }
    expect(await run('cycle', files, modules, `
      install(manifest)
      await loader.loadApp('a')
      result = (await load('entry.mjs')).read()
    `)).toBe('route')
  })

  it('evaluates modules loaded with Vite in the order they are imported', async () => {
    const files = { 'runtime/entry.mjs': 'import "#build/setup"\nimport plugins from "#build/plugins"\nexport const read = () => plugins' }
    expect(await run('order', files, { '#build/setup': { ...live(), names: [], request: 'setup' }, '#build/plugins': live() }, `
      let isSetUp = false
      install(manifest)
      loader.setLoader('a', async (id) => {
        if (id !== 'setup') { return { default: isSetUp } }
        await new Promise(resolve => setTimeout(resolve, 20))
        isSetUp = true
        return {}
      })
      await loader.loadApp('a')
      result = (await load('entry.mjs')).read()
    `)).toBe(true)
  })

  it('waits for a module that is only imported dynamically', async () => {
    const files = { 'runtime/entry.mjs': 'export const read = () => import("#app-manifest").then(module => module.id)' }
    expect(await run('lazy', files, { '#app-manifest': { ...live('id'), isLazy: true } }, `
      install(manifest)
      loader.setLoader('a', async () => ({ id: 'dev' }))
      result = await (await load('entry.mjs')).read()
    `)).toBe('dev')
  })

  it('uses the imports that a manifest has resolved', async () => {
    const files = { 'runtime/entry.mjs': 'export { value } from "package"', 'package.mjs': 'export const value = "resolved"' }
    expect(await run('resolved', files, {}, `
      const entry = manifest.modules['#app/entry']
      install({ ...manifest, imports: { [entry]: { package: new URL('../package.mjs', entry).href } } })
      result = (await load('entry.mjs')).value
    `)).toBe('resolved')
  })

  it('reads a manifest that is written after the loader is installed', async () => {
    const files = { 'runtime/entry.mjs': 'import value from "#build/value"\nexport { value }' }
    expect(await run('later', files, { '#build/value': { names: ['default'], request: '', isLazy: false, code: 'export default __VERSION__' } }, `
      loader.install(directory)
      writeManifest({ ...manifest, id: 'b' })
      result = (await load('entry.mjs', 'b')).value
    `)).toBe('1.0.0')
  })

  it('does not read manifests from the directory of a server that has closed', async () => {
    const files = { 'runtime/entry.mjs': 'export const value = 1', 'closed/b.json': '' }
    expect(await run('closed', files, {}, `
      install(manifest)
      await load('entry.mjs')
      loader.install(directory + '/closed')
      loader.uninstall('closed', directory + '/closed')
      writeFileSync(directory + '/closed/b.json', JSON.stringify({ ...manifest, id: 'b', sources: { [manifest.modules['#app/entry']]: 'export const value = 2' } }))
      result = (await load('entry.mjs', 'b')).value
    `)).toBe(1)
  })

  it('loads the files of a server that has not started when another closes', async () => {
    const files = { 'runtime/entry.mjs': 'export const version = __VERSION__', 'other/b.json': '' }
    expect(await run('uninstalled', files, {}, `
      install(manifest)
      await load('entry.mjs')
      loader.install(directory + '/other')
      writeFileSync(directory + '/other/b.json', JSON.stringify({ ...manifest, id: 'b' }))
      loader.uninstall('a', directory)
      result = (await load('entry.mjs', 'b')).version
    `)).toBe('1.0.0')
  })

  it('uses the path of a runtime file in stack traces', async () => {
    const files = { 'runtime/entry.mjs': `export const flag = ${META}.dev\nexport const { stack } = new Error('trace')` }
    const stack = await run('stack', files, {}, `
      install(manifest)
      result = (await load('entry.mjs')).stack
    `)
    expect(stack).toContain(`${pathToFileURL(join(root, 'stack/runtime/entry.mjs')).href}:2:`)
  })

  it('loads a module that is only imported dynamically again after it has failed', async () => {
    const files = { 'runtime/entry.mjs': 'export const read = () => import("#app-manifest").then(module => module.id, error => error.message)' }
    expect(await run('lazy-failed', files, { '#app-manifest': { ...live('id'), isLazy: true } }, `
      let value = 'broken'
      install(manifest)
      loader.setLoader('a', async () => { if (value.startsWith('broken')) { throw new Error(value) } return { id: value } })
      const { read } = await load('entry.mjs')
      const render = () => loader.loadApp('a').then(read, error => 'not created: ' + error.message)
      result = [await render()]
      for (value of ['fixed', 'edited', 'broken again', 'fixed again']) { result.push(await render()) }
    `)).toEqual(['broken', 'fixed', 'edited', 'broken again', 'fixed again'])
  })

  it.each(['#build/lazy', '#build/dependency'])('loads a module that is only imported dynamically once %s, which failed the first time, is fixed', async (broken) => {
    const files = { 'runtime/entry.mjs': 'export const read = () => import("#build/lazy").then(module => module.value, error => error.message)' }
    const code: Record<string, string> = {
      '#build/lazy': 'import { dependency } from "#build/dependency"\nexport const value = "loaded " + dependency',
      '#build/dependency': 'export const dependency = 1',
    }
    const getModules = (changes: Record<string, string> = {}): NativeManifest['modules'] => ({
      '#build/dependency': { names: ['dependency'], request: '', isLazy: false, code: changes['#build/dependency'] ?? code['#build/dependency']! },
      '#build/lazy': { names: ['value'], request: '', isLazy: true, code: changes['#build/lazy'] ?? code['#build/lazy']! },
    })
    const fail = (message: string) => getModules({ [broken]: `throw new Error("${message}")\nexport const value = 0, dependency = 0` })
    expect(await run(`lazy-native-${broken.slice(7)}`, files, fail('broken'), `
      install(manifest)
      const { read } = await load('entry.mjs')
      const render = () => loader.loadApp('a').then(read)
      result = [await render()]
      loader.update('a', ${JSON.stringify(fail('still broken'))})
      result.push(await render())
      loader.update('a', ${JSON.stringify(getModules())})
      result.push(await render())
      loader.update('a', ${JSON.stringify(getModules({ '#build/lazy': 'export const value = "edited"' }))})
      result.push(await render())
    `)).toEqual(['broken', 'still broken', 'loaded 1', 'edited'])
  })

  it('updates a module that was imported dynamically before it failed', async () => {
    const files = { 'runtime/entry.mjs': 'export const load = () => import("#app-manifest")' }
    expect(await run('lazy-retained', files, { '#app-manifest': { ...live('id'), isLazy: true } }, `
      let value = 'first'
      install(manifest)
      loader.setLoader('a', async () => { if (value === 'broken') { throw new Error(value) } return { id: value } })
      const { load: importManifest } = await load('entry.mjs')
      const retained = await importManifest()
      result = [retained.id]
      value = 'broken'
      await loader.loadApp('a')
      result.push(await importManifest().catch(error => error.message))
      value = 'fixed'
      await loader.loadApp('a')
      result.push(retained.id, (await importManifest()).id)
    `)).toEqual(['first', 'broken', 'fixed', 'fixed'])
  })

  it.each([false, true])('keeps the version of a module that Node starts to load while Vite is loading it (lazy: %s)', async (isLazy) => {
    const source = isLazy ? 'const read = () => import("#build/config").then(module => module.id)' : 'import { id } from "#build/config"\nconst read = () => id'
    expect(await run(`promoted-${isLazy}`, { 'runtime/entry.mjs': `${source}\nexport { read }` }, { '#build/config': { ...live('id'), isLazy } }, `
      install(manifest)
      loader.setLoader('a', async () => {
        loader.update('a', { '#build/config': { names: ['id'], request: '', isLazy: ${isLazy}, code: 'export const id = "node"' } })
        await new Promise(resolve => setTimeout(resolve, 50))
        return { id: 'vite' }
      })
      const { read } = await load('entry.mjs')
      result = ${isLazy} ? [await read()] : []
      await loader.loadApp('a')
      result.push(await read())
    `)).toEqual(isLazy ? ['node', 'node'] : ['node'])
  })

  it('creates an app with the entry that was loaded for it', async () => {
    const files = { 'runtime/entry.mjs': 'import createApp from "nuxt/internal/entry"\nexport const render = () => createApp()' }
    expect(await run('entry', files, { 'nuxt/internal/entry': live() }, `
      let version = 1
      install(manifest)
      loader.setLoader('a', async () => { const loaded = version; return { default: () => loaded } })
      await loader.loadApp('a')
      const { render } = await load('entry.mjs')
      result = [await render()]
      version = 2
      result.push(await render())
    `)).toEqual([1, 2])
  })

  it('evaluates runtime files once for each dev server', async () => {
    const files = { 'runtime/entry.mjs': 'export const state = {}\nexport const version = __VERSION__' }
    expect(await run('isolation', files, {}, `
      install(manifest)
      install({ ...manifest, id: 'b', constants: { __VERSION__: '"2.0.0"' } })
      const [a, again, b] = [await load('entry.mjs'), await load('entry.mjs'), await load('entry.mjs', 'b')]
      result = [a.state === again.state, a.state === b.state, a.version, b.version]
    `)).toEqual([true, false, '1.0.0', '2.0.0'])
  })
})

describe('NativeRuntimePlugin', () => {
  const file = join(nuxtSrc, 'app/nuxt.ts')

  interface EnvironmentOptions { modules?: Record<string, string>, files?: Record<string, string>, noExternal?: true, runner?: boolean, plugins?: Plugin[], inlined?: string }

  function createEnvironment (options: EnvironmentOptions = {}) {
    return {
      hot: { on: vi.fn(), send: vi.fn() },
      fetchModule: vi.fn((id: string) => Promise.resolve(id === options.inlined || id.startsWith('/') ? { code: 'transformed' } : { externalize: `file:///${id}.mjs` })),
      config: { root, consumer: 'server', define: {}, resolve: { noExternal: options.noExternal ?? [] } },
      plugins: options.plugins ?? [],
      pluginContainer: {
        resolveId: (id: string) => Promise.resolve(options.files?.[id] ? { id: options.files[id] } : options.modules?.[id] === undefined ? null : { id: `\0${id}` }),
        load: (id: string) => Promise.resolve(options.modules?.[id.slice(1)] ?? null),
      },
      ...options.runner === false ? {} : { runner: {} },
    } as unknown as DevEnvironment
  }

  function configure (environments: Record<string, DevEnvironment>, enabled = true, buildsSeparately = false, nitro?: object) {
    const callHook = vi.fn()
    const watcher = Object.assign(new EventEmitter(), { add: vi.fn() })
    const close = vi.fn<() => unknown>()
    const nuxt = {
      options: { dev: true, ssr: true, appDir: join(nuxtSrc, 'app/'), experimental: { nativeDevRuntime: enabled } },
      serverBuild: { buildsSeparately, runtime: { runtimeConfig: 'nitro/runtime-config' } },
      _nitro: nitro,
      hook: (name: string, callback: () => unknown) => { if (name === 'close') { close.mockImplementation(callback) } },
      callHook,
    } as unknown as Nuxt
    const plugin = NativeRuntimePlugin(nuxt)
    ;(plugin as { configureServer: (server: ViteDevServer) => void } | undefined)?.configureServer({ environments, watcher } as unknown as ViteDevServer)
    return { api: plugin && getNativeRuntimeApi([plugin]), callHook, close, watcher }
  }

  function fetchRuntimeFile (options: EnvironmentOptions & { id?: string, importer?: string, enabled?: boolean, vitest?: boolean, buildsSeparately?: boolean } = {}) {
    const environment = createEnvironment(options)
    configure({ ssr: environment, ...options.vitest ? { __vitest__: createEnvironment() } : {} }, options.enabled, options.buildsSeparately)
    return Promise.resolve(environment.fetchModule(options.id ?? `/@fs${file}`, 'importer' in options ? options.importer : '/importer.mjs'))
  }

  it('loads runtime files with Node', async () => {
    await expect(fetchRuntimeFile()).resolves.toEqual({ externalize: expect.stringMatching(/\/src\/app\/nuxt\.ts\?nuxt-runtime=[\w-]+$/), type: 'module' })
  })

  it.each([`/@fs${file}?raw`, `/@fs${nuxtSrc}/app/components/nuxt-root.vue`, `/@fs${nuxtSrc}/app/plugins/navigation-repaint.client.ts`, `/@fs${nuxtSrc}/core/nuxt.ts`])('leaves %s to Vite', async (id) => {
    await expect(fetchRuntimeFile({ id })).resolves.toEqual({ code: 'transformed' })
  })

  it('leaves a server file to Vite if it uses a module that can reach the project, along with the files that import it', async () => {
    const fetchFile = (path: string, plugins: string) => fetchRuntimeFile({ id: `/@fs${nuxtSrc}/runtime/server/renderer/${path}`, modules: { 'nuxt/internal/renderer-plugins': plugins } })
    const project = 'import plugin from "/project/plugin.ts"\nexport default [plugin]'
    for (const path of ['plugins.ts', 'instance.ts', 'index.ts']) {
      await expect(fetchFile(path, project), path).resolves.toEqual({ code: 'transformed' })
      await expect(fetchFile(path, 'export default []'), path).resolves.toHaveProperty('externalize')
    }
    await expect(fetchFile('payload.ts', project)).resolves.toHaveProperty('externalize')
  })

  it('does not transform a runtime file before it is requested', async () => {
    const warmupRequest = vi.fn()
    const environment = Object.assign(createEnvironment(), { warmupRequest })
    configure({ ssr: environment })
    await environment.warmupRequest(`/@fs${file}`)
    await environment.warmupRequest('/app.vue')
    expect(warmupRequest.mock.calls).toEqual([['/app.vue']])
  })

  it('installs the loader before an entry is evaluated', async () => {
    const result = await fetchRuntimeFile({ id: '/entry.mjs', importer: undefined }) as { code: string }
    expect(result.code).toMatch(/^[^\n]*\.install\([^\n]*\.setLoader\([^\n]*;transformed$/)
  })

  it('provides an api for the server builder', async () => {
    const environment = createEnvironment()
    const api = configure({ ssr: environment }).api!
    await expect(api.isEnabled(environment)).resolves.toBe(true)
    await expect(api.isEnabled(createEnvironment())).resolves.toBe(false)
    expect(api.resolveURL(environment, file)).toMatch(/\/src\/app\/nuxt\.ts\?nuxt-runtime=[\w-]+$/)
    expect(api.resolveURL(environment, '/project/app.ts')).toBeUndefined()
  })

  it('provides an alias that a virtual module starts to import', async () => {
    const modules: Record<string, string> = { '#build/nuxt.config.mjs': 'export const appId = "a"' }
    const send = vi.fn()
    const environment = Object.assign(createEnvironment({ modules, runner: false, files: { '#app/composables/state': join(nuxtSrc, 'app/composables/state.ts') } }), { hot: { on: vi.fn(), send } }) as unknown as DevEnvironment
    const { api } = configure({ ssr: environment }, true, false, { options: {} })
    await api!.isEnabled(environment)
    modules['#build/nuxt.config.mjs'] = 'export { useState as appId } from "#app/composables/state"'
    await api!.refresh()
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ data: {
      '#app/composables/state': pathToFileURL(join(nuxtSrc, 'app/composables/state.ts')).href,
      '#build/nuxt.config.mjs': expect.objectContaining({ code: modules['#build/nuxt.config.mjs'] }),
    } }))
  })

  it('provides the modules that import one that has changed, after it', async () => {
    const modules: Record<string, string> = {
      '#build/nuxt.config.mjs': 'import { b } from "#build/b"\nexport const appId = b',
      '#build/b': 'import { c } from "#build/c"\nexport const b = c',
      '#build/c': 'export const c = 1',
    }
    const send = vi.fn()
    const environment = Object.assign(createEnvironment({ modules, runner: false }), { hot: { send, on: vi.fn() } }) as unknown as DevEnvironment
    const { api, callHook } = configure({ ssr: environment }, true, false, { options: {} })
    await api!.isEnabled(environment)
    modules['#build/c'] = 'export const c = 2'
    await expect(api!.refresh()).resolves.toBe(false)
    expect(Object.keys(send.mock.calls[0]![0].data)).toEqual(['#build/c', '#build/b', '#build/nuxt.config.mjs'])
    expect(callHook).not.toHaveBeenCalled()

    const [name] = await readdir(api!.manifestsDir)
    const manifest = JSON.parse(await readFile(join(api!.manifestsDir, name!), 'utf8')) as NativeManifest
    expect(manifest.modules['#build/c']).toMatchObject({ code: modules['#build/c'] })
  })

  it('only leaves the module with the runtime config of the server to Vite, as Node would load another copy', async () => {
    const modules = {
      'nuxt/internal/server-runtime-config': 'export { useRuntimeConfig } from "nitro/runtime-config"',
      '#build/fetch': 'export { fetch as $fetch } from "nitro"',
    }
    await expect(fetchRuntimeFile({ id: `/@fs${nuxtSrc}/server/secret.ts`, modules })).resolves.toEqual({ code: 'transformed' })

    const environment = createEnvironment({ modules })
    const { api } = configure({ ssr: environment })
    await api!.isEnabled(environment)
    const [name] = await readdir(api!.manifestsDir)
    const manifest = JSON.parse(await readFile(join(api!.manifestsDir, name!), 'utf8')) as NativeManifest
    expect(manifest.modules['nuxt/internal/server-runtime-config']).not.toHaveProperty('code')
    expect(manifest.modules['#build/fetch']).toHaveProperty('code', modules['#build/fetch'])
  })

  it('updates a module that has changed when another cannot be loaded', async () => {
    const modules: Record<string, string> = { '#build/fetch': 'export const $fetch = 1', '#build/nuxt.config.mjs': 'export const appId = "a"' }
    const send = vi.fn()
    const environment = Object.assign(createEnvironment({ modules, runner: false }), { hot: { send, on: vi.fn() } }) as unknown as DevEnvironment
    const { api } = configure({ ssr: environment }, true, false, { options: {} })
    await api!.isEnabled(environment)

    Object.defineProperty(modules, '#build/fetch', { get () { throw new Error('broken') } })
    modules['#build/nuxt.config.mjs'] = 'export const appId = "b"'
    await api!.refresh()
    expect(Object.keys(send.mock.calls[0]?.[0].data ?? {})).toEqual(['#build/nuxt.config.mjs'])
  })

  it('restarts the dev server when a module changes after runtime files could not be evaluated', async () => {
    const modules: Record<string, string> = { '#build/nuxt.config.mjs': 'throw new Error("broken")' }
    const on = vi.fn()
    const environment = Object.assign(createEnvironment({ modules, runner: false }), { hot: { send: vi.fn(), on } }) as unknown as DevEnvironment
    const { api, callHook } = configure({ ssr: environment }, true, false, { options: {} })
    await api!.isEnabled(environment)
    on.mock.calls.find(([event]) => event === 'nuxt:native-runtime:failed')?.[1]()
    await api!.refresh()
    expect(callHook).not.toHaveBeenCalled()
    modules['#build/nuxt.config.mjs'] = 'export const appId = "a"'
    await api!.refresh()
    expect(callHook.mock.calls).toEqual([['restart']])
  })

  it('restarts the dev server when a module starts to import another name from one that is loaded', async () => {
    const modules: Record<string, string> = {
      '#build/nuxt.config.mjs': 'import { b } from "#build/b"\nexport const appId = b',
      '#build/b': 'export const b = 1',
    }
    const environment = createEnvironment({ modules })
    const { api, callHook } = configure({ ssr: environment })
    await api!.isEnabled(environment)

    modules['#build/b'] = 'export const b = 1\nexport const extra = 2'
    await api!.refresh()
    expect(callHook).not.toHaveBeenCalled()

    modules['#build/nuxt.config.mjs'] = 'import { extra } from "#build/b"\nexport const appId = extra'
    await api!.refresh()
    expect(callHook.mock.calls).toEqual([['restart']])
  })

  it('restarts the dev server when a server file starts to reach the project', async () => {
    const modules: Record<string, string> = { 'nuxt/internal/renderer-plugins': 'export default []' }
    const environment = createEnvironment({ modules })
    const { api, callHook } = configure({ ssr: environment })
    await api!.isEnabled(environment)

    modules['nuxt/internal/renderer-plugins'] = 'export default [1]'
    await api!.refresh()
    expect(callHook).not.toHaveBeenCalled()

    modules['nuxt/internal/renderer-plugins'] = 'import plugin from "/project/plugin.ts"\nexport default [plugin]'
    await expect(Promise.all([api!.refresh(), api!.refresh()])).resolves.toEqual([true, true])
    expect(callHook.mock.calls).toEqual([['restart']])
  })

  it('removes its manifests when it closes, and those of a server that was killed', async () => {
    const { pid } = spawnSync(process.execPath, ['--version'])
    const killed = `nuxt-native-runtime-${pid}-killed`
    await writeFiles(temporaryDir, { [`${killed}/a.json`]: '{}', 'nuxt-native-runtime-other/a.json': '{}' })
    const servers = await Promise.all([1, 2].map(async () => {
      const environment = createEnvironment()
      const server = configure({ ssr: environment })
      await server.api!.isEnabled(environment)
      return { close: server.close, api: server.api! }
    }))
    const [first, second] = servers as [typeof servers[number], typeof servers[number]]
    await vi.waitFor(() => expect(existsSync(join(temporaryDir, killed))).toBe(false))
    expect(await readdir(temporaryDir)).toEqual(expect.arrayContaining(['nuxt-native-runtime-other', ...servers.map(({ api }) => basename(api.manifestsDir))]))

    await first.api.writeManifest({ id: 'nitro' } as NativeManifest)
    expect(await readdir(first.api.manifestsDir)).toHaveLength(2)
    await first.api.removeManifest('nitro')
    expect(await readdir(first.api.manifestsDir)).toHaveLength(1)

    await first.close()
    expect(existsSync(first.api.manifestsDir)).toBe(false)
    expect(await readdir(second.api.manifestsDir)).toHaveLength(1)
  })

  it('does not leave a manifest when it closes while preparing one', async () => {
    const environment = createEnvironment()
    const { api, close } = configure({ ssr: environment })
    const writing = api!.writeManifest({ id: 'nitro' } as NativeManifest)
    await close()
    await Promise.all([writing, api!.isEnabled(environment)])
    await api!.writeManifest({ id: 'late' } as NativeManifest)
    expect(existsSync(api!.manifestsDir)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('only lets the owner list and read manifests', async () => {
    const environment = createEnvironment()
    const { api } = configure({ ssr: environment })
    await api!.isEnabled(environment)
    const [manifest] = await readdir(api!.manifestsDir)
    for (const path of [api!.manifestsDir, join(api!.manifestsDir, manifest!)]) {
      expect((await stat(path)).mode & 0o077, path).toBe(0)
    }
  })

  it('restarts the dev server when a runtime file changes', async () => {
    const environment = createEnvironment()
    const { api, callHook, watcher } = configure({ ssr: environment })
    api!.watch(['/packages/server/runtime', '/node_modules/server/runtime'])
    expect(watcher.add.mock.calls).toEqual([[expect.arrayContaining([join(nuxtSrc, 'app')])], [['/packages/server/runtime']]])

    for (const path of ['/project/app.ts', '/node_modules/server/runtime/index.mjs', join(nuxtSrc, 'app/components/nuxt-root.vue')]) { watcher.emit('change', path) }
    await api!.isEnabled(environment)
    expect(callHook).not.toHaveBeenCalled()

    for (const path of [file, '/packages/server/runtime/index.ts']) {
      callHook.mockClear()
      watcher.emit('change', path)
      await vi.waitFor(() => expect(callHook.mock.calls).toEqual([['restart']]))
    }
  })

  it('does not install the loader again for a package that another environment imports', async () => {
    await expect(fetchRuntimeFile({ id: 'nitro/app', importer: undefined, inlined: 'nitro/app' })).resolves.toEqual({ code: 'transformed' })
  })

  it.each<[string, Parameters<typeof fetchRuntimeFile>[0]]>([
    ['it is disabled', { enabled: false }],
    ['the server runs tests', { vitest: true }],
    ['the server is built separately', { buildsSeparately: true }],
    ['the server does not run in Node', { runner: false }],
    ['every dependency is inlined', { noExternal: true }],
    ['a dependency of the runtime is inlined', { inlined: 'vue' }],
    ['a plugin looks for a runtime file', { plugins: [{ name: 'patch', transform: (code, id) => id.endsWith('/nuxt/dist/app/nuxt.js') ? code : undefined }] }],
    ['a plugin filters runtime files with an expression', { plugins: [{ name: 'patch', transform: { filter: [include(id(/nuxt\/dist\/app/))], handler: (code: string) => code } } as unknown as Plugin] }],
    ['a plugin filters runtime files', { plugins: [{ name: 'patch', transform: { filter: { id: /nuxt\/dist\/app/ }, handler: code => code } }] }],
  ])('leaves runtime files to Vite when %s', async (_, options) => {
    await expect(fetchRuntimeFile(options)).resolves.toEqual({ code: 'transformed' })
  })
})
