import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import type { Nuxt } from '@nuxt/schema'
import { dirname, join, normalize } from 'pathe'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { DevEnvironment, ViteDevServer } from 'vite'
import { SSRExternalResolvePlugin, toNativeRuntime } from '../src/plugins/ssr-external-resolve.ts'

let root: string
const dist = (file: string) => join(root, 'node_modules/nuxt/dist', file)

const FILES: Record<string, string> = {
  'leaf.mjs': 'import { join } from "node:path"\nexport const leaf = join("a", "b")',
  'parent.mjs': 'export { leaf } from "./leaf.mjs"',
  'cycle-a.mjs': 'import "./cycle-b.mjs"\nexport const a = 1',
  'cycle-b.mjs': 'import "./cycle-a.mjs"\nexport const b = 1',
  'meta.mjs': 'export const dev = import.meta.dev',
  'imports-meta.mjs': 'export { dev } from "./meta.mjs"',
  'vue.mjs': 'import { ref } from "vue"\nexport const r = ref()',
  'virtual.mjs': 'import x from "#build/x"\nexport default x',
  'computed.mjs': 'export const load = path => import(path)',
}

beforeAll(() => {
  root = normalize(realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-native-runtime-'))))
  for (const [file, code] of Object.entries({ ...FILES, '../../other/dist/leaf.mjs': FILES['leaf.mjs']! })) {
    mkdirSync(dirname(dist(file)), { recursive: true })
    writeFileSync(dist(file), code)
  }
})

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('toNativeRuntime', () => {
  it.each(['leaf.mjs', 'parent.mjs', 'cycle-a.mjs', 'cycle-b.mjs'])('loads %s with Node', (file) => {
    const result = { externalize: pathToFileURL(dist(file)).href, type: 'module' }
    expect(toNativeRuntime(dist(file))).toEqual(result)
    expect(toNativeRuntime(join('/@fs/', dist(file)))).toEqual(result)
  })

  it.each(['meta.mjs', 'imports-meta.mjs', 'vue.mjs', 'virtual.mjs', 'computed.mjs', 'missing.mjs', 'leaf.mjs?raw', '../../other/dist/leaf.mjs'])('leaves %s to Vite', (file) => {
    expect(toNativeRuntime(dist(file))).toBeUndefined()
  })
})

describe('SSRExternalResolvePlugin', () => {
  const load = (runner: string | undefined, noExternal: true | string[] = []) => {
    const fetchModule = vi.fn(() => Promise.resolve({ code: 'inlined' }))
    const environment = { fetchModule, config: { consumer: 'server', resolve: { noExternal, external: [] } } } as unknown as DevEnvironment
    const nuxt = { options: { dev: true }, serverBuild: { buildsSeparately: false }, _nitro: { options: { devServer: { runner } } } } as unknown as Nuxt
    const { configureServer } = SSRExternalResolvePlugin(nuxt) as { configureServer: { handler: (server: ViteDevServer) => void } }
    configureServer.handler({ environments: { ssr: environment } } as unknown as ViteDevServer)
    return environment.fetchModule(dist('leaf.mjs'), '/importer.mjs')
  }

  it('loads runtime files with Node only when the server runs in Node', async () => {
    await expect(load(undefined)).resolves.toHaveProperty('externalize')
    await expect(load('node-worker')).resolves.toHaveProperty('externalize')
    await expect(load('miniflare')).resolves.toEqual({ code: 'inlined' })
    await expect(load(undefined, true)).resolves.toEqual({ code: 'inlined' })
  })
})
