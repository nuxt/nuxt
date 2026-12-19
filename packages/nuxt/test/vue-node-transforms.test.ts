import { mkdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { dirname, join, resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import type { CompilerOptions, NodeTransform } from '@vue/compiler-core'

import { createApp, generateApp } from '../src/core/app.ts'
import { loadNuxt } from '../src/index.ts'

const repoRoot = await findWorkspaceDir()

const files = {
  'nuxt.config.ts': 'export default {}',
  'app/pages/index.vue': '<template><div /></template>',
  'app/components/ProductCard.vue': '<template><div /></template>',
}

const sfc = `<script setup>
/**
 * Add a product to the cart. Use when the user wants to buy it.
 * @tool
 */
function addToCart (sku) {}
</script>
<template>
  <ProductCard />
  <NuxtLink to="/missing" />
  <button @click="addToCart('tea')">Add</button>
</template>`

async function loadApp () {
  const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
  onTestFinished(() => rm(rootDir, { recursive: true, force: true }))
  for (const [name, contents] of Object.entries(files)) {
    await mkdir(dirname(join(rootDir, name)), { recursive: true })
    await writeFile(join(rootDir, name), contents)
  }
  const userTransform: NodeTransform = () => {}
  const nuxt = await loadNuxt({
    cwd: rootDir,
    ready: false,
    overrides: {
      experimental: { webmcp: true },
      vue: { compilerOptions: { comments: true, nodeTransforms: [userTransform] } },
    },
  })
  onTestFinished(() => nuxt.close())
  const configured = nuxt.options.vue.compilerOptions
  await nuxt.ready()
  nuxt.apps.default = createApp(nuxt)
  await generateApp(nuxt, nuxt.apps.default, { filter: template => template.filename === 'routes.mjs' })
  await nuxt.callHook('build:before')
  return { nuxt, rootDir, configured, userTransform }
}

function compile (compilerOptions: CompilerOptions, filename: string) {
  const { descriptor } = parse(sfc, { filename })
  const script = compileScript(descriptor, { id: 'test' })
  return compileTemplate({
    id: 'test',
    filename,
    source: descriptor.template!.content,
    ast: descriptor.template!.ast,
    compilerOptions: { ...compilerOptions, bindingMetadata: script.bindings },
  }).code
}

describe('vue node transforms', () => {
  it('adds the transforms of Nuxt to `vue.compilerOptions` without writing to the builder options', async () => {
    const { nuxt, configured, userTransform } = await loadApp()

    expect(nuxt.options.vue.compilerOptions).not.toBe(configured)
    expect(configured.nodeTransforms).toEqual([userTransform])
    expect(nuxt.options.vue.compilerOptions).toEqual({ comments: true, nodeTransforms: [userTransform, expect.any(Function), expect.any(Function), expect.any(Function)] })
    expect(nuxt.options.vite.vue.template.compilerOptions).toBeUndefined()
    expect(nuxt.options.webpack.loaders.vue.compilerOptions).toBeUndefined()
    expect(nuxt.options.rsbuild.vue).toBeUndefined()
  })

  it('adds each transform once when `build:before` is called again', async () => {
    const { nuxt } = await loadApp()
    const nodeTransforms = nuxt.options.vue.compilerOptions.nodeTransforms

    await nuxt.callHook('build:before')

    expect(nuxt.options.vue.compilerOptions.nodeTransforms).toEqual(nodeTransforms)
  })

  it('resolves components, adds agent tools and reports template diagnostics with `vue.compilerOptions`', async () => {
    const { nuxt, rootDir } = await loadApp()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    onTestFinished(() => warn.mockRestore())
    warn.mockClear()

    const code = compile(nuxt.options.vue.compilerOptions, join(rootDir, 'app/pages/index.vue'))

    expect(code).toContain(`import _component_ProductCard from '${join(rootDir, 'app/components/ProductCard.vue')}'`)
    expect(code).toContain('_resolveDirective("agent-tool")')
    expect(warn.mock.calls.map(([message]) => String(message))).toContainEqual(expect.stringContaining('`<NuxtLink to="/missing">` in `app/pages/index.vue`'))
  })
})
