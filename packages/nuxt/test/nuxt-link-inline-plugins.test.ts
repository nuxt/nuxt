import { mkdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'
import { join, resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import type { NuxtConfig } from 'nuxt/schema'
import { loadNuxt } from '../src/index.ts'

const repoRoot = await findWorkspaceDir()
const fixtures: string[] = []

afterEach(async () => {
  await Promise.all(fixtures.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function inlineLinkPluginNames (overrides: NuxtConfig) {
  const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
  fixtures.push(rootDir)
  await mkdir(join(rootDir, 'app'), { recursive: true })
  await writeFile(join(rootDir, 'nuxt.config.ts'), 'export default {}')
  await writeFile(join(rootDir, 'app/app.vue'), '<template><NuxtLink to="/" /></template>')

  const nuxt = await loadNuxt({ cwd: rootDir, overrides })
  try {
    const config: { plugins: Array<{ name?: string }>, environments: Record<string, object> } = {
      plugins: [],
      environments: { ssr: {}, client: {} },
    }
    await nuxt.callHook('vite:extend', { config } as any)
    return config.plugins.map(plugin => plugin.name).filter(name => name?.startsWith('nuxt:nuxt-link-'))
  } finally {
    await nuxt.close()
  }
}

describe('inline NuxtLink build plugins', () => {
  it('are registered in production builds', async () => {
    await expect(inlineLinkPluginNames({ dev: false, test: false }))
      .resolves.toEqual(expect.arrayContaining(['nuxt:nuxt-link-ssr', 'nuxt:nuxt-link-client']))
  })

  it('are not registered in test builds, so `<NuxtLink>` can be stubbed', async () => {
    await expect(inlineLinkPluginNames({ dev: false, test: true })).resolves.toEqual([])
  })
})
