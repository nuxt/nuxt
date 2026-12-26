// AI-assisted test; pending human review.
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'pathe'
import { expect, it, onTestFinished } from 'vitest'
import type { NuxtHooks } from '@nuxt/schema'
import { loadNuxt } from '../src/index.ts'
import { setupTypes } from '../src/core/typescript.ts'

it.each([false, true])('resolves runtime-core types with an external Vue store (project copy: %s)', async (projectCopy) => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-hoist-')))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'project')
  const modules = join(root, 'node_modules')
  const core = '@vue/runtime-core'

  async function install (name: string, from: string, store: string) {
    const target = join(dir, 'store', store, 'node_modules', name)
    await mkdir(target, { recursive: true })
    await writeFile(join(target, 'package.json'), JSON.stringify({
      name, exports: { '.': { types: './index.d.mts', default: './index.mjs' }, './package.json': './package.json' },
    }))
    await writeFile(join(target, 'index.mjs'), 'export {}')
    await writeFile(join(target, 'index.d.mts'), 'export {}')
    const link = join(from, name)
    await mkdir(dirname(link), { recursive: true })
    await symlink(target, link, 'junction')
    return target
  }

  await install('vue', modules, 'vue')
  await install('@vue/runtime-dom', join(dir, 'store/vue/node_modules'), 'dom')
  const nested = await install(core, join(dir, 'store/dom/node_modules'), 'core')
  const expected = projectCopy ? await install(core, modules, 'hoisted-core') : nested

  const nuxt = await loadNuxt({ cwd: root, ready: false })
  onTestFinished(() => nuxt.close())
  // Keep the monorepo's own hoisted packages out of the fixture's search paths.
  nuxt.options.modulesDir = [modules]
  nuxt.options.typescript.hoist = [core, '@vue/runtime-vapor', 'missing-package', '@nuxt/schema']
  await nuxt.runWithContext(() => setupTypes(nuxt))
  const types: Parameters<NuxtHooks['prepare:types']>[0] = {
    references: [], declarations: [], nodeReferences: [], sharedReferences: [], serverReferences: [],
    tsConfig: {}, nodeTsConfig: {}, sharedTsConfig: {}, serverTsConfig: {},
  }
  await nuxt.callHook('prepare:types', types)
  for (const config of [types.tsConfig, types.sharedTsConfig, types.serverTsConfig]) {
    const paths = config.compilerOptions!.paths!
    expect(paths[core]).toEqual([expected])
    expect(paths['@vue/runtime-vapor']).toBeUndefined()
    expect(paths['missing-package']).toBeUndefined()
    expect(paths['@nuxt/schema']).toBeDefined()
    expect(paths['nuxt/schema']).toEqual(paths['@nuxt/schema'])
  }
  expect(types.nodeTsConfig.compilerOptions!.paths![core]).toEqual([join(expected, 'index.d.mts')])
})
