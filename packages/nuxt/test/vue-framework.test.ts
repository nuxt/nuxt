import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { dirname, join } from 'pathe'
import { createHooks } from 'hookable'
import { runWithNuxtContext } from '@nuxt/kit'
import { buildDiagnostics, bundlerDiagnostics, configDiagnostics } from '@nuxt/kit/internal'
import type { Nuxt, NuxtOptions } from 'nuxt/schema'

import { vueFramework } from '../src/core/vue.ts'
import pagesModule from '../src/pages/module.ts'
import metaModule from '../src/head/module.ts'
import componentsModule from '../src/components/module.ts'
import islandsV2Module from '../src/islands-v2/module.ts'

const tmpDir = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-vue-framework-')))

afterAll(() => rm(tmpDir, { recursive: true, force: true }))

async function write (path: string, contents: string) {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, contents)
}

async function createProject (vueVersion: string) {
  const rootDir = join(tmpDir, vueVersion)
  const vueDir = join(rootDir, 'node_modules/vue')
  await write(join(vueDir, 'package.json'), JSON.stringify({ name: 'vue', version: vueVersion, type: 'module', exports: { '.': './index.js', './*': './*' } }))
  await write(join(vueDir, 'index.js'), '')
  await mkdir(join(rootDir, 'app'), { recursive: true })
  return { rootDir, workspaceDir: rootDir, appDir: join(rootDir, 'app') }
}

function createNuxt (project: Awaited<ReturnType<typeof createProject>>, options: { dev?: boolean, _prepare?: boolean, vue?: Partial<NuxtOptions['vue']> } = {}) {
  const hooks = createHooks()
  return {
    options: {
      ...project,
      dev: false,
      _prepare: true,
      buildDir: join(project.rootDir, '.nuxt'),
      plugins: [],
      build: { templates: [] },
      ...options,
      vue: { ...options.vue },
    },
    hooks,
    hook: hooks.hook,
    callHook: hooks.callHook,
  } as unknown as Nuxt
}

function afterModules (nuxt: Nuxt) {
  return runWithNuxtContext(nuxt, () => vueFramework.afterModules(nuxt))
}

function pluginSources (nuxt: Nuxt) {
  return nuxt.options.plugins.map(plugin => typeof plugin === 'string' ? plugin : plugin.src)
}

describe('vue framework', async () => {
  const supported = await createProject('3.6.0')

  it('adds the page, head and component modules and the compat aliases to the options', async () => {
    const options = { ...supported, alias: {}, _modules: ['existing'] } as unknown as NuxtOptions
    await vueFramework.extendOptions(options)
    expect(options._modules).toStrictEqual(['existing', pagesModule, metaModule, componentsModule, islandsV2Module])
    expect(options.alias).toStrictEqual({
      'vue-demi': join(supported.appDir, 'compat/vue-demi'),
      '@vue/composition-api': join(supported.appDir, 'compat/capi'),
    })
  })

  it.each([
    { name: 'a production build', options: {}, app: ['nuxt:vue-packages', 'nuxt:bundled-vue'], server: ['nuxt:vue-packages', 'existing', 'nuxt:bundled-vue'] },
    { name: 'dev', options: { dev: true }, app: ['nuxt:vue-packages'], server: ['nuxt:vue-packages', 'existing'] },
    { name: 'the runtime compiler', options: { vue: { runtimeCompiler: true } }, app: ['nuxt:vue-packages'], server: ['nuxt:vue-packages', 'existing'] },
  ])('registers the plugins that resolve the Vue packages with $name', async ({ options, app, server }) => {
    const nuxt = createNuxt(supported, options)
    await runWithNuxtContext(nuxt, () => vueFramework.setup(nuxt))

    const vite = { plugins: [] as Array<{ name: string }>, environments: { client: {}, ssr: {} } }
    await nuxt.callHook('vite:extend', { config: vite } as any)
    expect(vite.plugins.map(plugin => plugin.name)).toStrictEqual(app)

    const nitro = { rollupConfig: { plugins: [{ name: 'existing' }] } }
    await nuxt.callHook('nitro:config', nitro as any)
    expect(nitro.rollupConfig.plugins.map(plugin => plugin.name)).toStrictEqual(server)
  })

  it('checks the version of vue unless Nuxt is preparing types', async () => {
    const outdated = await createProject('3.0.0')
    await write(join(outdated.appDir, 'node_modules/vue/package.json'), JSON.stringify({ name: 'vue', version: '3.1.0' }))
    const peer = vi.spyOn(buildDiagnostics, 'NUXT_B1023').mockImplementation(() => ({}) as any)
    const resolved = vi.spyOn(bundlerDiagnostics, 'NUXT_B7042').mockImplementation(() => ({}) as any)

    await afterModules(createNuxt(outdated, { _prepare: true }))
    expect(peer.mock.calls).toStrictEqual([])
    expect(resolved.mock.calls).toStrictEqual([])

    await afterModules(createNuxt(outdated, { _prepare: false }))
    expect(peer.mock.calls).toMatchObject([[{ name: 'vue', version: '3.1.0' }]])
    expect(resolved.mock.calls).toMatchObject([[{ version: '3.0.0', expected: '3.1.0' }]])
    peer.mockRestore()
    resolved.mockRestore()
  })

  it.each([
    '3.6.0-rc.6',
    '3.6.0',
    '3.6.1-beta.1',
    '3.7.0-alpha.1',
    '3.7.0',
  ])('installs the vapor interop plugin when the app resolves vue %s', async (version) => {
    const report = vi.spyOn(configDiagnostics, 'NUXT_B5024').mockImplementation(() => ({}) as any)
    try {
      const project = await createProject(version)
      const nuxt = createNuxt(project, { vue: { vapor: true } })
      await afterModules(nuxt)
      expect(pluginSources(nuxt)).toStrictEqual([join(project.appDir, 'plugins/vapor-interop.client')])
      expect(nuxt.options.vue.vapor).toBe(true)
      expect(report).not.toHaveBeenCalled()
    } finally {
      report.mockRestore()
    }
  })

  it.each([
    '3.5.20',
    '3.6.0-beta.1',
    '3.6.0-rc.5',
  ])('disables vapor when the app resolves vue %s', async (version) => {
    const report = vi.spyOn(configDiagnostics, 'NUXT_B5024').mockImplementation(() => ({}) as any)
    try {
      const project = await createProject(version)
      const nuxt = createNuxt(project, { vue: { vapor: true } })
      await afterModules(nuxt)
      expect(pluginSources(nuxt)).toStrictEqual([])
      expect(nuxt.options.vue.vapor).toBe(false)
      expect(report).toHaveBeenCalledOnce()
    } finally {
      report.mockRestore()
    }
  })

  it('applies `vue.config` in an app plugin', async () => {
    const nuxt = createNuxt(supported, { vue: { config: { idPrefix: 'nuxt' } } })
    await afterModules(nuxt)
    const template = nuxt.options.build.templates.find(template => template.filename === 'vue-app-config.mjs')!
    expect(pluginSources(nuxt)).toStrictEqual([template.dst])
    expect(await template.getContents!({} as any)).toContain('nuxtApp.vueApp.config["idPrefix"] = "nuxt"')
  })

  it('adds no app plugin for a `vue.config` without values', async () => {
    const nuxt = createNuxt(supported, { vue: { config: { idPrefix: undefined } } })
    await afterModules(nuxt)
    expect(pluginSources(nuxt)).toStrictEqual([])
  })
})
