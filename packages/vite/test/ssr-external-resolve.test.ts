import { tracingChannel } from 'node:diagnostics_channel'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { join } from 'pathe'
import type { Nuxt } from '@nuxt/schema'
import type { DevEnvironment, FetchResult, Plugin } from 'vite'

import { SSRExternalResolvePlugin, fetchModuleWithResolve } from '../src/plugins/ssr-external-resolve.ts'
import { PerfPlugin } from '../src/plugins/perf.ts'
import { writeFiles } from './utils.ts'

const tmpDir = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-ssr-external-resolve-')))
afterAll(() => rm(tmpDir, { recursive: true, force: true }))

await writeFiles(tmpDir, {
  'package.json': JSON.stringify({ type: 'module' }),
  'node_modules/esm/package.json': JSON.stringify({ type: 'module' }),
  'node_modules/esm/dist/index.js': 'export default 1',
  'node_modules/cjs/package.json': JSON.stringify({}),
  'node_modules/cjs/index.js': 'module.exports = 1',
  'node_modules/no-pkg/index.js': 'module.exports = 1',
})

const importer = join(tmpDir, 'app.vue')

function setup (resolved: Record<string, { id: string, external?: boolean | 'absolute' } | null>, noExternal: true | Array<string | RegExp> = [], external: true | string[] = []) {
  const resolveId = vi.fn((id: string) => Promise.resolve(resolved[id] ?? null))
  const fetchModule = vi.fn((id: string, importer?: string) => Promise.resolve({ code: `${id} from ${importer}` } as FetchResult))
  const fetch = (id: string, from: string | null = importer) => fetchModuleWithResolve({ pluginContainer: { resolveId }, config: { resolve: { noExternal, external } } } as unknown as DevEnvironment, fetchModule, id, from ?? undefined, { cached: true })
  return { resolveId, fetchModule, fetch }
}

