import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { hash } from 'ohash'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Nitro } from 'nitro/types'
import type { BuildEnvironment, ResolvedConfig } from 'vite'
import { canReuseSsrBuild, getNitroBuildCacheKey, hashEnvironmentConfig } from '../src/vite.ts'
import type { Nuxt } from '@nuxt/schema'

describe('canReuseSsrBuild', () => {
  let buildDir: string
  let outDir: string
  const config = { root: '/', define: {}, resolve: {}, build: {} as { outDir: string } }
  const nitro = { options: { virtual: {} } } as unknown as Nitro

  beforeEach(async () => {
    buildDir = await mkdtemp(join(tmpdir(), 'nitro-ssr-reuse-'))
    outDir = join(buildDir, 'vite/services/ssr')
    await mkdir(outDir, { recursive: true })
    config.build = { outDir }
    nitro.options.buildDir = buildDir
  })

  afterEach(async () => {
    await rm(buildDir, { recursive: true, force: true })
  })

  async function writeSsrOutput (entry: string) {
    const content = 'export default {}'
    await writeFile(join(outDir, entry), content)
    await writeFile(join(outDir, 'nuxt-ssr-inputs.json'), JSON.stringify({
      files: { [entry]: createHash('sha256').update(content).digest('base64url') },
      config: hashEnvironmentConfig(config as unknown as ResolvedConfig, buildDir),
      virtuals: {},
    }))
  }

  it('should reuse an unchanged ssr build', async () => {
    await writeSsrOutput('index.mjs')
    expect(await canReuseSsrBuild(nitro, { config } as unknown as BuildEnvironment)).toBe(true)
  })

  it('should reuse an unchanged ssr build when buildDir moves', async () => {
    await writeSsrOutput('index.mjs')
    const movedBuildDir = await mkdtemp(join(tmpdir(), 'nitro-ssr-reuse-moved-'))
    try {
      const movedOutDir = join(movedBuildDir, 'vite/services/ssr')
      await mkdir(movedOutDir, { recursive: true })
      const content = 'export default {}'
      await writeFile(join(movedOutDir, 'index.mjs'), content)
      const originalConfig = {
        root: '/app',
        define: {},
        resolve: {
          alias: [
            { find: '#build', replacement: buildDir },
            { find: '#imports/server', replacement: `${buildDir}/types/server-imports` },
          ],
        },
        build: { outDir },
      }
      await writeFile(join(movedOutDir, 'nuxt-ssr-inputs.json'), JSON.stringify({
        files: { 'index.mjs': createHash('sha256').update(content).digest('base64url') },
        config: hashEnvironmentConfig(originalConfig as unknown as ResolvedConfig, buildDir),
        virtuals: {},
      }))
      const movedConfig = {
        root: '/app',
        define: {},
        resolve: {
          alias: [
            { find: '#build', replacement: movedBuildDir },
            { find: '#imports/server', replacement: `${buildDir}/types/server-imports` },
          ],
        },
        build: { outDir: movedOutDir },
      }
      const movedNitro = { options: { buildDir: movedBuildDir, virtual: {} } } as unknown as Nitro
      expect(await canReuseSsrBuild(movedNitro, { config: movedConfig } as unknown as BuildEnvironment, buildDir)).toBe(true)
    } finally {
      await rm(movedBuildDir, { recursive: true, force: true })
    }
  })

  it('should reuse an unchanged ssr build when buildDir and typesDir move together', async () => {
    await writeSsrOutput('index.mjs')
    const movedBuildDir = await mkdtemp(join(tmpdir(), 'nitro-ssr-reuse-moved-'))
    try {
      const movedOutDir = join(movedBuildDir, 'vite/services/ssr')
      await mkdir(movedOutDir, { recursive: true })
      const content = 'export default {}'
      await writeFile(join(movedOutDir, 'index.mjs'), content)
      const config = (dir: string, outDir: string) => ({
        root: '/app',
        define: {},
        resolve: { alias: [{ find: '#imports/server', replacement: `${dir}/types/server-imports` }] },
        build: { outDir },
      }) as unknown as ResolvedConfig
      await writeFile(join(movedOutDir, 'nuxt-ssr-inputs.json'), JSON.stringify({
        files: { 'index.mjs': createHash('sha256').update(content).digest('base64url') },
        config: hashEnvironmentConfig(config(buildDir, outDir), buildDir, buildDir),
        virtuals: {},
      }))
      const movedNitro = { options: { buildDir: movedBuildDir, virtual: {} } } as unknown as Nitro
      expect(await canReuseSsrBuild(movedNitro, { config: config(movedBuildDir, movedOutDir) } as unknown as BuildEnvironment, movedBuildDir)).toBe(true)
    } finally {
      await rm(movedBuildDir, { recursive: true, force: true })
    }
  })

  it('should not reuse an ssr build without an `index.mjs` entry', async () => {
    await writeSsrOutput('entry.mjs')
    expect(await canReuseSsrBuild(nitro, { config } as unknown as BuildEnvironment)).toBe(false)
  })

  it('should not reuse an ssr build with unreadable inputs', async () => {
    await writeSsrOutput('index.mjs')
    await writeFile(join(outDir, 'nuxt-ssr-inputs.json'), '{')
    expect(await canReuseSsrBuild(nitro, { config } as unknown as BuildEnvironment)).toBe(false)
  })

  it('should not reuse an ssr build with incomplete inputs', async () => {
    await writeSsrOutput('index.mjs')
    await writeFile(join(outDir, 'nuxt-ssr-inputs.json'), JSON.stringify({
      config: hash({ define: config.define, resolve: config.resolve, build: config.build }),
    }))
    expect(await canReuseSsrBuild(nitro, { config } as unknown as BuildEnvironment)).toBe(false)
  })

  it('should change the Nitro build cache key when bundler output options change', async () => {
    await writeSsrOutput('index.mjs')
    const nuxt = {
      _version: 'test',
      options: { rootDir: buildDir, buildId: 'fixed', _layers: [] },
    } as unknown as Nuxt
    const nitroWithOut = {
      options: {
        buildDir,
        virtual: {},
        preset: 'node-server',
        output: { dir: join(buildDir, '.output'), serverDir: join(buildDir, '.output/server') },
      },
    } as unknown as Nitro
    const env = (banner: string) => ({
      name: 'nitro',
      config: {
        root: buildDir,
        define: {},
        resolve: {},
        build: { rolldownOptions: { output: { banner } } },
      },
    } as unknown as BuildEnvironment)

    const before = await getNitroBuildCacheKey(nuxt, nitroWithOut, env('/* first */'))
    const after = await getNitroBuildCacheKey(nuxt, nitroWithOut, env('/* second */'))
    expect(before).toBeDefined()
    expect(after).not.toBe(before)
  })

  it('should normalise RegExp sources with escaped directory separators when buildDir moves', () => {
    const first = {
      root: '/app',
      define: {},
      resolve: { noExternal: [/^\/app\/\.nuxt\//] },
      build: { outDir: '/app/.nuxt/vite/services/ssr' },
    } as unknown as ResolvedConfig
    const moved = {
      root: '/app',
      define: {},
      resolve: { noExternal: [/^\/app\/node_modules\/\.cache\/nuxt\/\.nuxt\//] },
      build: { outDir: '/app/node_modules/.cache/nuxt/.nuxt/vite/services/ssr' },
    } as unknown as ResolvedConfig

    expect(hashEnvironmentConfig(moved, '/app/node_modules/.cache/nuxt/.nuxt', '/app/.nuxt'))
      .toBe(hashEnvironmentConfig(first, '/app/.nuxt', '/app/.nuxt'))
  })

  it('should change the Nitro build cache key when files are added to a serverAssets directory', async () => {
    await writeSsrOutput('index.mjs')
    const assetsDir = join(buildDir, 'external-assets')
    await mkdir(assetsDir, { recursive: true })
    await writeFile(join(assetsDir, 'a.txt'), 'first')
    const nuxt = {
      _version: 'test',
      options: { rootDir: buildDir, buildId: 'fixed', _layers: [] },
    } as unknown as Nuxt
    const nitroWithAssets = {
      options: {
        rootDir: buildDir,
        buildDir,
        virtual: {},
        preset: 'node-server',
        serverAssets: [{ baseName: 'docs', dir: assetsDir }],
        output: { dir: join(buildDir, '.output'), serverDir: join(buildDir, '.output/server') },
      },
    } as unknown as Nitro
    const env = {
      name: 'nitro',
      config: { root: buildDir, define: {}, resolve: {}, build: {} },
    } as unknown as BuildEnvironment

    const before = await getNitroBuildCacheKey(nuxt, nitroWithAssets, env)
    await writeFile(join(assetsDir, 'b.txt'), 'second')
    const after = await getNitroBuildCacheKey(nuxt, nitroWithAssets, env)
    expect(before).toBeDefined()
    expect(after).not.toBe(before)
  })
})
