import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'pathe'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createServer } from 'vite'
import type { InlineConfig } from 'vite'
import { buildNuxt, loadNuxt } from '@nuxt/kit'

const fixtureDir = resolve(import.meta.dirname, '../../../test/fixtures/minimal')

async function resolveClientViteConfig (dev: boolean): Promise<InlineConfig> {
  const buildDir = await mkdtemp(join(tmpdir(), 'nitro-vite-environment-'))
  onTestFinished(() => rm(buildDir, { recursive: true, force: true }))
  const nuxt = await loadNuxt({
    cwd: fixtureDir,
    dev,
    overrides: { buildDir, ssr: false, test: true, devtools: { enabled: false } },
  })
  try {
    return await new Promise<InlineConfig>((resolve, reject) => {
      nuxt.hook('vite:configResolved', (config, { isClient }) => {
        if (isClient) {
          resolve(config)
          throw new Error('_stop_')
        }
      })
      buildNuxt(nuxt).catch((error) => {
        if (!String(error).includes('_stop_')) {
          reject(error)
        }
      })
    })
  } finally {
    await nuxt.close()
  }
}

describe('nitro vite environment', () => {
  it('should not register the nitro environment when a build config starts a dev server', { timeout: 60_000 }, async () => {
    const config = await resolveClientViteConfig(false)
    const server = await createServer({ ...config, root: fixtureDir, server: { middlewareMode: true, hmr: false, ws: false } })
    onTestFinished(() => server.close())
    expect(Object.keys(server.environments)).not.toContain('nitro')
  })
})
