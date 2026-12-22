import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'pathe'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildNuxt, loadNuxt } from '@nuxt/kit'

const fixtureDir = resolve(import.meta.dirname, '../../../test/fixtures/minimal')

async function listFiles (dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) {
      files.push(...await listFiles(join(dir, entry.name), name))
    } else {
      files.push(name)
    }
  }
  return files
}

describe('experimental.noVueServer', () => {
  it('leaves the Vue server renderer out of the Nitro server bundle', { timeout: 120_000 }, async () => {
    const root = await mkdtemp(join(tmpdir(), 'nuxt-no-vue-server-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const buildDir = join(root, '.nuxt')
    const outputDir = join(root, '.output')
    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      dev: false,
      overrides: {
        buildDir,
        experimental: { noVueServer: true },
        nitro: { output: { dir: outputDir } },
      },
    })
    try {
      await buildNuxt(nuxt)
    } finally {
      await nuxt.close()
    }
    const files = await listFiles(join(outputDir, 'server'))
    expect(files).toContain('index.mjs')
    expect(files.filter(file => file.includes('ssr-renderer') || file.startsWith('_ssr/'))).toEqual([])
  })
})
