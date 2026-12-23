import { readdir, rm } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import { afterAll, describe, expect, it } from 'vitest'
import { buildNuxt, loadNuxt, runWithNuxtContext } from '@nuxt/kit'
import type { Nuxt, NuxtConfig } from 'nuxt/schema'
import type { ResolvedConfig } from 'vite'

import { clientEnvironment } from '../src/shared/client.ts'
import { ssrEnvironment } from '../src/shared/server.ts'
import { buildFixture, writeFiles } from './utils.ts'

type SourcemapOption = boolean | 'hidden' | 'nosource'

function createNuxt (sourcemap: { client: SourcemapOption, server: SourcemapOption }) {
  return {
    options: {
      dev: false,
      rootDir: '/project',
      buildDir: '/project/.nuxt',
      envName: 'production',
      dir: { shared: 'shared' },
      build: { transpile: [] },
      experimental: {},
      sourcemap,
    },
  } as unknown as Nuxt
}

const viteConfig = { mode: 'production', build: {} }

describe('vite sourcemap options', () => {
  it.each([true, false, 'hidden'] as const)('passes `%s` through and includes sources', (value) => {
    const nuxt = createNuxt({ client: value, server: value })

    runWithNuxtContext(nuxt, () => {
      const client = clientEnvironment(nuxt, 'entry.js', viteConfig).build
      expect(client.sourcemap).toBe(value)
      expect(client.rolldownOptions).not.toHaveProperty('output')

      const server = ssrEnvironment(nuxt, 'server.js', viteConfig).build
      expect(server.sourcemap).toBe(value)
      expect(server.rolldownOptions.output).not.toHaveProperty('sourcemapExcludeSources')
    })
  })

  it('generates sourcemaps without sources for `nosource`', () => {
    const nuxt = createNuxt({ client: 'nosource', server: 'nosource' })

    runWithNuxtContext(nuxt, () => {
      const client = clientEnvironment(nuxt, 'entry.js', viteConfig).build
      expect(client.sourcemap).toBe(true)
      expect(client.rolldownOptions).toHaveProperty('output.sourcemapExcludeSources', true)

      const server = ssrEnvironment(nuxt, 'server.js', viteConfig).build
      expect(server.sourcemap).toBe(true)
      expect(server.rolldownOptions.output.sourcemapExcludeSources).toBe(true)
    })
  })
})

const tmpDir = fileURLToPath(new URL('./.tmp/sourcemap-options', import.meta.url))

async function collectFiles (dir: string): Promise<string[]> {
  const files: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await collectFiles(path))
    } else {
      files.push(path)
    }
  }
  return files
}

async function inspectConfig (overrides: NuxtConfig, { dev = false } = {}) {
  await writeFiles(tmpDir, { 'app/app.vue': '<template><div>hello</div></template>' })
  let extended: {
    top: unknown
    client: unknown
    ssr: unknown
  } | undefined
  let resolved: {
    top: unknown
    client: unknown
  } | undefined

  const withPlugin: NuxtConfig = {
    ...overrides,
    vite: {
      ...overrides.vite,
      plugins: [{
        name: 'test:capture-sourcemap-config',
        configResolved (config: ResolvedConfig) {
          resolved = {
            top: config.build.sourcemap,
            client: config.environments.client?.build.sourcemap,
          }
        },
      }],
    },
  }

  const setup = (nuxt: Nuxt) => {
    nuxt.hook('vite:extend', ({ config }) => {
      extended = {
        top: config.build?.sourcemap,
        client: config.environments?.client?.build?.sourcemap,
        ssr: config.environments?.ssr?.build?.sourcemap,
      }
    })
  }

  if (dev) {
    const nuxt = await loadNuxt({
      cwd: tmpDir,
      ready: true,
      dev: true,
      overrides: {
        compatibilityDate: 'latest',
        devtools: { enabled: false },
        ...withPlugin,
      },
    })
    setup(nuxt)
    try {
      await buildNuxt(nuxt)
    } finally {
      await nuxt.close()
    }
  } else {
    await buildFixture(tmpDir, withPlugin, setup)
  }

  return { extended: extended!, resolved: resolved! }
}