describe('fetchModuleWithResolve', () => {
  it('fetches a bare specifier unchanged when no plugin redirects it', async () => {
    const { fetch, fetchModule } = setup({
      'external': { id: 'external', external: true },
      'external-file': { id: join(tmpDir, 'node_modules/esm/dist/index.js'), external: 'absolute' },
      'same': { id: 'same' },
    })
    for (const id of ['unresolved', 'external', 'external-file', 'same']) {
      await expect(fetch(id)).resolves.toEqual({ code: `${id} from ${importer}` })
    }
    expect(fetchModule.mock.calls).toEqual(['unresolved', 'external', 'external-file', 'same'].map(id => [id, importer, { cached: true }]))
  })

  it('loads a redirect to another package as an external file', async () => {
    const { fetch, fetchModule } = setup({
      'to-esm': { id: join(tmpDir, 'node_modules/esm/dist/index.js') },
      'to-cjs': { id: join(tmpDir, 'node_modules/cjs/index.js') },
      'to-mjs': { id: join(tmpDir, 'node_modules/cjs/index.mjs') },
      'to-cts': { id: join(tmpDir, 'node_modules/esm/dist/index.cjs') },
    })
    await expect(fetch('to-esm')).resolves.toEqual({ externalize: pathToFileURL(join(tmpDir, 'node_modules/esm/dist/index.js')).href, type: 'module' })
    await expect(fetch('to-cjs')).resolves.toEqual({ externalize: pathToFileURL(join(tmpDir, 'node_modules/cjs/index.js')).href, type: 'commonjs' })
    await expect(fetch('to-mjs')).resolves.toMatchObject({ type: 'module' })
    await expect(fetch('to-cts')).resolves.toMatchObject({ type: 'commonjs' })
    expect(fetchModule).not.toHaveBeenCalled()
  })

  it('stops at node_modules when a package has no package.json', async () => {
    const { fetch, fetchModule } = setup({
      'to-no-pkg': { id: join(tmpDir, 'node_modules/no-pkg/index.js') },
    })
    await expect(fetch('to-no-pkg')).resolves.toEqual({ externalize: pathToFileURL(join(tmpDir, 'node_modules/no-pkg/index.js')).href, type: 'commonjs' })
    expect(fetchModule).not.toHaveBeenCalled()
  })

  it('loads a redirect within the same package as an external file', async () => {
    const file = join(tmpDir, 'node_modules/esm/dist/index.js')
    const { fetch, fetchModule } = setup({
      'esm': { id: file },
      'esm/sub': { id: file },
    })
    await expect(fetch('esm')).resolves.toEqual({ externalize: pathToFileURL(file).href, type: 'module' })
    await expect(fetch('esm/sub')).resolves.toEqual({ externalize: pathToFileURL(file).href, type: 'module' })
    expect(fetchModule).not.toHaveBeenCalled()
  })

  it('inlines a redirect to a project file or a virtual module', async () => {
    const { fetch, fetchModule } = setup({
      'to-project': { id: join(tmpDir, 'local.ts') },
      'to-virtual': { id: '\0virtual:dep' },
      'to-virtual-dependency': { id: `\0virtual:${join(tmpDir, 'node_modules/esm/dist/index.js')}` },
    })
    await expect(fetch('to-project')).resolves.toEqual({ code: `${join(tmpDir, 'local.ts')} from undefined` })
    await expect(fetch('to-virtual')).resolves.toEqual({ code: '\0virtual:dep from undefined' })
    await fetch('to-virtual-dependency')
    expect(fetchModule.mock.calls).toEqual([
      [join(tmpDir, 'local.ts'), undefined, { cached: false }],
      ['\0virtual:dep', undefined, { cached: false }],
      [`\0virtual:${join(tmpDir, 'node_modules/esm/dist/index.js')}`, undefined, { cached: false }],
    ])
  })

  it('inlines a redirect inside node_modules with a query', async () => {
    const raw = join(tmpDir, 'node_modules/esm/dist/index.js?raw')
    const { fetch, fetchModule } = setup({ 'to-raw': { id: raw }, 'esm': { id: raw } })
    await fetch('to-raw')
    await fetch('esm')
    expect(fetchModule.mock.calls).toEqual([[raw, undefined, { cached: false }], [raw, undefined, { cached: false }]])
  })

  it('inlines a redirect inside node_modules to a file node cannot import', async () => {
    const names = ['data.json', 'index.ts', 'index.mts', 'Component.vue']
    const file = (name: string) => join(tmpDir, 'node_modules/esm', name)
    const { fetch, fetchModule } = setup(Object.fromEntries(names.map(name => [`to-${name}`, { id: file(name) }])))
    for (const name of names) {
      await fetch(`to-${name}`)
    }
    expect(fetchModule.mock.calls).toEqual(names.map(name => [file(name), undefined, { cached: false }]))
  })

  it('inlines a redirect to a package that is not externalised', async () => {
    const esm = join(tmpDir, 'node_modules/esm/dist/index.js')
    const cjs = join(tmpDir, 'node_modules/cjs/index.js')
    const { fetch, fetchModule } = setup({ 'to-esm': { id: esm }, 'to-cjs': { id: cjs } }, ['esm', /^cjs$/])
    await fetch('to-esm')
    await fetch('to-cjs')
    expect(fetchModule.mock.calls).toEqual([[esm, undefined, { cached: false }], [cjs, undefined, { cached: false }]])
    await expect(setup({ 'to-esm': { id: esm } }, [new RegExp(tmpDir)]).fetch('to-esm')).resolves.toMatchObject({ externalize: pathToFileURL(esm).href })
    await expect(setup({ 'to-esm': { id: esm } }, true).fetch('to-esm')).resolves.toEqual({ code: `${esm} from undefined` })
  })

  it('matches a global noExternal pattern on every redirect', async () => {
    const esm = join(tmpDir, 'node_modules/esm/dist/index.js')
    const { fetch, fetchModule } = setup({ 'to-esm': { id: esm }, 'also-to-esm': { id: esm } }, [/^esm$/g])
    await fetch('to-esm')
    await fetch('also-to-esm')
    expect(fetchModule.mock.calls).toEqual([[esm, undefined, { cached: false }], [esm, undefined, { cached: false }]])
  })

  it('matches a noExternal string as a glob', async () => {
    const esm = join(tmpDir, 'node_modules/esm/dist/index.js')
    const { fetch, fetchModule } = setup({ 'to-esm': { id: esm } }, ['es*'])
    await fetch('to-esm')
    expect(fetchModule.mock.calls).toEqual([[esm, undefined, { cached: false }]])
  })

  it('loads a redirect to a package in external as an external file even if it is noExternal', async () => {
    const esm = join(tmpDir, 'node_modules/esm/dist/index.js')
    for (const noExternal of [true, ['esm']] satisfies Array<true | string[]>) {
      const { fetch, fetchModule } = setup({ 'to-esm': { id: esm } }, noExternal, ['esm'])
      await expect(fetch('to-esm')).resolves.toEqual({ externalize: pathToFileURL(esm).href, type: 'module' })
      expect(fetchModule).not.toHaveBeenCalled()
    }
  })

  it('rejects with the error a plugin throws while resolving', async () => {
    const { fetch, fetchModule, resolveId } = setup({})
    resolveId.mockRejectedValueOnce(new Error('plugin failed'))
    await expect(fetch('dep')).rejects.toThrow('plugin failed')
    expect(fetchModule).not.toHaveBeenCalled()
  })

  it('fetches anything other than a bare specifier with an importer unchanged', async () => {
    const { fetch, fetchModule, resolveId } = setup({ dep: { id: join(tmpDir, 'local.ts') } })
    await fetch('dep', null)
    for (const id of ['./dep', '../dep', '/dep.ts', 'file:///dep.ts', 'node:fs', 'data:text/javascript,']) {
      await fetch(id)
    }
    expect(resolveId).not.toHaveBeenCalled()
    expect(fetchModule.mock.calls.map(([id, from]) => [id, from])).toEqual([
      ['dep', undefined],
      ...['./dep', '../dep', '/dep.ts', 'file:///dep.ts', 'node:fs', 'data:text/javascript,'].map(id => [id, importer]),
    ])
  })
})

