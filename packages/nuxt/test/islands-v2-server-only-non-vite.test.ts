import { mkdir, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dirname, join, resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import type { Nuxt } from '@nuxt/schema'
import { loadNuxt } from '../src/index.ts'
import { islandsV2NonViteServerOnlyPlugins } from '../src/islands-v2/plugins/index.ts'

describe('islands v2 server-only guard without Vite', () => {
  let rootDir: string
  let nuxt: Nuxt

  beforeAll(async () => {
    rootDir = resolve(await findWorkspaceDir(), 'node_modules/.fixture', randomUUID())
    const files: Record<string, string> = {
      'app/components/Secret.server.vue': '<template><div>secret</div></template>',
      'app/components/Counter.vue': '<template><div>counter</div></template>',
      'node_modules/secret-pkg/package.json': JSON.stringify({ name: 'secret-pkg', version: '1.0.0' }),
      'node_modules/secret-pkg/Secret.server.vue': '<template><div>secret</div></template>',
    }
    for (const [file, contents] of Object.entries(files)) {
      await mkdir(dirname(join(rootDir, file)), { recursive: true })
      await writeFile(join(rootDir, file), contents)
    }
    nuxt = await loadNuxt({ cwd: rootDir, overrides: { pages: false, experimental: { componentIslands: false } } })
  })

  afterAll(async () => {
    await nuxt?.close()
    await rm(rootDir, { recursive: true, force: true })
  })

  it('refuses components registered by an alias or a package specifier', async () => {
    const serverOnly = { files: new Set(['~/components/Secret.server.vue', 'secret-pkg/Secret.server.vue']), pages: new Set<string>() }
    const [plugin] = islandsV2NonViteServerOnlyPlugins(nuxt, () => serverOnly)
    const load = (id: string) => (plugin!.load as (id: string) => Promise<unknown>)(id)

    await expect(load(join(rootDir, 'app/components/Secret.server.vue'))).rejects.toThrow('is server-only and cannot load on the client')
    await expect(load(join(rootDir, 'node_modules/secret-pkg/Secret.server.vue'))).rejects.toThrow('is server-only and cannot load on the client')
    await expect(load(join(rootDir, 'app/components/Counter.vue'))).resolves.toBeUndefined()
  })
})
