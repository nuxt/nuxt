import { mkdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dirname, join, resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { createUnplugin } from 'unplugin'
import { build as viteBuild } from 'vite'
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

  it.each(['#secret/Secret.server.vue', 'secret-pkg/import-only', 'secret-pkg/require-only', 'secret-pkg/node-only', 'missing-pkg/Secret.vue'])('loads other components when `%s` is registered', async (registered) => {
    expect(await build(registered, 'import value from "./components/Counter.vue"; console.log(value)')).toEqual([])
  })
})
