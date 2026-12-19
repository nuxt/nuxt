import { describe, expect, it, vi } from 'vitest'
import { runWithNuxtContext } from '@nuxt/kit'
import type { Nuxt, NuxtOptions, NuxtServerBuilderMeta } from '@nuxt/schema'

import islandsV2Module from '../src/islands-v2/module.ts'

type ComponentIslands = NuxtOptions['experimental']['componentIslands']

const NITRO_SERVER: NuxtServerBuilderMeta = { contract: 1, serverApis: ['nitro3', 'nuxt', 'nitro2'], engine: { name: 'nitro', major: 3 }, serverBuild: 'either' }
const NITROPACK_SERVER: NuxtServerBuilderMeta = { contract: 1, serverApis: ['nitro2', 'nuxt'], engine: { name: 'nitro', major: 2 }, serverBuild: 'separate' }

describe('islands v2 module', () => {
  it.each([
    ['v2 on nitropack-server', 'v2', '@nuxt/vite-builder', NITROPACK_SERVER],
    ['v2 as an object on nitropack-server', { version: 'v2' }, '@nuxt/vite-builder', NITROPACK_SERVER],
    ['v2 on webpack', 'v2', '@nuxt/webpack-builder', NITRO_SERVER],
    ['v2 on rspack', 'v2', '@nuxt/rspack-builder', NITRO_SERVER],
    ['v2 on rsbuild', 'v2', '@nuxt/rsbuild-builder', NITRO_SERVER],
    ['v2 on nitro-server', 'v2', '@nuxt/vite-builder', NITRO_SERVER],
    ['v2 on a server builder without meta', 'v2', '@nuxt/vite-builder', undefined],
  ] as [string, ComponentIslands, string, NuxtServerBuilderMeta | undefined][])('%s', async (_, componentIslands, builder, meta) => {
    const nuxt = createNuxt(componentIslands, builder, meta)
    await expect(runWithNuxtContext(nuxt, () => islandsV2Module({}, nuxt))).resolves.not.toBe(false)
  })

  it('registers vue.compilerOptions on build:before across builders when islands are active', async () => {
    const hooks = new Map<string, (() => void)[]>()
    const nuxt = createNuxt('v2', '@nuxt/webpack-builder', NITRO_SERVER)
    nuxt.hook = vi.fn((name: string, fn: any) => {
      hooks.set(name, [...hooks.get(name) ?? [], fn])
    }) as any

    await runWithNuxtContext(nuxt, () => islandsV2Module({}, nuxt))
    for (const fn of hooks.get('build:before') ?? []) { fn() }

    expect(nuxt.options.vue.compilerOptions.ssrRuntimeModuleName).toBe('#islands-v2/ssr/ssr-runtime')
    expect(nuxt.options.vue.compilerOptions.nodeTransforms?.length).toBe(2)
  })

  it('patches every vite:vue plugin and inserts the v2 plugins once after the last one', async () => {
    const nuxt = createNuxt('v2', '@nuxt/vite-builder', NITRO_SERVER)
    await islandsV2Module({}, nuxt)
    const extend = vi.mocked(nuxt.hook).mock.calls.find(([name]) => name === 'vite:extend')![1] as (ctx: { config: { plugins: unknown[] } }) => void
    const vue = () => ({ name: 'vite:vue', api: { options: {} } })
    const plugins = [{ name: 'before' }, vue(), vue(), { name: 'after' }]
    extend({ config: { plugins } })
    expect(plugins.map(plugin => (plugin as { name: string }).name)).toEqual(['before', 'vite:vue', 'vite:vue', 'islands-v2', 'after'])
    expect(plugins.filter(plugin => (plugin as { name: string }).name === 'vite:vue').map(plugin => (plugin as ReturnType<typeof vue>).api.options)).toEqual([{ patched: true }, { patched: true }])
  })
})

vi.mock('../src/islands-v2/plugins/index.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/islands-v2/plugins/index.ts')>()
  return {
    ...actual,
    IslandsV2Plugins: () => [{ name: 'islands-v2' }],
    withIslandsV2NodeTransform: (_nuxt: Nuxt, options: object) => ({ ...options, patched: true }),
  }
})

function createNuxt (componentIslands: ComponentIslands, builder: string, meta: NuxtServerBuilderMeta | undefined): Nuxt {
  return {
    options: {
      experimental: { componentIslands },
      builder,
      alias: {},
      dev: false,
      rootDir: '/app',
      srcDir: '/app',
      buildDir: '/app/.nuxt',
      _layers: [{ cwd: '/app', config: { rootDir: '/app', srcDir: '/app' } }],
      app: { buildAssetsDir: '/_nuxt/' },
      build: { templates: [] },
      vue: { compilerOptions: {} },
    },
    apps: {},
    hook: vi.fn(),
    hooks: { addHooks: vi.fn(), hook: vi.fn() },
    runWithContext: (fn: () => unknown) => fn(),
    _serverBuilder: { name: 'server-builder', bundle: () => Promise.resolve(), meta },
  } as unknown as Nuxt
}
