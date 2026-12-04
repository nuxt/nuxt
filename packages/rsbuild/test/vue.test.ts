import { join } from 'pathe'
import { describe, expect, it } from 'vitest'
import type { NuxtConfig } from '@nuxt/schema'
import { loadNuxt } from '@nuxt/kit'
import { createRsbuild } from '@rsbuild/core'
import type { Rspack } from '@rsbuild/core'

import { resolveRsbuildConfig } from '../src/config.ts'

const fixtureDir = join(import.meta.dirname, '../../../test/fixtures/minimal')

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
