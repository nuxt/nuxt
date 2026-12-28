import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@nuxt/kit', () => ({ addTemplate: vi.fn() }))

const { setupAppManifest } = await import('../src/app-manifest.ts')

let buildDir: string | undefined

afterEach(async () => {
  if (buildDir) {
    await rm(buildDir, { recursive: true, force: true })
    buildDir = undefined
  }
})

describe('setupAppManifest', () => {
  it('writes a stub manifest with the build id before the build', async () => {
    buildDir = await mkdtemp(join(tmpdir(), 'nitropack-manifest-'))
    const hooks: Record<string, () => Promise<void>> = {}
    const nuxt = {
      options: { buildDir, buildId: 'build-id', dev: false, _prepare: false, alias: {} as Record<string, string>, app: { buildAssetsDir: '/_nuxt/' }, runtimeConfig: { app: {} } },
      hook: (name: string, fn: () => Promise<void>) => { hooks[name] = fn },
    }
    setupAppManifest(nuxt as any, { publicAssets: [] }, { baseURL: '/', typesDir: join(buildDir, 'types') })
    await hooks['build:before']!()

    const manifest = JSON.parse(await readFile(join(buildDir, 'manifest/meta/build-id.json'), 'utf8'))
    expect(manifest).toEqual({ id: 'build-id', timestamp: expect.any(Number), prerendered: [] })
    expect(JSON.parse(await readFile(nuxt.options.alias['#app-manifest']!, 'utf8'))).toEqual(manifest)
  })
})
