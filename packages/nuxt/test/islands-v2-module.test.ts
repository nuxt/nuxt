import { describe, expect, it, vi } from 'vitest'
import { runWithNuxtContext } from '@nuxt/kit'
import type { Nuxt, NuxtOptions, NuxtServerBuilderMeta } from '@nuxt/schema'

import islandsV2Module from '../src/islands-v2/module.ts'

type ComponentIslands = NuxtOptions['experimental']['componentIslands']

const NITRO_SERVER: NuxtServerBuilderMeta = { contract: 1, serverApis: ['nitro3', 'nuxt', 'nitro2'], engine: { name: 'nitro', major: 3 }, serverBuild: 'either' }
const NITROPACK_SERVER: NuxtServerBuilderMeta = { contract: 1, serverApis: ['nitro2', 'nuxt'], engine: { name: 'nitro', major: 2 }, serverBuild: 'separate' }

describe('islands v2 module', () => {
  it.each([
    ['nitropack-server', true, '@nuxt/vite-builder', NITROPACK_SERVER],
    ['an object on nitropack-server', { remoteIsland: true }, '@nuxt/vite-builder', NITROPACK_SERVER],
    ['webpack', true, '@nuxt/webpack-builder', NITRO_SERVER],
    ['rspack', true, '@nuxt/rspack-builder', NITRO_SERVER],
    ['rsbuild', true, '@nuxt/rsbuild-builder', NITRO_SERVER],
    ['nitro-server', true, '@nuxt/vite-builder', NITRO_SERVER],
    ['a server builder without meta', true, '@nuxt/vite-builder', undefined],
  ] as [string, ComponentIslands, string, NuxtServerBuilderMeta | undefined][])('%s', async (_, componentIslands, builder, meta) => {
    const nuxt = createNuxt(componentIslands, builder, meta)
    await expect(runWithNuxtContext(nuxt, () => islandsV2Module({}, nuxt))).resolves.not.toBe(false)
  })

  it('registers vue.compilerOptions on build:before across builders when islands are active', async () => {
    const hooks = new Map<string, (() => void)[]>()
    const nuxt = createNuxt(true, '@nuxt/webpack-builder', NITRO_SERVER)
    nuxt.hook = vi.fn((name: string, fn: any) => {
      hooks.set(name, [...hooks.get(name) ?? [], fn])
    }) as any

    await runWithNuxtContext(nuxt, () => islandsV2Module({}, nuxt))
    for (const fn of hooks.get('build:before') ?? []) { fn() }

    expect(nuxt.options.vue.compilerOptions.ssrRuntimeModuleName).toBe('#islands-v2/ssr/ssr-runtime')
    expect(nuxt.options.vue.compilerOptions.nodeTransforms?.length).toBe(3)
  })

  it('patches every vite:vue plugin and inserts the v2 plugins once after the last one', async () => {
    const nuxt = createNuxt(true, '@nuxt/vite-builder', NITRO_SERVER)
    await islandsV2Module({}, nuxt)
    const extend = vi.mocked(nuxt.hook).mock.calls.find(([name]) => name === 'vite:extend')![1] as (ctx: { config: { plugins: unknown[] } }) => Promise<void>
    const vue = () => ({ name: 'vite:vue', api: { options: {} } })
    const plugins = [{ name: 'before' }, vue(), vue(), { name: 'after' }]
    await extend({ config: { plugins } })
    expect(plugins.map(plugin => (plugin as { name: string }).name)).toEqual(['before', 'vite:vue', 'vite:vue', 'vite:vue', 'islands-v2', 'after'])
    const vuePlugins = plugins.filter(plugin => (plugin as { name: string }).name === 'vite:vue') as Array<ReturnType<typeof vue> & { applyToEnvironment?: (environment: { name: string }) => unknown }>
    expect(vuePlugins.slice(0, 2).map(plugin => plugin.api.options)).toEqual([{ patched: true }, { patched: true }])
    expect(vuePlugins[2]!.api.options).not.toEqual({ patched: true })
  })

  /**
   * @see https://github.com/nuxt/nuxt/issues/37798
   */
  it('compiles Vue in the nitro environment without the islands SSR runtime', async () => {
    const nuxt = createNuxt(true, '@nuxt/vite-builder', NITRO_SERVER)
    await islandsV2Module({}, nuxt)
    const extend = vi.mocked(nuxt.hook).mock.calls.find(([name]) => name === 'vite:extend')![1] as (ctx: { config: { plugins: unknown[] } }) => Promise<void>
    const userTransform = () => {}
    const serverVue = { name: 'vite:vue', api: { options: { template: { compilerOptions: { nodeTransforms: [userTransform] } } } }, applyToEnvironment: (environment: { name: string }) => environment.name !== 'client' }
    const plugins: unknown[] = [serverVue]
    await extend({ config: { plugins } })

    const patched = plugins[0] as typeof serverVue & { applyToEnvironment: (environment: { name: string }) => unknown }
    expect(await patched.applyToEnvironment({ name: 'nitro' })).toBe(false)
    expect(await patched.applyToEnvironment({ name: 'ssr' })).toBe(true)

    const nitroVue = plugins[1] as { name: string, applyToEnvironment: (environment: { name: string }) => unknown, api: { options: { template?: { compilerOptions?: { ssrRuntimeModuleName?: string, nodeTransforms?: unknown[] } } } } }
    expect(nitroVue.name).toBe('vite:vue')
    expect(nitroVue.applyToEnvironment({ name: 'nitro' })).toBe(true)
    expect(nitroVue.applyToEnvironment({ name: 'ssr' })).toBe(false)
    expect(nitroVue.api.options.template?.compilerOptions?.ssrRuntimeModuleName).toBeUndefined()
    expect(nitroVue.api.options.template?.compilerOptions?.nodeTransforms).toEqual([userTransform])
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
