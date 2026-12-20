import { mkdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dirname, join, resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { createUnplugin } from 'unplugin'
import { type InlineConfig, createBuilder, createServer, build as viteBuild } from 'vite'
import { type Compiler, webpack } from 'webpack'
import { rspack } from '@rspack/core'
import type { Nuxt } from '@nuxt/schema'
import { loadNuxt } from '../src/index.ts'
import { islandsV2NonViteServerOnlyPlugins } from '../src/islands-v2/plugins/index.ts'
import { islandsV2ServerOnlyPlugin } from '../src/islands-v2/plugins/server-only.ts'

const REFUSED = 'is server-only and cannot load on the client'
const secret = 'export default "secret"'

describe.each(['vite', 'webpack', 'rspack'] as const)('islands v2 server-only guard in a %s build', (bundler) => {
  let rootDir: string
  let nuxt: Nuxt

  beforeAll(async () => {
    rootDir = resolve(await findWorkspaceDir(), 'node_modules/.fixture', randomUUID())
    const files: Record<string, string> = {
      'package.json': '{}',
      'app/components/Secret.server.vue': secret,
      'app/components/Counter.vue': 'export default "counter"',
      'node_modules/secret-pkg/package.json': JSON.stringify({
        name: 'secret-pkg',
        version: '1.0.0',
        exports: {
          './*': './*',
          './conditional': { browser: './Browser.server.vue', default: './Node.server.vue' },
          './import-only': { import: './Secret.server.vue' },
          './require-only': { require: './Secret.server.vue' },
          './node-only': { node: './Secret.server.vue' },
          './dual': { import: './Secret.server.vue', require: './Browser.server.vue', default: './Node.server.vue' },
        },
      }),
      'node_modules/legacy-pkg/package.json': JSON.stringify({ name: 'legacy-pkg', version: '1.0.0', main: 'Main.vue', module: './Module.vue', browser: './Browser.vue' }),
      'node_modules/legacy-pkg/Main.vue': 'export default "main"',
      'node_modules/legacy-pkg/Module.vue': 'export default "module"',
      'node_modules/legacy-pkg/Browser.vue': 'export default "browser"',
      'node_modules/secret-pkg/Secret.server.vue': secret,
      'node_modules/secret-pkg/Browser.server.vue': secret,
      'node_modules/secret-pkg/Node.server.vue': secret,
    }
    for (const [file, contents] of Object.entries(files)) {
      await mkdir(dirname(join(rootDir, file)), { recursive: true })
      await writeFile(join(rootDir, file), contents)
    }
    nuxt = await loadNuxt({ cwd: rootDir, overrides: { pages: false, experimental: { componentIslands: false } } })
  })

  afterAll(async () => {
    await nuxt?.close()
    await rm(rootDir, { recursive: true, force: true })
  })

  async function build (registered: string, code: string, clientFiles: string[] = []): Promise<string[]> {
    const entry = join(rootDir, 'app/entry.js')
    await writeFile(entry, code)
    const files = { files: new Set([registered]), pages: new Set<string>(), clientFiles: new Set(clientFiles) }
    const alias = { '~': join(rootDir, 'app'), '#secret': 'secret-pkg', '#secret-file': 'secret-pkg/Secret.server.vue' }
    if (bundler === 'vite') {
      return viteBuild({
        root: rootDir,
        configFile: false,
        logLevel: 'silent',
        resolve: { alias },
        build: { write: false, rolldownOptions: { input: entry } },
        plugins: islandsV2ServerOnlyPlugin({ registry: { targets: new Map(), components: new Map() }, serverOnlyFiles: () => files }),
      }).then(() => [], (error: Error) => [error.message])
    }
    const plugin = createUnplugin(() => islandsV2NonViteServerOnlyPlugins(nuxt, () => files, () => serverCompiler as unknown as Compiler))
    const config = {
      mode: 'development' as const,
      target: 'web' as const,
      context: rootDir,
      entry,
      output: { path: join(rootDir, 'dist') },
      resolve: { alias },
    }
    const serverConfig = { ...config, target: 'node' as const, resolve: { alias: { ...alias, '#server': 'secret-pkg/conditional' } } }
    const serverCompiler = bundler === 'webpack' ? webpack(serverConfig) : rspack(serverConfig)
    const compiler = bundler === 'webpack'
      ? webpack({ ...config, plugins: [plugin.webpack()].flat() })
      : rspack({ ...config, plugins: [plugin.rspack()].flat() })
    return new Promise((resolve, reject) => {
      compiler!.run((error: Error | null, stats?: { toJson: (options: { all: false, errors: true }) => { errors?: { message: string }[] } }) => {
        const errors = stats?.toJson({ all: false, errors: true }).errors?.map(error => error.message) ?? []
        compiler!.close(() => error ? reject(error) : resolve(errors))
      })
    })
  }

  it.each([
    ['a file alias', '~/components/Secret.server.vue', 'import value from "./components/Secret.server.vue"; console.log(value)'],
    ['a package specifier', 'secret-pkg/Secret.server.vue', 'import value from "secret-pkg/Secret.server.vue"; console.log(value)'],
    ['an alias of a package', '#secret/Secret.server.vue', 'import value from "secret-pkg/Secret.server.vue"; console.log(value)'],
    ['an alias of a package file', '#secret-file', 'import value from "secret-pkg/Secret.server.vue"; console.log(value)'],
    ['a package export with a browser condition', 'secret-pkg/conditional', 'import value from "secret-pkg/conditional"; console.log(value)'],
    ['a package export behind an alias of the bundler, for its server file', '#secret/conditional', 'import value from "secret-pkg/Node.server.vue"; console.log(value)'],
    ['a package export with an import condition', 'secret-pkg/dual', 'import value from "secret-pkg/dual"; console.log(value)'],
    ['a package export with a require condition', 'secret-pkg/dual', 'console.log(require("secret-pkg/dual"))'],
    ['a package export loaded as a URL', 'secret-pkg/dual', 'console.log(new URL("secret-pkg/dual", import.meta.url))'],
  ])('refuses a component registered by %s', async (_, registered, code) => {
    expect(await build(registered, code)).toEqual([expect.stringContaining(REFUSED)])
  })

  it.each([
    ['its path', () => join(rootDir, 'node_modules/secret-pkg/Browser.server.vue')],
    ['a specifier', () => 'secret-pkg/Browser.server.vue'],
  ])('loads a target of a server-only export that %s also registers for the client', async (_, clientFile) => {
    const load = (file: string) => build('secret-pkg/dual', `console.log(require("secret-pkg/${file}"))`, [clientFile()])
    expect(await load('Browser.server.vue')).toEqual([])
    expect(await load('Secret.server.vue')).toEqual([expect.stringContaining(REFUSED)])
  })

  it.skipIf(bundler === 'vite')('refuses a component registered by an alias of the server build only', async () => {
    expect(await build('#server', 'import value from "secret-pkg/Node.server.vue"; console.log(value)')).toEqual([expect.stringContaining(REFUSED)])
  })

  it('loads a file registered by its path for the server and by a specifier for the client', async () => {
    expect(await build(join(rootDir, 'node_modules/secret-pkg/Secret.server.vue'), 'import value from "secret-pkg/Secret.server.vue"; console.log(value)', ['secret-pkg/Secret.server.vue'])).toEqual([])
  })

  it('refuses a package export that only has an import condition', async () => {
    expect(await build('secret-pkg/import-only', 'import value from "secret-pkg/import-only"; console.log(value)')).toEqual([expect.stringContaining(REFUSED)])
  })

  it.each(['Main.vue', 'Module.vue', 'Browser.vue'])('refuses `%s` of a package without exports', async (file) => {
    expect(await build('legacy-pkg', `import value from "legacy-pkg/${file}"; console.log(value)`)).toEqual([expect.stringContaining(REFUSED)])
  })

  describe.runIf(bundler === 'vite')('with a plugin that resolves a specifier to another file for the server', () => {
    const NODE = 'node_modules/secret-pkg/Node.server.vue'
    const IMPORT = 'import value from "secret-pkg/Node.server.vue"; console.log(value)'

    function config (clientFiles: string[] = [], pages: string[] = []): InlineConfig {
      const files = { files: new Set(['virtual-secret']), pages: new Set(pages), clientFiles: new Set(clientFiles) }
      return {
        root: rootDir,
        configFile: false,
        logLevel: 'silent',
        plugins: [
          {
            name: 'resolver',
            resolveId (id) {
              if (id === 'virtual-secret') { return join(rootDir, this.environment.config.consumer === 'client' ? 'node_modules/secret-pkg/Browser.server.vue' : NODE) }
            },
            transform (code, id) {
              // Stands in for the page meta plugin.
              if (pages.length && id.endsWith('?macro=true')) { return 'const __nuxt_page_meta = {}\nexport default __nuxt_page_meta' }
            },
          },
          ...islandsV2ServerOnlyPlugin({ registry: { targets: new Map(), components: new Map() }, serverOnlyFiles: () => files }),
        ],
      }
    }

    async function buildApp (code: string, order: string[], clientFiles?: string[], pages?: string[]): Promise<string[]> {
      await writeFile(join(rootDir, 'app/entry.js'), code)
      await writeFile(join(rootDir, 'app/server.js'), 'export default 1')
      const builder = await createBuilder({
        ...config(clientFiles, pages),
        build: { write: false },
        environments: {
          client: { build: { rolldownOptions: { input: join(rootDir, 'app/entry.js') } } },
          ssr: { build: { rolldownOptions: { input: join(rootDir, 'app/server.js') } } },
        },
      })
      try {
        for (const name of order) { await builder.build(builder.environments[name]!) }
        return []
      } catch (error) {
        return [(error as Error).message]
      }
    }

    it.each([
      ['an import', IMPORT],
      ['an import with a fragment', IMPORT.replace('.vue', '.vue#x')],
      ['a page meta import of a component', IMPORT.replace('.vue', '.vue?macro=true')],
      ['a URL', 'console.log(new URL("secret-pkg/Node.server.vue", import.meta.url))'],
    ])('refuses the server file through %s, whichever build runs first', async (_, code) => {
      expect(await buildApp(code, ['client', 'ssr'])).toEqual([expect.stringContaining(REFUSED)])
      expect(await buildApp(code, ['ssr', 'client'])).toEqual([expect.stringContaining(REFUSED)])
    })

    it.each([[['client', 'ssr']], [['ssr', 'client']]])('loads the page meta of a server page, but not the page, in the order %s', async (order) => {
      expect(await buildApp(IMPORT.replace('.vue', '.vue?macro=true'), order, [], ['virtual-secret'])).toEqual([])
      expect(await buildApp(IMPORT, order, [], ['virtual-secret'])).toEqual([expect.stringContaining(REFUSED)])
    })

    it.each([[['client', 'ssr']], [['ssr', 'client']]])('builds other components, and the server file once it is registered for the client, in the order %s', async (order) => {
      expect(await buildApp('import value from "./components/Counter.vue"; console.log(value)', order)).toEqual([])
      expect(await buildApp(IMPORT, order, [join(rootDir, NODE)])).toEqual([])
    })

    it('refuses the server file in development', async () => {
      const server = await createServer({ ...config(), server: { middlewareMode: true, ws: false }, optimizeDeps: { noDiscovery: true } })
      try {
        const { client } = server.environments
        await expect(client.transformRequest(`/@fs/${join(rootDir, NODE)}`)).rejects.toThrow(REFUSED)
        await expect(client.transformRequest(`/@fs/${join(rootDir, 'app/components/Counter.vue')}`)).resolves.toBeTruthy()
      } finally {
        await server.close()
      }
    })
  })

  it.each(['#secret/Secret.server.vue', 'secret-pkg/import-only', 'secret-pkg/require-only', 'secret-pkg/node-only', 'missing-pkg/Secret.vue'])('loads other components when `%s` is registered', async (registered) => {
    expect(await build(registered, 'import value from "./components/Counter.vue"; console.log(value)')).toEqual([])
  })
})
