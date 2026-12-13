import { join } from 'pathe'
import { describe, expect, it, vi } from 'vitest'
import type { Nuxt, NuxtConfig, NuxtOptions } from '@nuxt/schema'
import { loadNuxt } from '@nuxt/kit'
import { createRsbuild } from '@rsbuild/core'
import type { Rspack } from '@rsbuild/core'
import type { PluginVueOptions } from '@rsbuild/plugin-vue'

import { resolveRsbuildConfig } from '../src/config.ts'
import { resolveVueIntegration } from '../src/vue.ts'

const fixtureDir = join(import.meta.dirname, '../../../test/fixtures/minimal')

const pluginVue = vi.hoisted(() => vi.fn())

vi.mock('@rsbuild/plugin-vue', async (importOriginal) => {
  const original = await importOriginal<typeof import('@rsbuild/plugin-vue')>()
  pluginVue.mockImplementation(original.pluginVue)
  return { ...original, pluginVue }
})

type RuleSetRule = Rspack.RuleSetRule

function findVueLoaderOptions (rules: Rspack.RuleSetRules = []): Record<string, any> | undefined {
  for (const rule of rules) {
    if (!rule || typeof rule !== 'object') {
      continue
    }
    const uses = Array.isArray((rule as RuleSetRule).use) ? (rule as RuleSetRule).use as Rspack.RuleSetUseItem[] : []
    for (const use of uses) {
      if (use && typeof use === 'object' && 'loader' in use && use.loader?.includes('vue-loader')) {
        return use.options as Record<string, any>
      }
    }
    const nested = findVueLoaderOptions([...(rule as RuleSetRule).oneOf ?? [], ...(rule as RuleSetRule).rules ?? []])
    if (nested) {
      return nested
    }
  }
}

async function resolveVueLoader (overrides: NuxtConfig) {
  const nuxt = await loadNuxt({ cwd: fixtureDir, overrides: { builder: 'rsbuild', experimental: { webmcp: true }, ...overrides } })
  try {
    await nuxt.callHook('build:before')
    const config = await resolveRsbuildConfig(nuxt)
    const configs = await (await createRsbuild({ cwd: nuxt.options.rootDir, config })).initConfigs()
    return {
      nodeTransforms: nuxt.options.vue.compilerOptions.nodeTransforms,
      environments: configs.map(config => findVueLoaderOptions(config.module?.rules)),
    }
  } finally {
    await nuxt.close()
  }
}

describe('rsbuild vue-loader options', () => {
  const userTransform = () => {}
  const rsbuildTransform = () => {}

  it('compiles templates with the `vue` options', async () => {
    const { nodeTransforms, environments } = await resolveVueLoader({ vue: { compilerOptions: { nodeTransforms: [userTransform] } } })

    expect(nodeTransforms).toEqual([userTransform, expect.any(Function), expect.any(Function), expect.any(Function)])
    expect(environments).toHaveLength(2)
    for (const options of environments) {
      expect(options).toMatchObject({
        experimentalInlineMatchResource: false,
        compilerOptions: { preserveWhitespace: false, nodeTransforms },
        propsDestructure: true,
        transformAssetUrls: { img: ['src'], video: ['src', 'poster'] },
      })
    }
  }, 60_000)

  it('merges `rsbuild.vue.vueLoaderOptions` on top of the `vue` options', async () => {
    const { nodeTransforms, environments } = await resolveVueLoader({
      vue: { compilerOptions: { nodeTransforms: [userTransform] } },
      rsbuild: {
        vue: {
          vueLoaderOptions: {
            compilerOptions: { comments: true, nodeTransforms: [rsbuildTransform, userTransform] },
            transformAssetUrls: { img: ['data-src'] },
            propsDestructure: false,
          },
        },
      },
    })

    expect(nodeTransforms).toEqual([userTransform, expect.any(Function), expect.any(Function), expect.any(Function)])
    expect(environments).toHaveLength(2)
    for (const options of environments) {
      expect(options).toMatchObject({
        experimentalInlineMatchResource: false,
        compilerOptions: { preserveWhitespace: false, comments: true, nodeTransforms: [...nodeTransforms!, rsbuildTransform] },
        propsDestructure: false,
        transformAssetUrls: { img: ['data-src'], video: ['src', 'poster'] },
      })
    }
  }, 60_000)
})

function createNuxt (vue: Partial<NuxtOptions['vue']> = {}) {
  return { options: { srcDir: '/app', dev: true, debug: false, vue: { optionsApi: false, ...vue } } } as unknown as Nuxt
}

function vueLoaderOptionsOf (nuxt: Nuxt, options?: PluginVueOptions) {
  pluginVue.mockClear()
  resolveVueIntegration(nuxt, options)
  return (pluginVue.mock.calls[0]![0] as PluginVueOptions).vueLoaderOptions
}

describe('resolveVueIntegration', () => {
  it('compiles Vue files before emitting the client manifest', () => {
    expect(resolveVueIntegration(createNuxt()).plugins.map(plugin => plugin.name)).toStrictEqual(['rsbuild:vue', 'nuxt:vue-ssr'])
  })

  it('passes the `vue` options to the Vue loader', () => {
    const compilerOptions = { whitespace: 'preserve' as const }
    const transformAssetUrls = { video: ['src'] }
    expect(vueLoaderOptionsOf(createNuxt({ compilerOptions, transformAssetUrls, propsDestructure: true }))).toStrictEqual({
      compilerOptions,
      transformAssetUrls,
      propsDestructure: true,
      experimentalInlineMatchResource: false,
    })
  })

  it('prefers the Vue loader options of `rsbuild.vue`', () => {
    const nuxt = createNuxt({ propsDestructure: true, transformAssetUrls: { video: ['src'] } })
    expect(vueLoaderOptionsOf(nuxt, { vueLoaderOptions: { propsDestructure: false, hotReload: false } })).toMatchObject({
      propsDestructure: false,
      hotReload: false,
      transformAssetUrls: { video: ['src'] },
    })
  })

  it('defines the Vue feature flags', () => {
    expect(resolveVueIntegration(createNuxt({ optionsApi: true })).define).toStrictEqual({
      __VUE_OPTIONS_API__: true,
      __VUE_PROD_DEVTOOLS__: false,
      __VUE_PROD_HYDRATION_MISMATCH_DETAILS__: false,
    })
  })
})

describe('rsbuild vue config', () => {
  it('adds the Vue plugins and feature flags to the config of each environment', async () => {
    const nuxt = await loadNuxt({ cwd: fixtureDir, dev: false, ready: false, overrides: { builder: 'rsbuild', vue: { optionsApi: true }, rsbuild: { vue: { splitChunks: { vue: false } } } } })

    try {
      pluginVue.mockClear()
      const config = await resolveRsbuildConfig(nuxt)

      expect(pluginVue.mock.calls[0]![0]).toMatchObject({ splitChunks: { vue: false } })
      expect(config).not.toHaveProperty('vue')
      expect(config.plugins!.slice(0, 2).map(plugin => (plugin as { name: string }).name)).toStrictEqual(['rsbuild:vue', 'nuxt:vue-ssr'])
      for (const environment of ['client', 'ssr']) {
        expect(config.environments![environment]!.source!.define).toMatchObject({
          '__VUE_OPTIONS_API__': true,
          '__VUE_PROD_DEVTOOLS__': false,
          '__VUE_PROD_HYDRATION_MISMATCH_DETAILS__': false,
          'import.meta.client': environment === 'client',
        })
      }
    } finally {
      await nuxt.close()
    }
  }, 60_000)
})
