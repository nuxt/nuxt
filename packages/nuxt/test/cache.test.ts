import { mkdir, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import process from 'node:process'

import { getRandomPort } from 'get-port-please'
import { join } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { build, loadNuxt } from 'nuxt'
import type { Nuxt, NuxtBuildOutputs } from '@nuxt/schema'

import { cleanupCaches } from '../src/core/cache.ts'

async function resolveBuildOutputs (nuxt: Nuxt) {
  const resolved: Partial<Record<keyof NuxtBuildOutputs, string>> = {}
  for (const key of Object.keys(nuxt.buildOutputs) as Array<keyof NuxtBuildOutputs>) {
    resolved[key] = String(await nuxt.buildOutputs[key]())
  }
  return resolved
}

/** Boot a built server and return the HTML it renders for `/`. */
async function renderIndex (outputDir: string) {
  const port = await getRandomPort('127.0.0.1')
  const server = spawn(process.execPath, [join(outputDir, 'server/index.mjs')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: 'ignore',
  })
  try {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      const html = await fetch(`http://127.0.0.1:${port}/`).then(r => r.text()).catch(() => undefined)
      if (html) {
        return html
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error(`built server at ${outputDir} did not start`)
  } finally {
    server.kill()
  }
}

describe('buildCache', { concurrent: false, timeout: 120_000 }, async () => {
  const workspaceDir = await findWorkspaceDir()
  const tmpDir = join(workspaceDir, '.test/build-cache')

  beforeEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
    await mkdir(join(tmpDir, 'node_modules'), { recursive: true })
    await mkdir(join(tmpDir, 'project/node_modules'), { recursive: true })
    // Create a minimal app.vue so the build has something to compile
    await writeFile(join(tmpDir, 'project/app.vue'), '<template><div>hello</div></template>')
  })

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('should preserve buildId across cached builds', async () => {
    const rootDir = join(tmpDir, 'project')

    // First build (cache miss) with an explicit buildId
    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'preserved-id',
        experimental: { buildCache: true },
        dev: false,
        // Isolate the cache directory to avoid interference from other builds
        workspaceDir: tmpDir,
      },
    })
    expect(nuxt1.options.buildId).toBe('preserved-id')
    await build(nuxt1)

    // Read the buildId from the output manifest
    const manifestDir = join(nuxt1.options.buildDir, 'manifest')
    const latestJson = JSON.parse(await readFile(join(manifestDir, 'latest.json'), 'utf-8'))
    expect(latestJson.id).toBe('preserved-id')

    // Second build (cache hit) — provide a DIFFERENT buildId to prove the
    // cached one gets restored over this new one.
    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'new-id-should-be-overridden',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })

    // The buildId should have been restored to the cached value before modules
    // were initialised, overriding the 'new-id-should-be-overridden' value.
    expect(nuxt2.options.buildId).toBe('preserved-id')
    expect(nuxt2.options.runtimeConfig.app.buildId).toBe('preserved-id')

    await build(nuxt2)

    // Verify the manifest was written with the preserved buildId
    const latestJson2 = JSON.parse(await readFile(join(nuxt2.options.buildDir, 'manifest', 'latest.json'), 'utf-8'))
    expect(latestJson2.id).toBe('preserved-id')

    // Verify the per-build manifest exists
    const metaFile = join(nuxt2.options.buildDir, 'manifest', 'meta', 'preserved-id.json')
    expect(existsSync(metaFile)).toBe(true)
  })

  it.each(['pinned-id', '1.2.3'])('should cache and restore the buildId `%s` pinned in the runtime config', async (pinnedId) => {
    const rootDir = join(tmpDir, 'project')

    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        runtimeConfig: { app: { buildId: pinnedId } },
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)

    const latestJson = JSON.parse(await readFile(join(nuxt1.options.buildDir, 'manifest', 'latest.json'), 'utf-8'))
    expect(latestJson.id).toBe(pinnedId)

    // A cache hit reuses the client that embeds the pinned id, so the restored runtime config has to
    // carry that id rather than the one this build was configured with.
    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        runtimeConfig: { app: { buildId: 'changed-id' } },
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    expect(nuxt2.options.runtimeConfig.app.buildId).toBe(pinnedId)

    await build(nuxt2)

    const latestJson2 = JSON.parse(await readFile(join(nuxt2.options.buildDir, 'manifest', 'latest.json'), 'utf-8'))
    expect(latestJson2.id).toBe(pinnedId)
  })

  it('should fire build:done on cache hit', async () => {
    const rootDir = join(tmpDir, 'project')

    // First build (cache miss)
    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'done-test',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)

    // Second build (cache hit) — build:done should fire
    let buildDoneFired = false
    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'done-test-new',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
        hooks: {
          'build:done': () => { buildDoneFired = true },
        },
      },
    })
    await build(nuxt2)

    expect(buildDoneFired).toBe(true)
  })

  it('should restore build outputs on cache hit', async () => {
    const rootDir = join(tmpDir, 'project')
    await writeFile(join(rootDir, 'app.vue'), '<template><div class="box">hello</div></template><style scoped>.box { color: red }</style>')

    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'outputs-1',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)
    const expected = await resolveBuildOutputs(nuxt1)

    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'outputs-2',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt2)

    expect(await resolveBuildOutputs(nuxt2)).toStrictEqual(expected)
    expect(expected.clientManifest).not.toBe('export default {}')
    expect(expected.ssrStyles).not.toBe('export default {}')
  })

  it('should restore files with names longer than 100 bytes', { timeout: 300_000 }, async () => {
    const rootDir = join(tmpDir, 'project')
    const outputDir = join(rootDir, '.output')
    await writeFile(join(rootDir, 'app.vue'), '<template><NuxtPage /></template>')
    await mkdir(join(rootDir, 'pages'), { recursive: true })
    await writeFile(join(rootDir, 'pages/index.vue'), '<template><div>hello</div></template>')
    const longPageName = 'very-long-name-'.repeat(9) + 'page'
    await writeFile(join(rootDir, `pages/${longPageName}.vue`), '<template><div>long</div></template>')

    const overrides = {
      buildId: 'long-names-1',
      experimental: { buildCache: true },
      dev: false,
      workspaceDir: tmpDir,
    }

    const nuxt1 = await loadNuxt({ cwd: rootDir, overrides })
    await build(nuxt1)
    const serverChunksDir = join(nuxt1.options.buildDir, 'dist/server/_nuxt')
    const serverChunks = (await readdir(serverChunksDir)).sort()
    expect(serverChunks.some(file => file.startsWith(longPageName))).toBe(true)

    await rm(outputDir, { recursive: true, force: true })
    await rm(nuxt1.options.buildDir, { recursive: true, force: true })

    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: { ...overrides, buildId: 'long-names-2' },
    })
    expect(nuxt2.options.buildId).toBe('long-names-1')
    await build(nuxt2)

    expect((await readdir(serverChunksDir)).sort()).toStrictEqual(serverChunks)
    expect(existsSync(join(outputDir, 'server/index.mjs'))).toBe(true)
  })

  it('should render the same page on cache hit when the server builds as a vite environment', { timeout: 300_000 }, async () => {
    const rootDir = join(tmpDir, 'project')
    const outputDir = join(rootDir, '.output')
    await writeFile(join(rootDir, 'app.vue'), '<template><NuxtPage /></template>')
    await mkdir(join(rootDir, 'pages'), { recursive: true })
    await writeFile(join(rootDir, 'pages/index.vue'), '<template><div class="box">hello</div></template><style scoped>.box { color: red }</style>')

    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'page-styles-1',
        experimental: { buildCache: true },
        server: { builder: 'vite' },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)
    const expectedHtml = await renderIndex(outputDir)

    await rm(outputDir, { recursive: true, force: true })

    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'page-styles-2',
        experimental: { buildCache: true },
        server: { builder: 'vite' },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    expect(nuxt2.options.buildId).toBe('page-styles-1')
    await build(nuxt2)

    expect(await renderIndex(outputDir)).toBe(expectedHtml)
  })

  it.each([
    ['unreadable', '{"ssr-styles":'],
    ['from another nuxt version', JSON.stringify({ version: '0.0.0', state: { 'ssr-styles': {} } })],
  ])('should rebuild the client when its cached state is %s', { timeout: 300_000 }, async (_, contents) => {
    const rootDir = join(tmpDir, 'project')
    const outputDir = join(rootDir, '.output')

    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'client-state-1',
        experimental: { buildCache: true },
        server: { builder: 'vite' },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)
    const expectedHtml = await renderIndex(outputDir)

    const cacheDir = join(tmpDir, 'node_modules')
    const stateFiles = (await readdir(cacheDir, { recursive: true })).filter(file => file.endsWith('.client.json'))
    expect(stateFiles).toHaveLength(1)
    await writeFile(join(cacheDir, stateFiles[0]!), contents)

    await rm(outputDir, { recursive: true, force: true })

    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'client-state-2',
        experimental: { buildCache: true },
        server: { builder: 'vite' },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt2)

    expect(await renderIndex(outputDir)).toBe(expectedHtml)
  })

  it('should hit the cache when only an ignored file changes', async () => {
    const rootDir = join(tmpDir, 'project')

    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'ignored-1',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)

    await writeFile(join(rootDir, 'unit.spec.ts'), 'export const marker = 1')

    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'ignored-2',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    expect(nuxt2.options.buildId).toBe('ignored-1')
    await build(nuxt2)

    const latestJson = JSON.parse(await readFile(join(nuxt2.options.buildDir, 'manifest', 'latest.json'), 'utf-8'))
    expect(latestJson.id).toBe('ignored-1')
  })

  it('should miss the cache when a file in `shared/` changes', async () => {
    const rootDir = join(tmpDir, 'project')
    const outputDir = join(rootDir, '.output')
    // with a config file and an `app/` directory, `shared/` sits outside `srcDir`
    await writeFile(join(rootDir, 'nuxt.config.ts'), 'export default {}')
    await rm(join(rootDir, 'app.vue'))
    await mkdir(join(rootDir, 'app'), { recursive: true })
    await writeFile(join(rootDir, 'app/app.vue'), '<template><div>{{ sharedMarker }}</div></template>')
    await mkdir(join(rootDir, 'shared/utils'), { recursive: true })
    await writeFile(join(rootDir, 'shared/utils/marker.ts'), 'export const sharedMarker = "shared-marker-v1"')

    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'shared-1',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)

    await writeFile(join(rootDir, 'shared/utils/marker.ts'), 'export const sharedMarker = "shared-marker-v2"')

    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'shared-2',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt2)

    const clientFiles = await readdir(join(outputDir, 'public/_nuxt'))
    const clientCode = await Promise.all(clientFiles.filter(f => f.endsWith('.js')).map(f => readFile(join(outputDir, 'public/_nuxt', f), 'utf-8')))
    expect(clientCode.some(code => code.includes('shared-marker-v2'))).toBe(true)
    expect(clientCode.some(code => code.includes('shared-marker-v1'))).toBe(false)
    // the buildId is only restored on a cache hit
    expect(nuxt2.options.buildId).toBe('shared-2')
  })

  it('should generate a new buildId when sources change', async () => {
    const rootDir = join(tmpDir, 'project')

    // First build with explicit buildId
    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'build-1',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)

    // Change app.vue to invalidate the cache
    await writeFile(join(rootDir, 'app.vue'), '<template><div>updated</div></template>')

    // Second build with a different explicit buildId (cache miss due to source change)
    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'build-2',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })

    // buildId should NOT be restored to 'build-1' because the sources changed
    // (different hash means the .buildid file from the first build doesn't match)
    expect(nuxt2.options.buildId).toBe('build-2')
    await build(nuxt2)

    // Verify manifest uses the new buildId
    const latestJson = JSON.parse(await readFile(join(nuxt2.options.buildDir, 'manifest', 'latest.json'), 'utf-8'))
    expect(latestJson.id).toBe('build-2')
  })
})

describe('cleanupCaches', () => {
  it('should keep every file of the ten most recent cache entries', async () => {
    const workspaceDir = join(await findWorkspaceDir(), '.test/build-cache-cleanup')
    const cacheDir = join(workspaceDir, 'node_modules/.cache/nuxt/builds/vue')
    await rm(workspaceDir, { recursive: true, force: true })
    await mkdir(cacheDir, { recursive: true })

    const extensions = ['.tar', '.client.tar', '.client.json', '.buildid']
    for (let i = 0; i < 12; i++) {
      const time = new Date(Date.UTC(2024, 0, i + 1))
      for (const ext of extensions) {
        const file = join(cacheDir, `entry${i}${ext}`)
        await writeFile(file, '')
        await utimes(file, time, time)
      }
    }

    try {
      await cleanupCaches({ options: { workspaceDir, modulesDir: [] } } as unknown as Nuxt)
      const remaining = (await readdir(cacheDir)).sort()
      const expected = Array.from({ length: 10 }, (_, i) => extensions.map(ext => `entry${i + 2}${ext}`)).flat().sort()
      expect(remaining).toStrictEqual(expected)
    } finally {
      await rm(workspaceDir, { recursive: true, force: true })
    }
  })
})