describe('top-level vite build.sourcemap for shared-config builds', () => {
  afterAll(async () => {
    await rm(tmpDir, { recursive: true, force: true })
  })

  it.each([
    [true, false, true],
    ['hidden', false, 'hidden'],
    ['nosource', false, true],
    ['hidden', true, 'hidden'],
  ] as const)('sets top-level build.sourcemap for server=%s while keeping client=%s', async (server, client, expectedTop) => {
    const { extended, resolved } = await inspectConfig({ sourcemap: { server, client } })

    expect(extended).toEqual({ top: expectedTop, client, ssr: expectedTop })
    expect(resolved).toEqual({ top: expectedTop, client })

    const clientMaps = (await collectFiles(join(tmpDir, '.output/public'))).filter(file => file.endsWith('.map'))
    expect(clientMaps.length > 0).toBe(client)
  }, 60_000)

  it('respects a user-set vite.build.sourcemap', async () => {
    const disabled = await inspectConfig({
      sourcemap: { server: true, client: false },
      vite: { build: { sourcemap: false } },
    })
    expect(disabled.extended.top).toBe(false)
    expect(disabled.extended.client).toBe(false)
    expect(disabled.resolved).toEqual({ top: false, client: false })

    const inline = await inspectConfig({
      sourcemap: { server: true, client: false },
      vite: { build: { sourcemap: 'inline' } },
    })
    expect(inline.extended.top).toBe('inline')
    expect(inline.extended.client).toBe(false)
    expect(inline.resolved).toEqual({ top: 'inline', client: false })
  }, 60_000)

  it('does not set top-level build.sourcemap when server sourcemaps are off, in dev, or when building separately', async () => {
    const clientOnly = await inspectConfig({ sourcemap: { server: false, client: true } })
    expect(clientOnly.extended).toEqual({ top: undefined, client: true, ssr: false })
    expect(clientOnly.resolved).toEqual({ top: false, client: true })

    const dev = await inspectConfig({ sourcemap: { server: true, client: true } }, { dev: true })
    expect(dev.extended.top).toBeUndefined()

    const consoleLog = console.log
    const stdoutWrite = process.stdout.write
    const stderrWrite = process.stderr.write
    const separate = await inspectConfig({
      server: { builder: '@nuxt/nitropack-server' },
      sourcemap: { server: true, client: false },
    })
    expect(separate.extended).toEqual({ top: undefined, client: false, ssr: true })
    expect(console.log).toBe(consoleLog)
    expect(process.stdout.write).toBe(stdoutWrite)
    expect(process.stderr.write).toBe(stderrWrite)
  }, 60_000)

  it.each([[false, true], [true, false]] as const)('scopes Vue transform sourcemaps per environment for client=%s, server=%s', async (client, server) => {
    await writeFiles(tmpDir, {
      'app/app.vue': '<script setup>import { ref } from "vue"; const count = ref(1)</script>\n<template><div>{{ count }}</div></template>',
    })
    const maps: Record<'client' | 'ssr', boolean[]> = { client: [], ssr: [] }
    await buildFixture(tmpDir, {
      sourcemap: { client, server },
      vite: {
        plugins: [{
          name: 'test:observe-vue-transform-maps',
          configResolved (config) {
            for (const plugin of config.plugins) {
              if (plugin.name !== 'vite:vue' || !plugin.transform) { continue }
              const hook = plugin.transform
              const original = typeof hook === 'function' ? hook : hook.handler
              const handler: typeof original = async function (this, ...args) {
                const result = await original.apply(this, args)
                const env = this.environment.name
                const id = String(args[1] ?? '')
                if (id.endsWith('/app/app.vue') && result && typeof result === 'object' && (env === 'client' || env === 'ssr')) {
                  const rawMap = result.map
                  const map = typeof rawMap === 'string' ? JSON.parse(rawMap) : rawMap
                  maps[env].push(Boolean(map?.mappings))
                }
                return result
              }
              plugin.transform = typeof hook === 'function' ? handler : { ...hook, handler }
            }
          },
        }],
      },
    })
    expect(maps.client.length).toBeGreaterThan(0)
    expect(maps.ssr.length).toBeGreaterThan(0)
    expect(maps.client.every(value => value === client)).toBe(true)
    expect(maps.ssr.every(value => value === server)).toBe(true)
  }, 60_000)
})
