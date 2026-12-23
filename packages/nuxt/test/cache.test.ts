import { Buffer } from 'node:buffer'
import { lstat, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import process from 'node:process'

import { getRandomPort } from 'get-port-please'
import { join } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { build, loadNuxt } from 'nuxt'
import { addCspSources, addRendererPlugin, addServerTemplate, addTemplate, addVitePlugin, defineNuxtModule, extendViteConfig, useNuxt } from '@nuxt/kit'
import { defu } from 'defu'
import { packTar } from 'modern-tar'
import type { CSPKeyword, Nuxt, NuxtBuildOutputs, NuxtConfig, ViteConfig } from '@nuxt/schema'

import { withDiagnosticsAsync } from '../../../test/capture-console.ts'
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
  return (await fetchFromBuild(outputDir, '/')).text
}

async function fetchFromBuild (outputDir: string, path: string) {
  const port = await getRandomPort('127.0.0.1')
  const server = spawn(process.execPath, [join(outputDir, 'server/index.mjs')], {
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
    stdio: 'ignore',
  })
  try {
    const deadline = Date.now() + 30_000
    while (Date.now() < deadline) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`).catch(() => undefined)
      if (response) {
        return { headers: response.headers, text: await response.text() }
      }
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    throw new Error(`built server at ${outputDir} did not start`)
  } finally {
    server.kill()
  }
}

// the inline style extracted from the fixture's scoped `<style>` block
const INLINE_STYLE_RE = /<style[^>]*>[^<]*color\s*:\s*red/
const STYLESHEET_LINK_RE = /<link(?![^>]*\sdisabled[\s>])[^>]+rel="stylesheet"/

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

  it('should reuse the restored ssr build until its nitro inputs change', async () => {
    const rootDir = join(tmpDir, 'project')
    // as after `nuxt prepare`, so that every build uses the same `buildDir`
    await mkdir(join(rootDir, '.nuxt'))
    let buildDir = ''

    async function buildEnvironments (preset: string) {
      const built: string[] = []
      const nuxt = await loadNuxt({
        cwd: rootDir,
        overrides: {
          experimental: { buildCache: true },
          dev: false,
          workspaceDir: tmpDir,
          nitro: { preset },
          vite: { plugins: [{ name: 'record-builds', buildStart () { built.push(this.environment.name) } }] },
        },
      })
      buildDir = nuxt.options.buildDir
      await build(nuxt)
      return built
    }

    expect(await buildEnvironments('node-server')).toContain('ssr')
    await rm(buildDir, { recursive: true, force: true })
    await rm(join(rootDir, '.output'), { recursive: true, force: true })

    expect(await buildEnvironments('node-server')).not.toContain('ssr')
    expect(await renderIndex(join(rootDir, '.output'))).toContain('hello')

    // the preset changes the ssr resolve conditions, but not the cache key
    expect(await buildEnvironments('cloudflare-module')).toContain('ssr')
    await rm(buildDir, { recursive: true, force: true })
    expect(await buildEnvironments('cloudflare-module')).not.toContain('ssr')
  })

  it('should reuse and render ssr after buildDir moves from .nuxt to node_modules/.cache', async () => {
    const rootDir = join(tmpDir, 'project')
    async function buildOnce () {
      const built: string[] = []
      const nuxt = await loadNuxt({
        cwd: rootDir,
        overrides: {
          experimental: { buildCache: true },
          dev: false,
          workspaceDir: tmpDir,
          nitro: { preset: 'node-server' },
          vite: { plugins: [{ name: 'record-relocated-builds', buildStart () { built.push(this.environment.name) } }] },
        },
      })
      const buildDir = nuxt.options.buildDir
      await build(nuxt)
      return { buildDir, built }
    }

    const cold = await buildOnce()
    expect(cold.built).toContain('ssr')
    const coldNitroInfo = JSON.parse(await readFile(join(rootDir, '.output/nitro.json'), 'utf-8'))
    expect(coldNitroInfo.serverEntry).toBeTruthy()
    await rm(join(rootDir, '.output'), { recursive: true, force: true })

    const cached = await buildOnce()
    expect(cached.buildDir).not.toBe(cold.buildDir)
    expect(cached.built).not.toContain('client')
    expect(cached.built).not.toContain('ssr')
    expect(cached.built).not.toContain('nitro')
    const cachedNitroInfo = JSON.parse(await readFile(join(rootDir, '.output/nitro.json'), 'utf-8'))
    expect(cachedNitroInfo.serverEntry).toBe(coldNitroInfo.serverEntry)
    expect(await renderIndex(join(rootDir, '.output'))).toContain('hello')
  })

  it('should still run nitro and regenerate prerendered html on a warm build with prerender routes', async () => {
    const rootDir = join(tmpDir, 'project')
    const outputDir = join(rootDir, '.output')
    async function buildOnce () {
      const built: string[] = []
      const nuxt = await loadNuxt({
        cwd: rootDir,
        overrides: {
          experimental: { buildCache: true },
          dev: false,
          workspaceDir: tmpDir,
          nitro: { preset: 'node-server', prerender: { routes: ['/'] } },
          vite: { plugins: [{ name: 'record-prerender-cache-builds', buildStart () { built.push(this.environment.name) } }] },
        },
      })
      await build(nuxt)
      return built
    }

    await buildOnce()
    expect(await readFile(join(outputDir, 'public/index.html'), 'utf-8')).toContain('hello')
    await rm(outputDir, { recursive: true, force: true })

    const warmBuilt = await buildOnce()
    expect(warmBuilt).not.toContain('client')
    expect(warmBuilt).toContain('nitro')
    expect(await readFile(join(outputDir, 'public/index.html'), 'utf-8')).toContain('hello')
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
    const restored = await resolveBuildOutputs(nuxt2)

    expect(expected.clientManifest).not.toBe('export default {}')
    expect(expected.ssrStyles).not.toBe('export default {}')

    // the client bundle is never rebuilt on a hit, so everything derived from
    // it has to come back exactly as it was cached
    for (const key of ['clientManifest', 'clientPrecomputed', 'entryChunkName', 'serverEntry'] as const) {
      expect(restored[key], key).toBe(expected[key])
    }

    // the ssr environment still builds on a hit, so it regenerates these with
    // its own chunk names rather than the cached ones
    expect(restored.ssrStyles).not.toBe('export default {}')
    expect(restored.entryIds).not.toBe('export default []')
  })

  it('should restore CSP sriHashes build output on cache hit', async () => {
    const rootDir = join(tmpDir, 'project')
    await writeFile(join(rootDir, 'app.vue'), '<template><div class="box">hello</div></template><style scoped>.box { color: red }</style>')

    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'csp-outputs-1',
        csp: true,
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
        buildId: 'csp-outputs-2',
        csp: true,
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt2)
    const restored = await resolveBuildOutputs(nuxt2)

    expect(expected.sriHashes).toContain('sha384-')
    expect(restored.sriHashes).toBe(expected.sriHashes)
  })

  it('should refresh `csp:sriHashes` digests in a separately built server when a public script changes', async () => {
    const rootDir = join(tmpDir, 'project')
    const vendor = join(rootDir, 'public/vendor.js')
    await mkdir(join(rootDir, 'public'))
    const digest = (code: string) => `sha384-${createHash('sha384').update(code).digest('base64')}`

    async function buildWith (code: string) {
      await writeFile(vendor, code)
      const nuxt = await loadNuxt({
        cwd: rootDir,
        overrides: {
          csp: true,
          server: { builder: '@nuxt/nitropack-server' },
          experimental: { buildCache: true },
          dev: false,
          workspaceDir: tmpDir,
        },
      })
      nuxt.hook('csp:sriHashes', async (hashes) => {
        hashes['/vendor.js'] = digest(await readFile(vendor, 'utf-8'))
      })
      await build(nuxt)
      const serverDir = join(rootDir, '.output/server')
      const files = (await readdir(serverDir, { recursive: true })).filter(file => file.endsWith('.mjs') && !file.includes('node_modules'))
      return (await Promise.all(files.map(file => readFile(join(serverDir, file), 'utf-8')))).join('\n')
    }

    expect(await buildWith('window.vendor = 1')).toContain(digest('window.vendor = 1'))
    const server = await buildWith('window.vendor = 2')
    expect(server).toContain(digest('window.vendor = 2'))
    expect(server).not.toContain(digest('window.vendor = 1'))
  })

  it('should build nitro on cache hit', { timeout: 300_000 }, async () => {
    const rootDir = join(tmpDir, 'project')
    const outputDir = join(rootDir, '.output')
    await writeFile(join(rootDir, 'app.vue'), '<template><div class="box">hello</div></template><style scoped>.box { color: red }</style>')

    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'nitro-1',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)
    expect(existsSync(join(outputDir, 'server/index.mjs'))).toBe(true)
    const clientAssets = await readdir(join(outputDir, 'public/_nuxt'))
    expect(clientAssets.length).toBeGreaterThan(0)
    const expectedHtml = await renderIndex(outputDir)
    expect(expectedHtml).toMatch(INLINE_STYLE_RE)

    await rm(outputDir, { recursive: true, force: true })

    // the vue hash ignores `serverDir`, so this is a cache hit that must still
    // produce a server build including the new handler
    await mkdir(join(rootDir, 'server/api'), { recursive: true })
    await writeFile(join(rootDir, 'server/api/cached.ts'), 'export default () => ({ marker: "cached-route-marker" })')

    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'nitro-2',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    // the buildId is only restored on a cache hit
    expect(nuxt2.options.buildId).toBe('nitro-1')
    await build(nuxt2)

    expect(existsSync(join(outputDir, 'server/index.mjs'))).toBe(true)
    expect(await readdir(join(outputDir, 'public/_nuxt'))).toStrictEqual(clientAssets)

    const serverFiles = await readdir(join(outputDir, 'server'), { recursive: true, withFileTypes: true })
    const serverCode = await Promise.all(serverFiles.filter(f => f.isFile() && f.name.endsWith('.mjs')).map(f => readFile(join(f.parentPath, f.name), 'utf-8')))
    expect(serverCode.some(code => code.includes('cached-route-marker'))).toBe(true)

    // the ssr environment regenerates the inline styles map on a hit, so its
    // keys have to still match the modules the renderer looks up
    const html = await renderIndex(outputDir)
    expect(html).toMatch(INLINE_STYLE_RE)
    expect(html).toBe(expectedHtml)
  })

  it('should restore files with names longer than 100 bytes', { timeout: 300_000 }, async () => {
    const rootDir = join(tmpDir, 'project')
    const outputDir = join(rootDir, '.output')
    await writeFile(join(rootDir, 'app.vue'), '<template><NuxtPage /></template>')
    await mkdir(join(rootDir, 'pages'), { recursive: true })
    await writeFile(join(rootDir, 'pages/index.vue'), '<template><div class="box">hello</div></template>')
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
    const expectedHtml = await renderIndex(outputDir)
    expect(expectedHtml).toContain('hello')

    await rm(outputDir, { recursive: true, force: true })
    await rm(nuxt1.options.buildDir, { recursive: true, force: true })

    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: { ...overrides, buildId: 'long-names-2' },
    })
    expect(nuxt2.options.buildId).toBe('long-names-1')
    await build(nuxt2)

    expect(await renderIndex(outputDir)).toBe(expectedHtml)
  })

  it('should drop links to inlined page styles on cache hit', { timeout: 300_000 }, async () => {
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
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)
    const expectedHtml = await renderIndex(outputDir)
    expect(expectedHtml).toMatch(INLINE_STYLE_RE)
    expect(expectedHtml).not.toMatch(STYLESHEET_LINK_RE)

    await rm(outputDir, { recursive: true, force: true })

    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'page-styles-2',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    expect(nuxt2.options.buildId).toBe('page-styles-1')
    await build(nuxt2)

    expect(await renderIndex(outputDir)).toBe(expectedHtml)
  })

  it.each([
    ['unreadable', /\.client\.json$/, () => '{"ssr-styles":'],
    ['from another nuxt version', /^[\w-]+\.json$/, (manifest: string) => JSON.stringify({ ...JSON.parse(manifest), version: '0.0.0' })],
  ])('should rebuild the client when its cached state is %s', { timeout: 300_000 }, async (_, pattern, transform) => {
    const rootDir = join(tmpDir, 'project')
    const outputDir = join(rootDir, '.output')

    const nuxt1 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'client-state-1',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    await build(nuxt1)
    const expectedHtml = await renderIndex(outputDir)

    const cacheDir = join(tmpDir, 'node_modules/.cache/nuxt/builds/vue')
    const stateFiles = (await readdir(cacheDir)).filter(file => pattern.test(file))
    expect(stateFiles).toHaveLength(1)
    await writeFile(join(cacheDir, stateFiles[0]!), transform(await readFile(join(cacheDir, stateFiles[0]!), 'utf-8')))

    await rm(outputDir, { recursive: true, force: true })

    const built: string[] = []
    const nuxt2 = await loadNuxt({
      cwd: rootDir,
      overrides: {
        buildId: 'client-state-2',
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      },
    })
    // registered outside the options, which are part of the cache key
    nuxt2.hook('vite:extendConfig', (config) => {
      config.plugins!.push({ name: 'record-builds', buildStart () { built.push(this.environment.name) } })
    })
    await build(nuxt2)

    expect(built).toContain('client')
    expect(await renderIndex(outputDir)).toBe(expectedHtml.replaceAll('client-state-1', 'client-state-2'))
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
    expect(nuxt2.options.buildId).toBe('build-2')
    await build(nuxt2)

    // Verify manifest uses the new buildId
    const latestJson = JSON.parse(await readFile(join(nuxt2.options.buildDir, 'manifest', 'latest.json'), 'utf-8'))
    expect(latestJson.id).toBe('build-2')
  })
})

describe('buildCache invalidation', { concurrent: false, timeout: 120_000 }, async () => {
  const workspaceDir = await findWorkspaceDir()
  const tmpDir = join(workspaceDir, '.test/build-cache-invalidation')
  const rootDir = join(tmpDir, 'project')
  const outputDir = join(rootDir, '.output')

  beforeEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
    await mkdir(join(tmpDir, 'node_modules'), { recursive: true })
    await mkdir(join(rootDir, 'node_modules'), { recursive: true })
    await writeFile(join(rootDir, 'app.vue'), '<template><div>hello</div></template>')
    // as after `nuxt prepare`, so that every build uses the same `buildDir`
    await mkdir(join(rootDir, '.nuxt'))
  })

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  async function buildOnce (overrides: NuxtConfig = {}) {
    const built: string[] = []
    const nuxt = await loadNuxt({
      cwd: rootDir,
      overrides: defu(overrides, {
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
        vite: { plugins: [{ name: 'record-builds', buildStart () { built.push(this.environment.name) } }] },
      } satisfies NuxtConfig),
    })
    await build(nuxt)
    return { built, nuxt }
  }

  async function clientCode (dir = outputDir) {
    const files = await readdir(join(dir, 'public/_nuxt'))
    return (await Promise.all(files.filter(f => f.endsWith('.js')).map(f => readFile(join(dir, 'public/_nuxt', f), 'utf-8')))).join('\n')
  }

  it('should hit the cache on warm builds when `nitro.output.dir` is inside the project root', async () => {
    const overrides: NuxtConfig = { nitro: { preset: 'node-server', output: { dir: 'dist' } } }
    expect((await buildOnce(overrides)).built).toContain('client')
    expect((await buildOnce(overrides)).built).toStrictEqual([])
  })

  it.each([
    ['static preset', { nitro: { preset: 'static' } }, join(outputDir, 'public/index.html')],
    ['generate', { _generate: true, nitro: { static: true } }, join(outputDir, 'public/index.html')],
    ['custom `nitro.output.publicDir`', { nitro: { preset: 'static', output: { publicDir: '../custom-public' } } }, join(tmpDir, 'custom-public/index.html')],
  ] as const)('should hit the cache on warm static builds with a `dist` symlink (%s)', async (_, overrides, indexHtml) => {
    const cold = await buildOnce(overrides)
    expect(cold.built).toContain('client')
    expect((await lstat(join(rootDir, 'dist'))).isSymbolicLink()).toBe(true)
    expect(await readFile(indexHtml, 'utf-8')).toContain('hello')

    const warm = await buildOnce(overrides)
    expect(warm.built).not.toContain('client')
    expect(warm.nuxt.options.buildId).toBe(cold.nuxt.options.buildId)
    expect(await readFile(indexHtml, 'utf-8')).toContain('hello')
  })

  it.each([
    ['static preset', { nitro: { preset: 'static' } }],
    ['generate', { _generate: true, nitro: { static: true } }],
  ] as const)('should reuse a fresh static build after buildDir relocates (%s)', async (_, overrides) => {
    await rm(join(rootDir, '.nuxt'), { recursive: true, force: true })
    const cold = await buildOnce(overrides)
    expect(cold.built).toContain('client')
    expect(cold.nuxt.options.buildDir).toBe(join(rootDir, '.nuxt'))
    expect((await lstat(join(rootDir, 'dist'))).isSymbolicLink()).toBe(true)

    const warm = await buildOnce(overrides)
    expect(warm.nuxt.options.buildDir).not.toBe(cold.nuxt.options.buildDir)
    expect(warm.built).not.toContain('client')
    expect(warm.nuxt.options.buildId).toBe(cold.nuxt.options.buildId)
    expect(await readFile(join(outputDir, 'public/index.html'), 'utf-8')).toContain('hello')
  })

  it('should miss the cache when a file in a real `dist` directory changes', async () => {
    await mkdir(join(rootDir, 'dist'), { recursive: true })
    await writeFile(join(rootDir, 'dist/marker.ts'), 'export const marker = "real-dist-v1"')
    await writeFile(join(rootDir, 'dist/hash-input.txt'), 'v1')
    await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ marker }}</div></template><script setup>import { marker } from "./dist/marker"</script>')

    expect((await buildOnce()).built).toContain('client')
    expect((await buildOnce()).built).not.toContain('client')

    await writeFile(join(rootDir, 'dist/hash-input.txt'), 'v2')
    expect((await buildOnce()).built).toContain('client')
    expect((await buildOnce()).built).not.toContain('client')

    await writeFile(join(rootDir, 'dist/marker.ts'), 'export const marker = "real-dist-v2"')
    expect((await buildOnce()).built).toContain('client')
    expect(await clientCode()).toContain('real-dist-v2')
  })

  it('should still hash a `dist` symlink pointing to real source', async () => {
    const linkedSource = join(tmpDir, 'linked-source')
    await mkdir(linkedSource, { recursive: true })
    await writeFile(join(linkedSource, 'data.ts'), 'export const marker = "linked-v1"')
    await symlink(linkedSource, join(rootDir, 'dist'), 'junction')

    expect((await buildOnce()).built).toContain('client')
    expect((await buildOnce()).built).not.toContain('client')

    await writeFile(join(linkedSource, 'data.ts'), 'export const marker = "linked-v2"')
    expect((await buildOnce()).built).toContain('client')
  })

  it('should still hash a source symlink into an ignored directory like `vendor`', async () => {
    await mkdir(join(rootDir, 'vendor/data'), { recursive: true })
    await writeFile(join(rootDir, 'vendor/data/one.ts'), 'export default "first-marker"')
    await symlink(join(rootDir, 'vendor/data'), join(rootDir, 'linked'), 'junction')
    await writeFile(join(rootDir, 'app.vue'), '<script setup>\nconst modules = import.meta.glob("./linked/*.ts", { eager: true, import: "default" })\n</script><template><div>{{ Object.values(modules).join(",") }}</div></template>')

    expect((await buildOnce()).built).toContain('client')
    expect((await buildOnce()).built).not.toContain('client')

    await writeFile(join(rootDir, 'vendor/data/two.ts'), 'export default "second-marker"')
    expect((await buildOnce()).built).toContain('client')
    expect(await clientCode()).toContain('second-marker')
  })

  it('should ignore an output symlink inside a local layer root', async () => {
    const layerDir = join(rootDir, 'layers/base')
    await mkdir(join(layerDir, '.output/public'), { recursive: true })
    await writeFile(join(layerDir, 'nuxt.config.ts'), 'export default {}')
    await writeFile(join(layerDir, '.output/public/index.html'), '<html>v1</html>')
    await symlink(join(layerDir, '.output/public'), join(layerDir, 'dist'), 'junction')
    const overrides: NuxtConfig = { extends: ['./layers/base'] }

    expect((await buildOnce(overrides)).built).toContain('client')
    await writeFile(join(layerDir, '.output/public/index.html'), '<html>v2</html>')
    expect((await buildOnce(overrides)).built).not.toContain('client')
  })

  it('should reflect source edits made between `loadNuxt({ ready: false })` and `ready()`', async () => {
    const baseOverrides: NuxtConfig = {
      experimental: { buildCache: true },
      dev: false,
      workspaceDir: tmpDir,
    }
    const runBuild = async (beforeReady?: () => Promise<void>) => {
      const built: string[] = []
      const nuxt = await loadNuxt({
        cwd: rootDir,
        ready: false,
        overrides: baseOverrides,
      })
      nuxt.hook('vite:extendConfig', (config) => {
        config.plugins!.push({ name: 'record-builds', buildStart () { built.push(this.environment.name) } })
      })
      await beforeReady?.()
      await nuxt.ready()
      await build(nuxt)
      return built
    }

    expect(await runBuild()).toContain('client')
    expect(await runBuild()).not.toContain('client')
    expect(await runBuild(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
      await writeFile(join(rootDir, 'app.vue'), '<template><div>deferred-edit</div></template>')
    })).toContain('client')
    expect(await renderIndex(outputDir)).toContain('deferred-edit')
  })

  it('should miss the cache when options passed to `loadNuxt` change', async () => {
    await buildOnce({ app: { head: { title: 'first-title' } } })
    expect((await buildOnce({ app: { head: { title: 'first-title' } } })).built).not.toContain('client')

    const { built } = await buildOnce({ app: { head: { title: 'second-title' } } })
    expect(built).toContain('client')
    expect(await clientCode()).toContain('second-title')
  })

  it('should miss the cache when an environment variable that Vite inlines changes', async () => {
    await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ marker }}</div></template><script setup>const marker = import.meta.env.VITE_BUILD_CACHE_MARKER</script>')
    vi.stubEnv('VITE_BUILD_CACHE_MARKER', 'env-marker-1')
    try {
      await buildOnce()
      vi.stubEnv('VITE_BUILD_CACHE_MARKER', 'env-marker-2')
      expect((await buildOnce()).built).toContain('client')
      expect(await clientCode()).toContain('env-marker-2')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('should miss the cache when `SOURCE_DATE_EPOCH` changes', async () => {
    const latestTimestamp = async (nuxt: Nuxt) => JSON.parse(await readFile(join(nuxt.options.buildDir, 'manifest/latest.json'), 'utf-8')).timestamp
    vi.stubEnv('SOURCE_DATE_EPOCH', '1700000000')
    try {
      expect(await latestTimestamp((await buildOnce()).nuxt)).toBe(1_700_000_000_000)
      expect((await buildOnce()).built).not.toContain('client')

      vi.stubEnv('SOURCE_DATE_EPOCH', '1800000000')
      const { built, nuxt } = await buildOnce()
      expect(built).toContain('client')
      expect(await latestTimestamp(nuxt)).toBe(1_800_000_000_000)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('should miss the cache when a file outside the project that the app imports changes', async () => {
    await mkdir(join(tmpDir, 'external'), { recursive: true })
    await writeFile(join(tmpDir, 'external/marker.ts'), 'export const marker = "external-marker-1"')
    await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ marker }}</div></template><script setup>import { marker } from "../external/marker"</script>')

    await buildOnce({ buildId: 'external-1' })
    expect((await buildOnce({ buildId: 'external-2' })).nuxt.options.buildId).toBe('external-1')

    await writeFile(join(tmpDir, 'external/marker.ts'), 'export const marker = "external-marker-2"')
    const { built, nuxt } = await buildOnce({ buildId: 'external-3' })
    expect(built).toContain('client')
    expect(nuxt.options.buildId).toBe('external-3')
    expect(await clientCode()).toContain('external-marker-2')
  })

  it('should miss the cache when a template a module generates changes', async () => {
    await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ marker }}</div></template><script setup>import { marker } from "#build/marker.mjs"</script>')
    const markerModule = defineNuxtModule({
      setup () {
        addTemplate({ filename: 'marker.mjs', getContents: () => `export const marker = ${JSON.stringify(process.env.BUILD_CACHE_MODULE_MARKER)}` })
      },
    })
    vi.stubEnv('BUILD_CACHE_MODULE_MARKER', 'module-marker-1')
    try {
      await buildOnce({ modules: [markerModule] })
      vi.stubEnv('BUILD_CACHE_MODULE_MARKER', 'module-marker-2')
      expect((await buildOnce({ modules: [markerModule] })).built).toContain('client')
      expect(await clientCode()).toContain('module-marker-2')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  const defineInOptions = (define: Record<string, string>, nuxt: Nuxt) => { nuxt.options.vite.define = { ...nuxt.options.vite.define, ...define } }
  it.each<[string, string, (define: Record<string, string>, nuxt: Nuxt) => void]>([
    ['in the options', '@nuxt/nitro-server', defineInOptions],
    ['in the options', '@nuxt/nitropack-server', defineInOptions],
    ['with `extendViteConfig`', '@nuxt/nitro-server', (define) => { extendViteConfig((config) => { Object.assign(config.define!, define) }) }],
    ['in a plugin', '@nuxt/nitro-server', (define) => { addVitePlugin({ name: 'define-marker', config: () => ({ define }) }) }],
  ])('should miss the cache when a value that a module defines %s changes, with `%s`', async (_, builder, addDefine) => {
    await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ marker }}</div></template><script setup>const marker = __MARKER__</script>')
    const buildWithMarker = (marker: string) => buildOnce({
      server: { builder },
      nitro: { preset: 'node-server' },
      modules: [defineNuxtModule({
        setup (_options, nuxt) { addDefine({ __MARKER__: JSON.stringify(process.env.BUILD_CACHE_MODULE_MARKER) }, nuxt) },
      })],
      buildId: marker,
    })
    try {
      for (const marker of ['define-marker-1', 'define-marker-2']) {
        vi.stubEnv('BUILD_CACHE_MODULE_MARKER', marker)
        expect((await buildWithMarker(marker)).built).toStrictEqual(expect.arrayContaining(['client', 'ssr']))
        expect(await clientCode()).toContain(marker)
        expect(await renderIndex(outputDir)).toContain(`<div>${marker}</div>`)

        await rm(outputDir, { recursive: true, force: true })
        expect((await buildWithMarker(marker)).built).toStrictEqual([])
        expect(await clientCode()).toContain(marker)
        expect(await renderIndex(outputDir)).toContain(`<div>${marker}</div>`)
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('should hit the cache when what modules contribute is unchanged and `buildDir` moves', async () => {
    await rm(join(rootDir, '.nuxt'), { recursive: true })
    const overrides: NuxtConfig = {
      nitro: { preset: 'node-server' },
      modules: [defineNuxtModule({
        setup (_options, nuxt) {
          const { dst } = addTemplate({ filename: 'marker.mjs', getContents: () => 'export const marker = 1' })
          nuxt.options.alias['#marker'] = dst
          nuxt.options.vite.plugins!.push({ name: 'exposes-nuxt', api: { nuxt, startedAt: new WeakMap() } })
          extendViteConfig((config) => { config.define!.__MARKER_PATH__ = JSON.stringify(dst) })
        },
      })],
    }
    const cold = await buildOnce(overrides)
    expect(cold.built).toContain('client')

    const moved = await buildOnce(overrides)
    expect(moved.nuxt.options.buildDir).not.toBe(cold.nuxt.options.buildDir)
    expect(moved.built).toStrictEqual([])
    expect((await buildOnce(overrides)).built).toStrictEqual([])
  })

  it.each<[string, (config: ViteConfig) => void]>([
    ['experimental.renderBuiltUrl', (config) => { config.experimental = { renderBuiltUrl: () => ({ relative: true }) } }],
    ['environments.client.keepProcessEnv', (config) => { config.environments!.client!.keepProcessEnv = true }],
    ['legacy.inconsistentCjsInterop', (config) => { config.legacy = { inconsistentCjsInterop: true } }],
    ['assetsInclude', (config) => { config.assetsInclude = ['**/*.custom'] }],
    ['worker', (config) => { config.worker = { format: 'es', rolldownOptions: { output: { entryFileNames: 'custom/[name].js' } } } }],
  ])('should miss the cache when a module changes `%s` with `extendViteConfig`', async (_, changeConfig) => {
    let changed = false
    const overrides: NuxtConfig = {
      nitro: { preset: 'node-server' },
      modules: [defineNuxtModule({
        setup () { extendViteConfig((config) => { if (changed) { changeConfig(config) } }) },
      })],
    }
    await buildOnce(overrides)
    expect((await buildOnce(overrides)).built).toStrictEqual([])

    changed = true
    expect((await buildOnce(overrides)).built).toContain('client')
    expect((await buildOnce(overrides)).built).toStrictEqual([])
  })

  it('should keep files that a module writes to `buildDir` before the build on a cache hit', async () => {
    let contents = 'first'
    const overrides: NuxtConfig = {
      nitro: { preset: 'node-server' },
      hooks: {
        'build:before': async () => {
          const file = join(useNuxt().options.buildDir, 'written.txt')
          await writeFile(file, contents)
          await utimes(file, 1700000000, 1700000000)
        },
      },
    }
    await buildOnce(overrides)

    contents = 'other'
    const { built, nuxt } = await buildOnce(overrides)
    expect(built).not.toContain('client')
    expect(await readFile(join(nuxt.options.buildDir, 'written.txt'), 'utf-8')).toBe('other')
  })

  it.each<[string, NuxtConfig]>([
    ['a custom `typesDir` to `buildDir`', { typesDir: join(rootDir, '.types') }],
    ['the default `typesDir` to a custom `buildDir`', { typesDir: join(rootDir, '.nuxt'), buildDir: join(rootDir, '.build') }],
  ])('should miss the cache when an alias moves from %s', async (_, dirs) => {
    await mkdir(dirs.typesDir!, { recursive: true })
    await writeFile(join(dirs.typesDir!, 'marker.mjs'), 'export const marker = "in-types-dir"')
    await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ marker }}</div></template><script setup>import { marker } from "#marker"</script>')
    let dir: 'typesDir' | 'buildDir' = 'typesDir'
    const overrides: NuxtConfig = {
      ...dirs,
      nitro: { preset: 'node-server' },
      modules: [defineNuxtModule({
        setup (_options, nuxt) {
          addTemplate({ filename: 'marker.mjs', write: true, getContents: () => 'export const marker = "in-build-dir"' })
          nuxt.options.alias['#marker'] = join(nuxt.options[dir], 'marker.mjs')
        },
      })],
    }
    await buildOnce(overrides)
    expect((await buildOnce(overrides)).built).toStrictEqual([])

    dir = 'buildDir'
    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await clientCode()).toContain('in-build-dir')
  })

  it('should miss the cache when a custom `typesDir` and an alias into it change', async () => {
    await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ marker }}</div></template><script setup>import { marker } from "#marker"</script>')
    const makeOverrides = async (name: string): Promise<NuxtConfig> => {
      const typesDir = join(tmpDir, name)
      await mkdir(typesDir, { recursive: true })
      await writeFile(join(typesDir, 'marker.mjs'), `export const marker = "in-${name}"`)
      return { typesDir, alias: { '#marker': join(typesDir, 'marker.mjs') }, nitro: { preset: 'node-server' } }
    }
    await buildOnce(await makeOverrides('types-a'))
    expect((await buildOnce(await makeOverrides('types-b'))).built).toContain('client')
    expect(await clientCode()).toContain('in-types-b')
  })

  it('should build when the cached `buildDir` cannot be restored', async () => {
    const overrides: NuxtConfig = {
      nitro: { preset: 'node-server' },
      hooks: {
        'build:done': async () => {
          const dir = join(useNuxt().options.buildDir, 'obsolete')
          if (existsSync(dir)) { return }
          await mkdir(dir)
          await writeFile(join(dir, 'stamp.json'), '{}')
        },
      },
    }
    const { nuxt } = await buildOnce(overrides)
    const dir = join(nuxt.options.buildDir, 'obsolete')
    await rm(dir, { recursive: true })
    await writeFile(dir, '')
    await rm(outputDir, { recursive: true, force: true })

    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await renderIndex(outputDir)).toContain('hello')
  })

  describe('build id after a cached entry is rejected', () => {
    type LateChange = (value: number, nuxt: Nuxt) => void
    const changeTemplate: LateChange = (value) => { addTemplate({ filename: 'p.mjs', getContents: () => `export default ${value}` }) }
    const changeClientConfig: LateChange = (value) => { extendViteConfig((config) => { config.define!.__MARKER__ = String(value) }) }

    function buildWith (change: LateChange, value: number, overrides: NuxtConfig = {}) {
      return buildOnce(defu(overrides, {
        // the default is the same for every build in tests
        buildId: randomUUID(),
        nitro: { preset: 'node-server' },
        modules: [defineNuxtModule({ setup (_options, nuxt) { change(value, nuxt) } })],
      } satisfies NuxtConfig))
    }

    async function filesContaining (dir: string, text: string) {
      const entries = await readdir(dir, { recursive: true, withFileTypes: true })
      const files = entries.filter(entry => entry.isFile()).map(entry => join(entry.parentPath, entry.name))
      const matches = await Promise.all(files.map(async file => file.includes(text) || (await readFile(file, 'utf-8')).includes(text)))
      return files.filter((_, index) => matches[index])
    }

    const clearCaches = () => Promise.all([tmpDir, rootDir].map(dir => rm(join(dir, 'node_modules/.cache'), { recursive: true, force: true })))

    async function readManifest (output = outputDir) {
      const dir = join(output, 'public/_nuxt/builds')
      const latest = JSON.parse(await readFile(join(dir, 'latest.json'), 'utf-8')) as { id: string, timestamp: number }
      expect(await readdir(join(dir, 'meta'))).toStrictEqual([`${latest.id}.json`])
      const manifest = JSON.parse(await readFile(join(dir, 'meta', `${latest.id}.json`), 'utf-8')) as typeof latest & { prerendered: string[] }
      expect(manifest).toMatchObject(latest)
      return manifest
    }

    beforeEach(async () => {
      // the second build then uses another `buildDir`
      await rm(join(rootDir, '.nuxt'), { recursive: true })
      await writeFile(join(rootDir, 'app.vue'), [
        '<template><div :data-paths-id="buildId" :data-config-id="useRuntimeConfig().app.buildId" /></template>',
        '<script setup>import { buildId } from "#build/paths.mjs"</script>',
      ].join('\n'))
    })

    it.each<[string, string, LateChange, NuxtConfig]>([
      ['a template', '@nuxt/nitro-server', changeTemplate, {}],
      ['the client config', '@nuxt/nitro-server', changeClientConfig, {}],
      ['a template', '@nuxt/nitropack-server', changeTemplate, {}],
      ['a template of a prerendered app', '@nuxt/nitro-server', changeTemplate, { nitro: { prerender: { routes: ['/'] } } }],
      ['the client config of a prerendered app', '@nuxt/nitro-server', changeClientConfig, { nitro: { prerender: { routes: ['/'] } } }],
      ['a template of a prerendered app', '@nuxt/nitropack-server', changeTemplate, { nitro: { prerender: { routes: ['/'] } } }],
      ['a template of a prerendered app', '@nuxt/vite-server', changeTemplate, { nitro: { static: true } }],
      ['the client config of a prerendered app', '@nuxt/vite-server', changeClientConfig, { nitro: { static: true } }],
    ])('should publish a new id when %s changes, with `%s`', async (_, builder, change, config) => {
      // `@nuxt/vite-server` imports the built server to prerender, which a process does once for each path
      const [firstOutputDir, outputDir] = [join(tmpDir, randomUUID()), join(tmpDir, randomUUID())]
      const withOutput = (dir: string) => defu({ server: { builder }, nitro: { output: { dir } } }, config) as NuxtConfig
      const first = await buildWith(change, 1, withOutput(firstOutputDir))
      const firstManifest = await readManifest(firstOutputDir)
      expect(firstManifest.id).toBe(first.nuxt.options.buildId)

      const second = await buildWith(change, 2, withOutput(outputDir))
      expect(second.built).toStrictEqual(expect.arrayContaining(['client', 'ssr']))
      const { buildId } = second.nuxt.options
      const secondManifest = await readManifest(outputDir)
      expect(buildId).not.toBe(firstManifest.id)
      expect(second.nuxt.options.runtimeConfig.app.buildId).toBe(buildId)
      expect(secondManifest.id).toBe(buildId)
      expect(secondManifest.prerendered).toStrictEqual(config.nitro ? ['/'] : [])
      expect(secondManifest.timestamp).toBeGreaterThan(firstManifest.timestamp)
      expect(await filesContaining(outputDir, firstManifest.id)).toStrictEqual([])
      expect(await filesContaining(second.nuxt.options.buildDir, firstManifest.id)).toStrictEqual([])
      expect(await clientCode(outputDir)).toContain(buildId)
      if (!config.nitro) {
        expect(JSON.parse((await fetchFromBuild(outputDir, `/_nuxt/builds/meta/${buildId}.json`)).text)).toMatchObject(secondManifest)
      }
      const html = config.nitro ? await readFile(join(outputDir, 'public/index.html'), 'utf-8') : await renderIndex(outputDir)
      expect(html).toContain(`data-paths-id="${buildId}" data-config-id="${buildId}"`)

      for (let i = 0; i < 2; i++) {
        await rm(outputDir, { recursive: true, force: true })
        const warm = await buildWith(change, 2, withOutput(outputDir))
        expect(warm.built).not.toContain('client')
        expect(warm.built).not.toContain('ssr')
        expect(warm.nuxt.options.buildId).toBe(buildId)
        expect(await readManifest(outputDir)).toStrictEqual(secondManifest)
      }
    })

    it.each<[string, NuxtConfig, NuxtConfig, string]>([
      ['`buildId`', { buildId: 'pinned' }, { buildId: 'pinned' }, 'pinned'],
      ['a changed `buildId`', { buildId: 'pinned-1' }, { buildId: 'pinned-2' }, 'pinned-2'],
      ['`runtimeConfig.app.buildId`', { runtimeConfig: { app: { buildId: 'pinned-1' } } }, { runtimeConfig: { app: { buildId: 'pinned-2' } } }, 'pinned-2'],
    ])('should publish the configured id with %s', async (_, before, after, expected) => {
      for (const change of [changeTemplate, changeClientConfig]) {
        await clearCaches()
        await buildWith(change, 1, before)
        const { timestamp } = await readManifest()

        const { built, nuxt } = await buildWith(change, 2, after)
        expect(built).toContain('client')
        expect(nuxt.options.runtimeConfig.app.buildId).toBe(expected)
        const manifest = await readManifest()
        expect(manifest.id).toBe(expected)
        expect(manifest.timestamp).toBeGreaterThan(timestamp)
        expect(await renderIndex(outputDir)).toContain(`data-paths-id="${expected}" data-config-id="${expected}"`)

        expect((await buildWith(change, 2, after)).built).not.toContain('client')
        expect(await readManifest()).toStrictEqual(manifest)
      }
    })

    it('should publish the timestamp that `SOURCE_DATE_EPOCH` sets', async () => {
      vi.stubEnv('SOURCE_DATE_EPOCH', '1700000000')
      try {
        for (const change of [changeTemplate, changeClientConfig]) {
          await clearCaches()
          for (const value of [1, 2]) {
            expect((await buildWith(change, value)).built).toContain('client')
            expect((await readManifest()).timestamp).toBe(1700000000000)
          }
        }
      } finally {
        vi.unstubAllEnvs()
      }
    })

    it.each<[string, LateChange]>([
      ['the options', (_value, nuxt) => { nuxt.options.vite.define = { ...nuxt.options.vite.define, __MODULE_ID__: JSON.stringify(nuxt.options.buildId) } }],
      ['a template', (_value, nuxt) => {
        const id = nuxt.options.buildId
        addTemplate({ filename: 'module-id.mjs', getContents: () => `export default ${JSON.stringify(id)}` })
      }],
      ['the client config', (_value, nuxt) => {
        const id = nuxt.options.buildId
        extendViteConfig((config) => { config.define!.__MODULE_ID__ = JSON.stringify(id) })
      }],
    ])('should use the cache again after a module copied the restored id to %s', async (_, copyId) => {
      const change: LateChange = (value, nuxt) => {
        changeTemplate(value, nuxt)
        copyId(value, nuxt)
      }
      await buildWith(change, 1)
      expect((await buildWith(change, 1)).built).toStrictEqual([])
      expect((await buildWith(change, 2)).built).toContain('client')
      expect((await buildWith(change, 2)).built).toContain('client')
      expect((await buildWith(change, 2)).built).toStrictEqual([])
    })

    it.each<[string, LateChange]>([
      ['a template', changeTemplate],
      ['the client config', changeClientConfig],
    ])('should fail when a template cannot be compiled with the new id after %s changes', async (_, changeEntry) => {
      const change: LateChange = (value, nuxt) => {
        changeEntry(value, nuxt)
        const { buildId } = nuxt.options
        addTemplate({
          filename: 'id.mjs',
          getContents: ({ nuxt }) => {
            if (nuxt.options.buildId !== buildId) { throw new Error('cannot compile') }
            return `export default ${JSON.stringify(buildId)}`
          },
        })
      }
      await buildWith(change, 1)
      await expect(buildWith(change, 2)).rejects.toThrow('cannot compile')
      expect((await buildWith(change, 2)).built).toContain('client')
    })

    it.each<[string, LateChange]>([
      ['a template', changeTemplate],
      ['the client config', changeClientConfig],
    ])('should not restore an entry again when the build that rejected it fails after %s changes', async (_, changeEntry) => {
      await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ id }}</div></template><script setup>import id from "#build/importer.mjs"</script>')
      const change: LateChange = (value, nuxt) => {
        changeEntry(value, nuxt)
        addTemplate({ filename: `id-${nuxt.options.buildId}.mjs`, getContents: () => 'export default 1' })
        addTemplate({ filename: 'importer.mjs', getContents: ({ nuxt }) => `export { default } from '#build/id-${nuxt.options.buildId}.mjs'` })
      }
      await buildWith(change, 1)
      await expect(buildWith(change, 2)).rejects.toThrow()
      expect((await buildWith(change, 2)).built).toContain('client')
    })

    it.each<[string, LateChange]>([
      ['a template', changeTemplate],
      ['the client config', changeClientConfig],
    ])('should compile templates that derive a value from the id again after %s changes', async (_, changeEntry) => {
      await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ id }}</div></template><script setup>import id from "#build/short-id.mjs"</script>')
      const change: LateChange = (value, nuxt) => {
        changeEntry(value, nuxt)
        addTemplate({ filename: 'short-id.mjs', getContents: ({ nuxt }) => `export default ${JSON.stringify(`short-${nuxt.options.buildId.slice(0, 8)}`)}` })
      }
      await buildWith(change, 1)
      const { built, nuxt } = await buildWith(change, 2)
      expect(built).toContain('client')
      expect(await clientCode()).toContain(`short-${nuxt.options.buildId.slice(0, 8)}`)
      expect((await buildWith(change, 2)).built).toStrictEqual([])
    })

    it('should use the cache again after a module derived a value from the restored id', async () => {
      const change: LateChange = (value, nuxt) => {
        changeTemplate(value, nuxt)
        nuxt.options.vite.define = { ...nuxt.options.vite.define, __SHORT_ID__: JSON.stringify(nuxt.options.buildId.slice(0, 8)) }
      }
      await buildWith(change, 1)
      const builds: boolean[] = []
      for (let i = 0; i < 5; i++) {
        builds.push((await buildWith(change, 2)).built.includes('client'))
      }
      expect(builds).toStrictEqual([true, true, true, false, false])
    })

    it('should keep an entry that another build wrote', async () => {
      const change: LateChange = (value, nuxt) => {
        changeClientConfig(value, nuxt)
        nuxt.options.vite.define = { ...nuxt.options.vite.define, __MODULE_ID__: JSON.stringify(nuxt.options.buildId) }
      }
      await buildWith(change, 1)
      const cacheDir = join(tmpDir, 'node_modules/.cache/nuxt/builds/vue')
      const file = join(cacheDir, (await readdir(cacheDir)).find(name => /^[\w-]+\.json$/.test(name))!)
      const entry = JSON.stringify({ ...JSON.parse(await readFile(file, 'utf-8')), archive: 'other.tar' })

      const { built } = await buildWith((value, nuxt) => {
        change(value, nuxt)
        nuxt.hook('build:before', () => writeFile(file, entry))
      }, 2)
      expect(built).toContain('client')
      expect(await readFile(file, 'utf-8')).toBe(entry)
    })
  })

  it('should keep the generated files of a moved `buildDir` when the client is built again', async () => {
    await rm(join(rootDir, '.nuxt'), { recursive: true })
    const makeOverrides = (flag: string): NuxtConfig => ({
      nitro: { preset: 'node-server' },
      modules: [defineNuxtModule({
        setup (_options, nuxt) {
          addTemplate({ filename: 'build-dir.mjs', write: true, getContents: () => `export default ${JSON.stringify(nuxt.options.buildDir)}` })
          extendViteConfig((config) => { config.define!.__FLAG__ = JSON.stringify(flag) })
        },
      })],
    })
    const cold = await buildOnce(makeOverrides('flag-1'))

    const { built, nuxt } = await buildOnce(makeOverrides('flag-2'))
    expect(nuxt.options.buildDir).not.toBe(cold.nuxt.options.buildDir)
    expect(built).toContain('client')
    expect(await readFile(join(nuxt.options.buildDir, 'build-dir.mjs'), 'utf-8')).toBe(`export default ${JSON.stringify(nuxt.options.buildDir)}`)
  })

  it('should miss the cache when a type outside the project that a component compiles with changes', async () => {
    await mkdir(join(tmpDir, 'external'), { recursive: true })
    await writeFile(join(tmpDir, 'external/types.ts'), 'export interface Props { label: string }')
    await mkdir(join(rootDir, 'components'), { recursive: true })
    await writeFile(join(rootDir, 'components/Badge.vue'), '<script setup lang="ts">\nimport type { Props } from "../../external/types"\ndefineProps<Props>()\n</script>\n<template><span>{{ label }}</span></template>')
    await writeFile(join(rootDir, 'app.vue'), '<template><Badge label="v1" extra="type-marker" /></template>')

    await buildOnce()
    // so that `Badge.vue` comes from the transform cache
    await writeFile(join(rootDir, 'app.vue'), '<template><Badge label="v2" extra="type-marker" /></template>')
    await buildOnce()
    expect(await renderIndex(outputDir)).toContain('extra="type-marker"')

    await writeFile(join(tmpDir, 'external/types.ts'), 'export interface Props { label: string, extra?: string }')
    expect((await buildOnce()).built).toContain('client')
    const html = await renderIndex(outputDir)
    expect(html).toContain('<span>v2</span>')
    expect(html).not.toContain('extra="type-marker"')
  })

  it('should miss the cache when an external file registered via `addWatchFile` changes', async () => {
    const loadInput = join(tmpDir, 'watch-load-marker.txt')
    const bundleInput = join(tmpDir, 'watch-bundle-marker.txt')
    await writeFile(join(rootDir, 'app.vue'), '<script setup>import marker from "virtual:watch-marker"</script><template><div>{{ marker }}</div></template>')
    const watchOverrides: NuxtConfig = {
      vite: {
        plugins: [{
          name: 'test-watch-input',
          resolveId (id) { if (id === 'virtual:watch-marker') { return '\0watch-marker' } },
          async load (id) {
            if (id !== '\0watch-marker') { return }
            this.addWatchFile(loadInput)
            return `export default ${JSON.stringify(await readFile(loadInput, 'utf8'))}`
          },
          async generateBundle () {
            if (this.environment.name !== 'client') { return }
            this.addWatchFile(bundleInput)
            this.emitFile({ type: 'asset', fileName: 'watch-output.txt', source: await readFile(bundleInput, 'utf8') })
          },
        }],
      },
    }

    await writeFile(loadInput, 'watch-marker-1')
    await writeFile(bundleInput, 'bundle-marker-1')
    await buildOnce(watchOverrides)
    expect(await clientCode()).toContain('watch-marker-1')
    expect(await readFile(join(outputDir, 'public/watch-output.txt'), 'utf8')).toBe('bundle-marker-1')

    await writeFile(loadInput, 'watch-marker-2')
    await rm(outputDir, { recursive: true, force: true })
    expect((await buildOnce(watchOverrides)).built).toContain('client')
    expect(await clientCode()).toContain('watch-marker-2')

    await writeFile(bundleInput, 'bundle-marker-2')
    await rm(outputDir, { recursive: true, force: true })
    expect((await buildOnce(watchOverrides)).built).toContain('client')
    expect(await readFile(join(outputDir, 'public/watch-output.txt'), 'utf8')).toBe('bundle-marker-2')
  })

  it('should retain external inputs discovered during an SSR-only rebuild', async () => {
    const external = join(tmpDir, 'external-ssr-refresh.ts')
    await writeFile(join(rootDir, 'renderer.ts'), 'import marker from "#refresh-marker"\nexport default ({ hooks }) => { hooks.hook("render:html", html => { html.head.push(`<meta name="refresh" content="${marker}">`) }) }')
    await writeFile(external, 'export default "external-refresh-before"')
    const refreshModule = defineNuxtModule({
      setup () {
        addServerTemplate({
          filename: '#refresh-marker',
          getContents: () => process.env.BUILD_CACHE_SSR_REFRESH === 'external'
            ? `export { default } from ${JSON.stringify(external)}`
            : 'export default "initial-refresh-marker"',
        })
        addRendererPlugin(join(rootDir, 'renderer.ts'))
      },
    })
    const serverCode = async () => {
      const files = await readdir(join(outputDir, 'server'), { recursive: true })
      return (await Promise.all(files.filter(f => f.endsWith('.mjs')).map(f => readFile(join(outputDir, 'server', f), 'utf8')))).join('\n')
    }
    const overrides: NuxtConfig = { nitro: { preset: 'node-server' }, modules: [refreshModule] }

    vi.stubEnv('BUILD_CACHE_SSR_REFRESH', 'initial')
    try {
      await buildOnce(overrides)
      expect(await serverCode()).toContain('initial-refresh-marker')

      vi.stubEnv('BUILD_CACHE_SSR_REFRESH', 'external')
      await rm(outputDir, { recursive: true, force: true })
      await buildOnce(overrides)
      expect(await serverCode()).toContain('external-refresh-before')

      await writeFile(external, 'export default "external-refresh-after"')
      await rm(outputDir, { recursive: true, force: true })
      await buildOnce(overrides)
      expect(await serverCode()).toContain('external-refresh-after')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('should restore the client chunks of components that islands render when the ssr build runs again', async () => {
    await mkdir(join(rootDir, 'components'), { recursive: true })
    await writeFile(join(rootDir, 'components/SelectiveCounter.vue'), '<template><button>count</button></template>')
    await writeFile(join(rootDir, 'components/Island.server.vue'), '<template><div><SelectiveCounter nuxt-client /></div></template>')
    await writeFile(join(rootDir, 'app.vue'), '<template><Island /></template>')
    const islands = (preset: string): NuxtConfig => ({ experimental: { componentIslands: { version: 'v1', selectiveClient: true } }, nitro: { preset } })
    const serverCode = async (buildDir: string) => {
      const dir = join(buildDir, 'vite/services/ssr')
      const files = await readdir(dir, { recursive: true })
      return (await Promise.all(files.filter(f => /\.m?js$/.test(f)).map(f => readFile(join(dir, f), 'utf-8')))).join('\n')
    }

    const cold = await buildOnce(islands('node-server'))
    expect(await serverCode(cold.nuxt.options.buildDir)).toMatch(/SelectiveCounter:\s*"\/_nuxt\//)
    // the preset changes the ssr build, but not the client build
    const { built, nuxt } = await buildOnce(islands('cloudflare-module'))
    expect(built).toContain('ssr')
    expect(built).not.toContain('client')
    expect(await serverCode(nuxt.options.buildDir)).toMatch(/SelectiveCounter:\s*"\/_nuxt\//)
  })

  it('should restore the client chunk paths of islands v2 targets when the ssr build runs again', async () => {
    await mkdir(join(rootDir, 'components'), { recursive: true })
    await writeFile(join(rootDir, 'components/SelectiveCounter.vue'), '<template><button>count</button></template>')
    await writeFile(join(rootDir, 'components/Island.server.vue'), '<template><div><SelectiveCounter v-load-client /></div></template>')
    await writeFile(join(rootDir, 'app.vue'), '<template><Island /></template>')
    const islands = (preset: string): NuxtConfig => ({ experimental: { componentIslands: { remoteIsland: true } }, nitro: { preset } })
    const chunkPaths = async (buildDir: string) => {
      const dir = join(buildDir, 'vite/services/ssr')
      const files = await readdir(dir, { recursive: true })
      const code = (await Promise.all(files.filter(f => /\.m?js$/.test(f)).map(f => readFile(join(dir, f), 'utf-8')))).join('\n')
      return code.match(/chunkPaths = (\{[^}]*\})/)?.[1]
    }

    const cold = await buildOnce(islands('node-server'))
    const coldPaths = await chunkPaths(cold.nuxt.options.buildDir)
    expect(coldPaths).toMatch(/"\/_nuxt\//)
    const { built, nuxt } = await buildOnce(islands('cloudflare-module'))
    expect(built).toContain('ssr')
    expect(built).not.toContain('client')
    expect(await chunkPaths(nuxt.options.buildDir)).toBe(coldPaths)
  })

  it('should miss the cache when the workspace lockfile changes', async () => {
    await writeFile(join(tmpDir, 'pnpm-lock.yaml'), 'lockfileVersion: 1')
    await buildOnce()
    expect((await buildOnce()).built).not.toContain('client')

    await writeFile(join(tmpDir, 'pnpm-lock.yaml'), 'lockfileVersion: 2')
    expect((await buildOnce()).built).toContain('client')
  })

  it('should not use the cache when analyzing the build', async () => {
    await buildOnce()
    const overrides: NuxtConfig = { build: { analyze: { enabled: true } } }
    expect((await buildOnce(overrides)).built).toContain('client')
    await rm(outputDir, { recursive: true, force: true })
    expect((await buildOnce(overrides)).built).toContain('client')
  })

  it('should overwrite a newer same-size artifact whose contents differ from the cache', async () => {
    const cold = await buildOnce()
    const file = join(cold.nuxt.options.buildDir, 'build-outputs.json')
    const original = await readFile(file, 'utf-8')
    expect(original).toContain('export')
    const changed = original.replace('export', 'xxxxxx')
    expect(Buffer.byteLength(changed)).toBe(Buffer.byteLength(original))
    await writeFile(file, changed)
    const future = new Date(Date.now() + 60_000)
    await utimes(file, future, future)
    await rm(outputDir, { recursive: true, force: true })

    const warm = await buildOnce()
    expect(warm.built).not.toContain('client')
    expect(await readFile(join(warm.nuxt.options.buildDir, 'build-outputs.json'), 'utf-8')).toBe(original)
    expect(await renderIndex(outputDir)).toContain('hello')
  })

  it('should build when a cached archive is corrupt', async () => {
    await buildOnce()
    const cacheDir = join(tmpDir, 'node_modules/.cache/nuxt/builds/vue')
    for (const file of await readdir(cacheDir)) {
      if (file.endsWith('.tar')) {
        await writeFile(join(cacheDir, file), 'not a tar archive')
      }
    }
    await rm(outputDir, { recursive: true, force: true })

    expect((await buildOnce()).built).toContain('client')
    expect(await renderIndex(outputDir)).toContain('hello')
  })

  it('should rebuild the server when restoring a server archive entry fails', async () => {
    const overrides: NuxtConfig = { nitro: { preset: 'node-server' } }
    await buildOnce(overrides)

    const serverCacheDir = join(tmpDir, 'node_modules/.cache/nuxt/builds/server')
    for (const file of await readdir(serverCacheDir)) {
      if (file.endsWith('.tar')) {
        await writeFile(join(serverCacheDir, file), await packTar([{ header: { name: '../escape.mjs', size: 1 }, body: new Uint8Array([0]) }]))
      }
    }
    await rm(outputDir, { recursive: true, force: true })

    const built = await withDiagnosticsAsync(async () => (await buildOnce(overrides)).built, 'NUXT_B1012')
    expect(built).toStrictEqual(['nitro'])
    expect(await renderIndex(outputDir)).toContain('hello')
  })

  it('should build when the cache cannot be written', async () => {
    await mkdir(join(tmpDir, 'node_modules/.cache/nuxt'), { recursive: true })
    // a file where the cache directory belongs
    await writeFile(join(tmpDir, 'node_modules/.cache/nuxt/builds'), '')

    await buildOnce()
    expect(await renderIndex(outputDir)).toContain('hello')
  })

  it('should miss the cache when a public file referenced by CSS is added', async () => {
    await writeFile(join(rootDir, 'app.vue'), '<template><div class="a">hello</div></template><style scoped>.a { background: url("/pic.svg") }</style>')
    const overrides: NuxtConfig = {
      app: { cdnURL: 'https://cdn.example.com' },
      nitro: { preset: 'node-server' },
    }
    const readCss = async () => {
      const files = await readdir(join(outputDir, 'public/_nuxt'))
      return (await Promise.all(files.filter(f => f.endsWith('.css')).map(f => readFile(join(outputDir, 'public/_nuxt', f), 'utf-8')))).join('\n')
    }

    expect((await buildOnce(overrides)).built).toContain('client')
    expect((await buildOnce(overrides)).built).toStrictEqual([])
    expect(await readCss()).toContain('url(/pic.svg)')
    expect(await renderIndex(outputDir)).toContain('url(/pic.svg)')

    await mkdir(join(rootDir, 'public'), { recursive: true })
    await writeFile(join(rootDir, 'public/pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg">v1</svg>')
    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await readCss()).toContain('url(../pic.svg)')
    expect(await renderIndex(outputDir)).toContain('url(https://cdn.example.com/pic.svg)')

    await writeFile(join(rootDir, 'public/pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg">v2-updated</svg>')
    expect((await buildOnce(overrides)).built).toStrictEqual(['nitro'])
    expect((await fetchFromBuild(outputDir, '/pic.svg')).text).toBe('<svg xmlns="http://www.w3.org/2000/svg">v2-updated</svg>')
  })

  it('should miss the cache when a public file referenced by CSS is removed', async () => {
    await writeFile(join(rootDir, 'app.vue'), '<template><div class="a">hello</div></template><style scoped>.a { background: url("/pic.svg") }</style>')
    await mkdir(join(rootDir, 'public'), { recursive: true })
    await writeFile(join(rootDir, 'public/pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg">v1</svg>')
    const overrides: NuxtConfig = {
      app: { cdnURL: 'https://cdn.example.com' },
      nitro: { preset: 'node-server' },
    }
    const readCss = async () => {
      const files = await readdir(join(outputDir, 'public/_nuxt'))
      return (await Promise.all(files.filter(f => f.endsWith('.css')).map(f => readFile(join(outputDir, 'public/_nuxt', f), 'utf-8')))).join('\n')
    }

    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await readCss()).toContain('url(../pic.svg)')
    expect(await renderIndex(outputDir)).toContain('url(https://cdn.example.com/pic.svg)')

    await rm(join(rootDir, 'public/pic.svg'))
    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await readCss()).toContain('url(/pic.svg)')
    expect(await renderIndex(outputDir)).toContain('url(/pic.svg)')
  })

  it('should miss the cache with webpack when a public file referenced by CSS is added or removed', async () => {
    await writeFile(join(rootDir, 'app.vue'), '<template><div class="a">hello</div></template><style scoped>.a { background: url("/pic.svg") }</style>')
    const runWebpackBuild = async () => {
      let compiled = false
      const nuxt = await loadNuxt({
        cwd: rootDir,
        overrides: {
          builder: 'webpack',
          app: { cdnURL: 'https://cdn.example.com' },
          experimental: { buildCache: true },
          dev: false,
          workspaceDir: tmpDir,
          nitro: { preset: 'node-server' },
          hooks: { 'webpack:compiled': () => { compiled = true } },
        },
      })
      await build(nuxt)
      return { compiled, html: await renderIndex(outputDir) }
    }

    const initial = await runWebpackBuild()
    expect(initial.compiled).toBe(true)
    expect(initial.html).toContain('url(/pic.svg)')

    await mkdir(join(rootDir, 'public'), { recursive: true })
    await writeFile(join(rootDir, 'public/pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg">v1</svg>')
    const afterAdd = await runWebpackBuild()
    expect(afterAdd.compiled).toBe(true)
    expect(afterAdd.html).toContain('url(https://cdn.example.com/pic.svg)')

    await writeFile(join(rootDir, 'public/pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg">v2</svg>')
    const afterEdit = await runWebpackBuild()
    expect(afterEdit.compiled).toBe(false)
    expect((await fetchFromBuild(outputDir, '/pic.svg')).text).toBe('<svg xmlns="http://www.w3.org/2000/svg">v2</svg>')

    await rm(join(rootDir, 'public/pic.svg'))
    const afterRemove = await runWebpackBuild()
    expect(afterRemove.html).toContain('url(/pic.svg)')

    await rm(join(tmpDir, 'node_modules/.cache/nuxt/builds'), { recursive: true, force: true })
    await writeFile(join(rootDir, 'public/pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg">v3</svg>')
    const withFile = await runWebpackBuild()
    expect(withFile.compiled).toBe(true)
    expect(withFile.html).toContain('url(https://cdn.example.com/pic.svg)')

    await rm(join(rootDir, 'public/pic.svg'))
    const afterColdRemove = await runWebpackBuild()
    expect(afterColdRemove.compiled).toBe(true)
    expect(afterColdRemove.html).toContain('url(/pic.svg)')
  })

  it('should miss the cache when a file in a layer `public/` directory is added', async () => {
    const layerDir = join(rootDir, 'layers/theme')
    await mkdir(layerDir, { recursive: true })
    await writeFile(join(layerDir, 'nuxt.config.ts'), 'export default {}')
    await writeFile(join(rootDir, 'nuxt.config.ts'), 'export default {}')
    await rm(join(rootDir, 'app.vue'))
    await mkdir(join(rootDir, 'app'), { recursive: true })
    await writeFile(join(rootDir, 'app/app.vue'), '<template><div class="a">hello</div></template><style scoped>.a { background: url("/layer-pic.svg") }</style>')
    const overrides: NuxtConfig = { nitro: { preset: 'node-server' } }
    const readCss = async () => {
      const files = await readdir(join(outputDir, 'public/_nuxt'))
      return (await Promise.all(files.filter(f => f.endsWith('.css')).map(f => readFile(join(outputDir, 'public/_nuxt', f), 'utf-8')))).join('\n')
    }

    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await readCss()).toContain('url(/layer-pic.svg)')

    await mkdir(join(layerDir, 'public'), { recursive: true })
    await writeFile(join(layerDir, 'public/layer-pic.svg'), '<svg>v1</svg>')
    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await readCss()).toContain('url(../layer-pic.svg)')

    await writeFile(join(layerDir, 'public/layer-pic.svg'), '<svg>v2</svg>')
    expect((await buildOnce(overrides)).built).toStrictEqual(['nitro'])
    expect((await fetchFromBuild(outputDir, '/layer-pic.svg')).text).toBe('<svg>v2</svg>')
  })

  it('should hit the cache when a module populates a `nitro.publicAssets` directory outside `buildDir` during build', async () => {
    const generatedDir = join(tmpDir, 'node_modules/.cache/nuxt/generated-fonts')
    const fontModule = defineNuxtModule({
      setup (_options, nuxt) {
        nuxt.hook('nitro:config', (config) => {
          config.publicAssets ||= []
          config.publicAssets.push({ dir: generatedDir, baseURL: '/_fonts' })
        })
      },
    })
    const makeOverrides = (): NuxtConfig => ({
      nitro: { preset: 'node-server' },
      modules: [fontModule],
      vite: {
        plugins: [{
          name: 'generate-font-asset',
          async buildStart () {
            if (this.environment.name !== 'client') { return }
            await mkdir(generatedDir, { recursive: true })
            await writeFile(join(generatedDir, 'font.woff2'), 'font-bytes')
          },
        }],
      },
    })

    expect((await buildOnce(makeOverrides())).built).toContain('client')
    expect((await fetchFromBuild(outputDir, '/_fonts/font.woff2')).text).toBe('font-bytes')

    expect((await buildOnce(makeOverrides())).built).toStrictEqual([])
    expect((await fetchFromBuild(outputDir, '/_fonts/font.woff2')).text).toBe('font-bytes')

    await rm(generatedDir, { recursive: true, force: true })
    expect((await buildOnce(makeOverrides())).built).toContain('client')
    expect((await fetchFromBuild(outputDir, '/_fonts/font.woff2')).text).toBe('font-bytes')
  })

  it('should miss the cache when a file in a configured `nitro.publicAssets` directory is added or removed', async () => {
    const extraPublicDir = join(tmpDir, 'extra-public')
    await writeFile(join(rootDir, 'app.vue'), '<template><div class="a">hello</div></template><style scoped>.a { background: url("/assets/pic.svg") }</style>')
    const overrides: NuxtConfig = {
      nitro: { preset: 'node-server', publicAssets: [{ dir: extraPublicDir, baseURL: '/assets' }] },
    }
    const readCss = async () => {
      const files = await readdir(join(outputDir, 'public/_nuxt'))
      return (await Promise.all(files.filter(f => f.endsWith('.css')).map(f => readFile(join(outputDir, 'public/_nuxt', f), 'utf-8')))).join('\n')
    }

    await mkdir(extraPublicDir, { recursive: true })
    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await readCss()).toContain('url(/assets/pic.svg)')

    await writeFile(join(extraPublicDir, 'pic.svg'), '<svg>v1</svg>')
    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await readCss()).toContain('url(../assets/pic.svg)')

    await writeFile(join(extraPublicDir, 'pic.svg'), '<svg>v2</svg>')
    expect((await buildOnce(overrides)).built).toStrictEqual(['nitro'])
    expect((await fetchFromBuild(outputDir, '/assets/pic.svg')).text).toBe('<svg>v2</svg>')

    await rm(join(extraPublicDir, 'pic.svg'))
    expect((await buildOnce(overrides)).built).toContain('client')
    expect(await readCss()).toContain('url(/assets/pic.svg)')
  })

  it('should restore the server build until a public asset changes', async () => {
    await mkdir(join(rootDir, 'public'), { recursive: true })
    await writeFile(join(rootDir, 'public/asset.txt'), 'asset-1')
    const overrides: NuxtConfig = { nitro: { preset: 'node-server' } }

    expect((await buildOnce(overrides)).built).toContain('nitro')
    expect((await buildOnce(overrides)).built).toStrictEqual([])

    await writeFile(join(rootDir, 'public/asset.txt'), 'asset-two')
    expect((await buildOnce(overrides)).built).toStrictEqual(['nitro'])
    const asset = await fetchFromBuild(outputDir, '/asset.txt')
    expect(asset.headers.get('content-length')).toBe('9')
    expect(asset.text).toBe('asset-two')
  })

  it('should rebuild the server when a file outside the project that it imports changes', async () => {
    await mkdir(join(rootDir, 'server/api'), { recursive: true })
    await mkdir(join(tmpDir, 'external'), { recursive: true })
    await writeFile(join(tmpDir, 'external/server-marker.ts'), 'export const marker = "server-marker-1"')
    await writeFile(join(rootDir, 'server/api/marker.ts'), 'import { marker } from "../../../external/server-marker"\nexport default () => marker')
    const overrides: NuxtConfig = { nitro: { preset: 'node-server' } }

    await buildOnce(overrides)
    expect((await buildOnce(overrides)).built).toStrictEqual([])

    await writeFile(join(tmpDir, 'external/server-marker.ts'), 'export const marker = "server-marker-2"')
    expect((await buildOnce(overrides)).built).toStrictEqual(['nitro'])
    const server = await readdir(join(outputDir, 'server'), { recursive: true })
    const code = await Promise.all(server.filter(f => f.endsWith('.mjs')).map(f => readFile(join(outputDir, 'server', f), 'utf-8')))
    expect(code.join('\n')).toContain('server-marker-2')
  })
})

describe('buildCache with `@nuxt/vite-server`', { concurrent: false, timeout: 120_000 }, async () => {
  const workspaceDir = await findWorkspaceDir()
  const tmpDir = join(workspaceDir, '.test/build-cache-vite-server')
  const rootDir = join(tmpDir, 'project')
  const outputDir = join(rootDir, '.output')

  beforeEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
    await mkdir(join(tmpDir, 'node_modules'), { recursive: true })
    await mkdir(join(rootDir, 'node_modules'), { recursive: true })
    await writeFile(join(rootDir, 'app.vue'), '<template><div>{{ useRuntimeConfig().public.greeting }}</div></template>')
    await writeFile(join(rootDir, 'renderer.ts'), 'import { marker } from "#build-cache-marker"\nexport default ({ hooks }) => { hooks.hook("render:html", html => { html.head.push(`<meta name="marker" content="${marker}">`) }) }')
    await mkdir(join(rootDir, '.nuxt'))
  })

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  async function buildOnce ({ greeting = 'hello', marker = 'marker-1', ssr = true, csp = false, cspSource = '' } = {}) {
    const built: string[] = []
    const nuxt = await loadNuxt({
      cwd: rootDir,
      overrides: {
        experimental: { buildCache: true },
        dev: false,
        ssr,
        csp,
        workspaceDir: tmpDir,
        server: { builder: 'vite' },
        runtimeConfig: { public: { greeting } },
        modules: [defineNuxtModule({
          setup () {
            addServerTemplate({ filename: '#build-cache-marker', getContents: () => `export const marker = ${JSON.stringify(marker)}` })
            addRendererPlugin(join(rootDir, 'renderer.ts'))
            if (cspSource) { addCspSources({ 'img-src': cspSource as CSPKeyword }) }
          },
        })],
        vite: { plugins: [{ name: 'record-builds', buildStart () { built.push(this.environment.name) } }] },
      },
    })
    await build(nuxt)
    return { built, nuxt }
  }

  it('should restore the client and server builds', async () => {
    const cold = await buildOnce()
    expect(cold.built).toStrictEqual(expect.arrayContaining(['client', 'ssr']))
    await rm(outputDir, { recursive: true, force: true })

    const warm = await buildOnce()
    expect(warm.built).toStrictEqual([])
    expect(await resolveBuildOutputs(warm.nuxt)).toStrictEqual(await resolveBuildOutputs(cold.nuxt))
    expect(await readdir(join(outputDir, 'public/_nuxt'))).not.toHaveLength(0)
    expect(await renderIndex(outputDir)).toContain('<div>hello</div>')
  })

  it('should rebuild the server when a server template changes', async () => {
    await buildOnce()
    expect((await buildOnce({ marker: 'marker-2' })).built).toStrictEqual(['ssr'])
    expect(await renderIndex(outputDir)).toContain('<meta name="marker" content="marker-2">')
  })

  it('should rebuild the client when the public runtime config changes', async () => {
    await buildOnce({ ssr: false })
    expect((await buildOnce({ ssr: false, greeting: 'changed' })).built).toContain('client')
    expect(await readFile(join(outputDir, 'public/index.html'), 'utf-8')).toContain('changed')
  })

  it.each([{ ssr: true }, { ssr: false }])('should update the policy when a module changes its CSP sources (ssr: $ssr)', async ({ ssr }) => {
    const policySources = async () => {
      const dir = join(outputDir, ssr ? 'server' : 'public')
      const files = (await readdir(dir, { recursive: true })).filter(file => /\.(?:mjs|html)$/.test(file))
      const code = (await Promise.all(files.map(file => readFile(join(dir, file), 'utf-8')))).join('\n')
      return [...new Set(code.match(/https:\/\/\w+\.module\.test/g))]
    }
    await buildOnce({ ssr, csp: true, cspSource: 'https://one.module.test' })
    expect(await policySources()).toStrictEqual(['https://one.module.test'])
    expect((await buildOnce({ ssr, csp: true, cspSource: 'https://one.module.test' })).built).not.toContain('client')

    await buildOnce({ ssr, csp: true, cspSource: 'https://two.module.test' })
    expect(await policySources()).toStrictEqual(['https://two.module.test'])
  })

  it('should rebuild the client when a public script that may have an SRI digest changes', async () => {
    await mkdir(join(rootDir, 'public'))
    await writeFile(join(rootDir, 'public/vendor.js'), 'window.vendor = 1')
    await writeFile(join(rootDir, 'public/robots.txt'), '')
    await buildOnce({ ssr: false, csp: true })

    await writeFile(join(rootDir, 'public/robots.txt'), 'User-agent: *')
    expect((await buildOnce({ ssr: false, csp: true })).built).not.toContain('client')

    await writeFile(join(rootDir, 'public/vendor.js'), 'window.vendor = 2')
    expect((await buildOnce({ ssr: false, csp: true })).built).toContain('client')
  })
})

describe('buildCache with a separate server build', { concurrent: false, timeout: 120_000 }, async () => {
  const workspaceDir = await findWorkspaceDir()
  const tmpDir = join(workspaceDir, '.test/build-cache-separate-server')
  const rootDir = join(tmpDir, 'my $& prøject')
  const outputDir = join(rootDir, '.output')

  beforeEach(async () => {
    await rm(tmpDir, { recursive: true, force: true })
    await mkdir(join(tmpDir, 'node_modules'), { recursive: true })
    await mkdir(join(rootDir, 'node_modules'), { recursive: true })
    await writePage('page-one')
  })

  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  function writePage (content: string) {
    return writeFile(join(rootDir, 'app.vue'), `<template><div class="box">${content}</div></template><style scoped>.box { color: red }</style>`)
  }

  async function buildOnce (config: NuxtConfig) {
    const nuxt = await loadNuxt({
      cwd: rootDir,
      overrides: defu(config, {
        experimental: { buildCache: true },
        dev: false,
        workspaceDir: tmpDir,
      } satisfies NuxtConfig),
    })
    let hit = true
    nuxt.hook('build:before', () => { hit = false })
    await build(nuxt)
    return { hit, buildDir: nuxt.options.buildDir }
  }

  it.each<[string, NuxtConfig]>([
    ['webpack', { builder: 'webpack' }],
    ['rsbuild', { builder: 'rsbuild' }],
    ['vite and nitropack', { builder: 'vite', server: { builder: '@nuxt/nitropack-server' } }],
  ])('should render the restored build after `buildDir` moves with %s', async (_, config) => {
    const cold = await buildOnce(config)
    expect(cold.hit).toBe(false)
    await rm(join(cold.buildDir, 'dist'), { recursive: true, force: true })
    await rm(outputDir, { recursive: true, force: true })

    const warm = await buildOnce(config)
    expect(warm.hit).toBe(true)
    expect(warm.buildDir).not.toBe(cold.buildDir)
    const html = await renderIndex(outputDir)
    expect(html).toContain('page-one')
    expect(html).toMatch(INLINE_STYLE_RE)
  })

  it('should not render a later build left in the previous `buildDir`', async () => {
    const config: NuxtConfig = { builder: 'webpack' }
    await mkdir(join(rootDir, '.nuxt'))
    const first = await buildOnce(config)
    await writePage('page-two')
    expect((await buildOnce(config)).hit).toBe(false)

    await writePage('page-one')
    await rm(join(rootDir, '.nuxt'), { recursive: true, force: true })
    await rm(outputDir, { recursive: true, force: true })
    const restored = await buildOnce(config)
    expect(restored.hit).toBe(true)
    expect(restored.buildDir).not.toBe(first.buildDir)
    expect(await renderIndex(outputDir)).toContain('page-one')
  })
})

describe('cleanupCaches', () => {
  it('should keep every file of the ten most recent cache entries', async () => {
    const workspaceDir = join(await findWorkspaceDir(), '.test/build-cache-cleanup')
    const cacheDir = join(workspaceDir, 'node_modules/.cache/nuxt/builds/vue')
    await rm(workspaceDir, { recursive: true, force: true })
    await mkdir(cacheDir, { recursive: true })

    const entryFiles = (i: number) => [`entry${i}.json`, `entry${i}.a.tar`, `entry${i}.a.client.tar`, `entry${i}.a.client.json`]
    for (let i = 0; i < 12; i++) {
      const time = new Date(Date.UTC(2024, 0, i + 1))
      const [manifest, archive, clientArchive, clientState] = entryFiles(i)
      await writeFile(join(cacheDir, manifest!), JSON.stringify({ archive, client: { archive: clientArchive, state: clientState } }))
      for (const file of [...entryFiles(i), `entry${i}.stale.tar`]) {
        if (file !== manifest) {
          await writeFile(join(cacheDir, file), '')
        }
        await utimes(join(cacheDir, file), time, time)
      }
    }
    // written by a build that has yet to write its manifest
    await writeFile(join(cacheDir, 'entry11.pending.tar'), '')

    try {
      await cleanupCaches({ options: { workspaceDir, modulesDir: [] } } as unknown as Nuxt)
      const remaining = (await readdir(cacheDir)).sort()
      const expected = [...Array.from({ length: 10 }, (_, i) => entryFiles(i + 2)).flat(), 'entry11.pending.tar'].sort()
      expect(remaining).toStrictEqual(expected)
    } finally {
      await rm(workspaceDir, { recursive: true, force: true })
    }
  })
})
