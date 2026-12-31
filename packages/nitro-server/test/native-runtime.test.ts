import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { NATIVE_RUNTIME_PLUGIN } from '@nuxt/kit/internal'
import type { NativeManifest, NativeRuntimeApi } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import { dirname, join, normalize, resolve } from 'pathe'
import type { DevEnvironment, Plugin, ViteDevServer } from 'vite'
import { afterAll, describe, expect, it, vi } from 'vitest'

import { NitroNativeRuntimePlugin } from '../src/native-runtime.ts'

const root = normalize(await realpath(await mkdtemp(join(tmpdir(), 'nuxt-nitro-native-runtime-'))))
afterAll(() => rm(root, { recursive: true, force: true }))

// not replaced in this file by the test config
const META = ['import', 'meta'].join('.')

const runtimeDir = join(root, 'node_modules/nitro/dist/runtime')
const entry = join(runtimeDir, 'entry.mjs')
const loader = 'file:///loader.mjs'

const files = {
  'server/handler.ts': 'export default () => {}',
  'node_modules/h3/index.mjs': '',
  'node_modules/nuxt/error.mjs': '',
  'node_modules/nuxt/renderer.mjs': '',
  'node_modules/nitro/package.json': '{ "name": "nitro", "type": "module" }',
  'node_modules/nitro/dist/runtime/entry.mjs': ['nitro/app', './static.mjs', '#virtual/assets', '#virtual/hot', '#nitro/virtual/renderer-template', 'nitro/kv', './cycle.mjs', './error.mjs', './renderer.mjs'].map(id => `import "${id}"`).join('\n'),
  'node_modules/nitro/dist/runtime/app.mjs': 'import "#virtual/routing"\nimport "./static.mjs"',
  'node_modules/nitro/dist/runtime/static.mjs': 'import "node:fs"\nimport "h3"\nimport "#virtual/assets"',
  'node_modules/nitro/dist/runtime/kv.mjs': '',
  'node_modules/nitro/dist/runtime/cycle.mjs': 'import "./cycle-inlined.mjs"',
  'node_modules/nitro/dist/runtime/cycle-inlined.mjs': 'import "./cycle.mjs"\nimport "inlined"',
  'node_modules/nitro/dist/runtime/error.mjs': 'import "nuxt/error"',
  'node_modules/nitro/dist/runtime/renderer.mjs': 'import "nuxt/renderer"',
}
for (const [path, contents] of Object.entries(files)) {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), contents)
}

const virtuals: Record<string, string> = {
  '#virtual/routing': `import handler from ${JSON.stringify(join(root, 'server/handler.ts'))}`,
  '#virtual/assets': 'export default {}',
  '#virtual/hot': `if (${META}.hot) {}`,
  '#nitro/virtual/renderer-template': 'export default ""',
}

interface Options { plugins?: Plugin[], runner?: boolean, isEnabled?: boolean, isInstalled?: boolean }

