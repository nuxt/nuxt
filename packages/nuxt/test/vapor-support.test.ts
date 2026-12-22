import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { afterAll, expect, it, onTestFinished, vi } from 'vitest'
import { join } from 'pathe'
import { runWithNuxtContext } from '@nuxt/kit'
import { configDiagnostics } from '@nuxt/kit/internal'
import type { Nuxt } from 'nuxt/schema'

import { addBuiltinsAfterModules } from '../src/core/builtins.ts'

const tmpDir = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-vapor-support-')))

afterAll(() => rm(tmpDir, { recursive: true, force: true }))

async function installBuiltins (vueVersion: string) {
  const rootDir = join(tmpDir, vueVersion)
  const vueDir = join(rootDir, 'node_modules/vue')
  await mkdir(vueDir, { recursive: true })
  await writeFile(join(vueDir, 'package.json'), JSON.stringify({ name: 'vue', version: vueVersion }))
  const nuxt = {
    options: { rootDir, workspaceDir: rootDir, appDir: join(rootDir, 'app'), pages: false, plugins: [], experimental: {}, features: {}, vue: { vapor: true } },
    hook: () => () => {},
  } as unknown as Nuxt
  const report = vi.spyOn(configDiagnostics, 'NUXT_B5024').mockImplementation(() => ({}) as any)
  onTestFinished(() => report.mockRestore())
  await runWithNuxtContext(nuxt, () => addBuiltinsAfterModules(nuxt))
  const plugins = nuxt.options.plugins.map(plugin => typeof plugin === 'string' ? plugin : plugin.src)
  return { nuxt, report, hasInteropPlugin: plugins.includes(join(rootDir, 'app/plugins/vapor-interop.client')) }
}

it.each([
  '3.6.0-rc.6',
  '3.6.0',
  '3.6.1-beta.1',
  '3.7.0-alpha.1',
  '3.7.0',
])('installs the vapor interop plugin when the app resolves vue %s', async (version) => {
  const { nuxt, report, hasInteropPlugin } = await installBuiltins(version)
  expect(hasInteropPlugin).toBe(true)
  expect(nuxt.options.vue.vapor).toBe(true)
  expect(report).not.toHaveBeenCalled()
})

it.each([
  '3.5.20',
  '3.6.0-beta.1',
  '3.6.0-rc.5',
])('disables vapor when the app resolves vue %s', async (version) => {
  const { nuxt, report, hasInteropPlugin } = await installBuiltins(version)
  expect(hasInteropPlugin).toBe(false)
  expect(nuxt.options.vue.vapor).toBe(false)
  expect(report).toHaveBeenCalledOnce()
})