describe('SSRExternalResolvePlugin', () => {
  const nuxt = { options: { dev: true, tracingChannel: { nuxt: true } } } as unknown as Nuxt

  function createEnvironment (name: string, consumer: 'client' | 'server') {
    return {
      name,
      config: { consumer, resolve: { noExternal: [], external: [] } },
      plugins: [],
      pluginContainer: { resolveId: (id: string) => Promise.resolve(id === 'dep' ? { id: join(tmpDir, 'local.ts') } : null) },
      fetchModule (id: string, importer?: string) {
        return Promise.resolve({ code: `${this.name}:${id}:${importer}` })
      },
    }
  }

  const configureServer = (plugin: Plugin, server: unknown) => {
    const hook = plugin.configureServer as ((server: unknown) => void) | { handler: (server: unknown) => void }
    return typeof hook === 'function' ? hook(server) : hook.handler(server)
  }

  it('applies redirects in each server environment once', async () => {
    const environments = { client: createEnvironment('client', 'client'), ssr: createEnvironment('ssr', 'server'), nitro: createEnvironment('nitro', 'server') }
    const { client, ssr, nitro } = environments
    const original = client.fetchModule
    configureServer(SSRExternalResolvePlugin(nuxt), { environments })
    const wrapped = ssr.fetchModule
    configureServer(SSRExternalResolvePlugin(nuxt), { environments })
    expect(client.fetchModule).toBe(original)
    expect(ssr.fetchModule).toBe(wrapped)
    await expect(ssr.fetchModule('dep', importer)).resolves.toEqual({ code: `ssr:${join(tmpDir, 'local.ts')}:undefined` })
    await expect(nitro.fetchModule('dep', importer)).resolves.toEqual({ code: `nitro:${join(tmpDir, 'local.ts')}:undefined` })
  })

  it.each(['before', 'after'])('composes with module tracing applied %s it', async (order) => {
    const events: unknown[] = []
    const handlers = { start: (ctx: any) => { events.push(ctx.url) } }
    const channel = tracingChannel('nuxt.bundler.module')
    channel.subscribe(handlers as any)
    try {
      const environments = { ssr: createEnvironment('ssr', 'server') }
      const plugins = [SSRExternalResolvePlugin(nuxt), PerfPlugin(nuxt)]
      for (const plugin of order === 'before' ? plugins.reverse() : plugins) {
        configureServer(plugin, { environments })
      }
      await expect(environments.ssr.fetchModule('dep', importer)).resolves.toEqual({ code: `ssr:${join(tmpDir, 'local.ts')}:undefined` })
      expect(events).toEqual([order === 'before' ? join(tmpDir, 'local.ts') : 'dep'])
    } finally {
      channel.unsubscribe(handlers as any)
    }
  })
})