function setup ({ plugins = [], runner, isEnabled = true, isInstalled = true }: Options = {}) {
  const send = vi.fn()
  const manifests: NativeManifest[] = []
  const removeManifest = vi.fn(() => Promise.resolve())
  const warmupRequest = vi.fn(() => Promise.resolve())
  const environment = {
    config: { root, consumer: 'server', define: { [`${META}.dev`]: true } },
    plugins,
    hot: { send },
    warmupRequest,
    ...runner ? { runner: {} } : {},
    fetchModule: (id: string) => Promise.resolve(id === 'h3' ? { externalize: 'file:///h3.mjs' } : { code: 'transformed' }),
    pluginContainer: {
      load: (id: string) => Promise.resolve(virtuals[id] ?? null),
      resolveId: (id: string, importer: string) => {
        if (id in virtuals) { return Promise.resolve({ id }) }
        if (id.startsWith('nitro/')) { return Promise.resolve({ id: join(runtimeDir, `${id.slice('nitro/'.length)}.mjs`) }) }
        if (id.startsWith('nuxt/')) { return Promise.resolve({ id: join(root, 'node_modules', `${id}.mjs`) }) }
        if (id === 'h3') { return Promise.resolve({ id: pathToFileURL(join(root, 'node_modules/h3/index.mjs')).href, external: true }) }
        if (id === 'inlined') { return Promise.resolve({ id: join(root, 'server/handler.ts') }) }
        const path = resolve(dirname(importer), id)
        return Promise.resolve(existsSync(path) ? { id: path } : null)
      },
    },
  } as unknown as DevEnvironment
  const api: NativeRuntimeApi = {
    loader,
    manifestsDir: '/manifests',
    isEnabled: () => Promise.resolve(isEnabled),
    resolveURL: (_environment, path) => path.endsWith('/nuxt/error.mjs') ? 'file:///error.mjs?nuxt-runtime=nuxt' : path.endsWith('/nuxt/renderer.mjs') ? false : undefined,
    writeManifest: (manifest) => {
      manifests.push(manifest)
      return Promise.resolve()
    },
    removeManifest,
    transform: async (environment, code, id) => {
      for (const { transform } of environment.plugins) {
        const result = await (transform as unknown as (this: unknown, code: string, id: string) => unknown).call({}, code, id) as string | { code: string } | undefined
        code = (typeof result === 'object' ? result.code : result) ?? code
      }
      return code
    },
    refresh: () => Promise.resolve(false),
    watch: () => {},
  }
  const plugin = NitroNativeRuntimePlugin({ options: { rootDir: root, modulesDir: [join(root, 'node_modules')] } } as unknown as Nuxt) as { configureServer: (server: ViteDevServer) => void }
  plugin.configureServer({
    environments: { nitro: environment },
    config: { plugins: isInstalled ? [{ name: NATIVE_RUNTIME_PLUGIN, api }] : [] },
  } as unknown as ViteDevServer)

  const request = (id: string, importer: string | undefined = '/importer.mjs') => environment.fetchModule(id, importer) as Promise<{ code?: string, externalize?: string }>
  const start = async (): Promise<NativeManifest> => {
    expect(await environment.fetchModule(entry)).toEqual({ code: `(await __vite_ssr_dynamic_import__("${loader}")).install("/manifests");transformed` })
    return manifests.at(-1)!
  }
  return { environment, removeManifest, request, start, send, warmupRequest }
}

const file = (name: string) => `/@fs${runtimeDir}/${name}.mjs`

