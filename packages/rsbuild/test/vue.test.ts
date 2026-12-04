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

async function resolveCompilerOptions (overrides: NuxtConfig) {
  const nuxt = await loadNuxt({ cwd: fixtureDir, overrides: { builder: 'rsbuild', experimental: { webmcp: true }, ...overrides } })
  try {
    await nuxt.callHook('build:before')
    const config = await resolveRsbuildConfig(nuxt)
    const configs = await (await createRsbuild({ cwd: nuxt.options.rootDir, config })).initConfigs()
    return {
      nodeTransforms: nuxt.options.vue.compilerOptions.nodeTransforms,
      environments: configs.map(config => findVueLoaderOptions(config.module?.rules)?.compilerOptions),
    }
  } finally {
    await nuxt.close()
  }
}

describe('rsbuild vue-loader options', () => {
  const userTransform = () => {}
  const rsbuildTransform = () => {}

  it('compiles templates with the node transforms in `vue.compilerOptions`', async () => {
    const { nodeTransforms, environments } = await resolveCompilerOptions({ vue: { compilerOptions: { nodeTransforms: [userTransform] } } })

    expect(nodeTransforms).toEqual([userTransform, expect.any(Function), expect.any(Function), expect.any(Function)])
    expect(environments).toEqual([
      { preserveWhitespace: false, nodeTransforms },
      { preserveWhitespace: false, nodeTransforms },
    ])
  }, 60_000)

  it('compiles templates with the node transforms in `vue.compilerOptions` when `rsbuild.vue.vueLoaderOptions.compilerOptions` is set', async () => {
    const { nodeTransforms, environments } = await resolveCompilerOptions({
      vue: { compilerOptions: { nodeTransforms: [userTransform] } },
      rsbuild: { vue: { vueLoaderOptions: { compilerOptions: { comments: true, nodeTransforms: [rsbuildTransform] } } } },
    })

    expect(nodeTransforms).toEqual([userTransform, expect.any(Function), expect.any(Function), expect.any(Function)])
    expect(environments).toEqual([
      { preserveWhitespace: false, comments: true, nodeTransforms: [rsbuildTransform, ...nodeTransforms!] },
      { preserveWhitespace: false, comments: true, nodeTransforms: [rsbuildTransform, ...nodeTransforms!] },
    ])
  }, 60_000)
})