describe('NitroNativeRuntimePlugin', () => {
  it.each([
    ['a file', file('static'), true],
    ['a package export', 'nitro/kv', true],
    ['a virtual module', '/@id/#virtual/assets', true],
    ['a file that can reach the project', file('app'), false],
    ['a virtual module that can reach the project', '/@id/#virtual/routing', false],
    ['a virtual module that uses hot reloading', '/@id/#virtual/hot', false],
    ['a virtual module that Nitro evaluates again on its own', '/@id/#nitro/virtual/renderer-template', false],
    ['a file that reaches an inlined package through a cycle', file('cycle'), false],
    ['a file that imports a file of Nuxt', file('error'), true],
    ['a file that imports a file of Nuxt that is loaded with Vite', file('renderer'), false],
    ['a file that the server does not import', file('other'), false],
    ['a file of the project', '/server/handler.ts', false],
  ])('for %s, %s, loads it with Node: %s', async (_, id, isNative) => {
    const { request, start, environment, warmupRequest } = setup()
    const manifest = await start()
    await expect(request(id)).resolves.toEqual(isNative ? { externalize: expect.stringContaining(`?nuxt-runtime=${manifest.id}`), type: 'module' } : { code: 'transformed' })
    await environment.warmupRequest(id)
    expect(warmupRequest).toHaveBeenCalledTimes(isNative ? 0 : 1)
  })

  it('provides what each native module imports', async () => {
    const { id, imports, modules } = await setup().start()
    expect(imports).toEqual({
      [pathToFileURL(join(runtimeDir, 'error.mjs')).href]: { 'nuxt/error': 'file:///error.mjs?nuxt-runtime=nuxt' },
      [pathToFileURL(join(runtimeDir, 'static.mjs')).href]: {
        'h3': 'file:///h3.mjs',
        '#virtual/assets': `nuxt-runtime-code:${encodeURIComponent('#virtual/assets')}?nuxt-runtime=${id}`,
      },
    })
    expect(Object.keys(modules)).toEqual(['#virtual/assets'])
  })

  it('has a package that another environment imports wait for the server', async () => {
    const { environment, start } = setup()
    const requests = [environment.fetchModule('nitro/app'), environment.fetchModule('nitro/kv')]
    const { id } = await start()
    const url = `${pathToFileURL(join(runtimeDir, 'kv.mjs')).href}?nuxt-runtime=${id}`
    await expect(Promise.all(requests)).resolves.toMatchObject([
      { code: 'transformed' },
      { code: `(await __vite_ssr_dynamic_import__("${loader}")).install("/manifests");__vite_ssr_exportAll__(await import("${url}"));` },
    ])
  })

  it('does not have a package wait for a server that is replaced before it starts', async () => {
    const { environment, start } = setup()
    await start()
    environment.hot.send({ type: 'full-reload' })
    const request = environment.fetchModule('nitro/kv')
    // wait for the request to reach the graph
    await new Promise(resolve => setTimeout(resolve))
    environment.hot.send({ type: 'full-reload' })
    const { id } = await start()
    await expect(request).resolves.toMatchObject({ code: expect.stringContaining(`?nuxt-runtime=${id}`) })
  })

  it('removes a manifest once no server can use it', async () => {
    const { environment, removeManifest, start } = setup()
    const { id } = await start()
    environment.hot.send({ type: 'full-reload' })
    await start()
    expect(removeManifest).not.toHaveBeenCalled()
    environment.hot.send({ type: 'full-reload' })
    expect(removeManifest.mock.calls).toEqual([[id]])
  })

  it('uses the code a plugin changes a module to', async () => {
    const transform = (code: string, id: string) => id.endsWith('/static.mjs') ? 'import "./app.mjs"' : id === '#virtual/assets' ? { code: 'export default "changed"' } : undefined
    const { request, start } = setup({ plugins: [{ name: 'patch', transform }] })
    const { modules } = await start()
    await expect(request(file('static'))).resolves.toEqual({ code: 'transformed' })
    expect(modules['#virtual/assets']).toMatchObject({ code: 'export default "changed"' })
  })

  it('leaves a file to Vite if a plugin fails to transform it', async () => {
    const { request, start } = setup({ plugins: [{ name: 'fails', transform (_code, id) { if (id.endsWith('/static.mjs')) { this.error('failed') } } }] })
    await start()
    await expect(request(file('static'))).resolves.toEqual({ code: 'transformed' })
    await expect(request('/@id/#virtual/assets')).resolves.toHaveProperty('externalize')
  })

  it('loads files again when the server starts again, without making the previous server wait', async () => {
    const { environment, request, start, send } = setup()
    const { id } = await start()

    environment.hot.send({ type: 'full-reload', triggeredBy: 'handler.ts' })
    await expect(request(file('static'))).resolves.toEqual({ externalize: expect.stringContaining(id), type: 'module' })

    environment.hot.send({ type: 'full-reload' })
    expect(send).toHaveBeenCalledTimes(2)
    await expect(request(file('static'))).resolves.toEqual({ code: 'transformed' })

    const next = await start()
    expect(next.id).not.toBe(id)
    await expect(request(file('static'))).resolves.toEqual({ externalize: expect.stringContaining(next.id), type: 'module' })
  })

  it('does not statically import `stripTypeScriptTypes`, which some runtimes do not provide', async () => {
    // a missing named export is a link error, so this would stop the module loading at all
    // on a runtime without it (such as Bun), even for a production build
    const source = await readFile(new URL('../src/native-runtime.ts', import.meta.url), 'utf8')
    expect(source).not.toMatch(/import\s*\{[^}]*\bstripTypeScriptTypes\b[^}]*\}\s*from\s*['"]node:module['"]/)
  })

  it.each<[string, Options]>([
    ['the runtime files of Nuxt are loaded with Vite', { isEnabled: false }],
    ['another builder is used', { isInstalled: false }],
    ['the server does not run in a worker', { runner: true }],
  ])('leaves every file to Vite when %s', async (_, options) => {
    const { environment, request } = setup(options)
    await expect(environment.fetchModule(entry)).resolves.toEqual({ code: 'transformed' })
    await expect(request(file('static'))).resolves.toEqual({ code: 'transformed' })
  })
})
