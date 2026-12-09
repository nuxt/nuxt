import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'pathe'
import { afterAll, describe, expect, it } from 'vitest'
import type { Nitro } from 'nitropack/types'
import type { NuxtConfig } from '@nuxt/schema'
import { getNitroVersion } from '@nuxt/kit'

import { loadNuxt } from '../src/index.ts'
import { resolveServerBuilderPackage } from '../src/core/server.ts'
import { getRouteRulesMatching } from '../src/core/utils/route-rules.ts'

const fixtureDir = resolve(import.meta.dirname, '../../test/fixtures/minimal')

const workspaceWithNitro = realpathSync(mkdtempSync(join(tmpdir(), 'nuxt-workspace-with-nitro-')))
writeFileSync(join(workspaceWithNitro, 'package.json'), JSON.stringify({ devDependencies: { nitro: '^3.0.0' } }))

afterAll(() => {
  rmSync(workspaceWithNitro, { recursive: true, force: true })
})

async function loadWithServerBuilder (builder: string, overrides: NuxtConfig = {}) {
  let nitro: Nitro | undefined
  const nuxt = await loadNuxt({
    cwd: fixtureDir,
    ready: true,
    overrides: {
      ...overrides,
      server: { builder },
      hooks: {
        'nitro:init' (instance) {
          nitro = instance
        },
      },
    },
  })
  return { nuxt, nitro: nitro! }
}

describe('the server builder package', () => {
  it.each(['@nuxt/nitro-server', '@nuxt/nitropack-server'])('builds the server with the Nitro v2 builder configured as `%s`', async (builder) => {
    const { nuxt, nitro } = await loadWithServerBuilder(builder)
    try {
      expect(nuxt.options.server.builder).toBe(builder)
      expect(nuxt.serverBuild.buildsSeparately).toBe(true)
      expect(nitro.options.rootDir.startsWith(fixtureDir)).toBe(true)
    } finally {
      await nuxt.close()
    }
  }, 60_000)

  it('builds with Nitro v2 when `@nuxt/nitropack-server` is configured and `nitro` is declared', async () => {
    const { nuxt, nitro } = await loadWithServerBuilder('@nuxt/nitropack-server', { workspaceDir: workspaceWithNitro })
    try {
      expect(nuxt.options._nitroMajor).toBe(2)
      expect(getNitroVersion(nuxt)).toBe(2)
      expect(resolveServerBuilderPackage(nuxt, '@nuxt/nitropack-server')).toBe('@nuxt/nitropack-server')
      expect(nuxt.options.nitroLegacy).toMatchObject({ h3: false, config: false })
      expect(getRouteRulesMatching(nuxt).nitroMajor).toBe(2)
      expect(nitro.meta.majorVersion).toBe(2)
    } finally {
      await nuxt.close()
    }
  }, 60_000)

  it('builds with the Nitro v3 builder when the default builder is configured and `nitro` is declared', async () => {
    const nuxt = await loadNuxt({ cwd: fixtureDir, ready: false, overrides: { workspaceDir: workspaceWithNitro } })
    try {
      expect(nuxt.options._nitroMajor).toBe(3)
      expect(resolveServerBuilderPackage(nuxt, nuxt.options.server.builder as string)).toBe('@nuxt/nitro-v3-server')
    } finally {
      await nuxt.close()
    }
  })

  it.each<NuxtConfig>([{}, { _nitroMajor: 2 } as NuxtConfig])('resolves Nitro v3 when `@nuxt/nitro-v3-server` is configured without `nitro` declared (%j)', async (overrides) => {
    const nuxt = await loadNuxt({ cwd: fixtureDir, ready: false, overrides: { ...overrides, server: { builder: '@nuxt/nitro-v3-server' } } })
    try {
      expect(nuxt.options._nitroMajor).toBe(3)
      expect(getNitroVersion(nuxt)).toBe(3)
      expect(resolveServerBuilderPackage(nuxt, '@nuxt/nitro-v3-server')).toBe('@nuxt/nitro-v3-server')
      expect(nuxt.options.nitroLegacy).toMatchObject({ h3: true, config: true })
      expect(getRouteRulesMatching(nuxt).nitroMajor).toBe(3)
    } finally {
      await nuxt.close()
    }
  })

  it('runs the same builder under both names', async () => {
    const [alias, builder] = await Promise.all([
      import('@nuxt/nitro-server'),
      import('@nuxt/nitropack-server'),
    ])

    expect(typeof builder.bundle).toBe('function')
    expect(alias.bundle).toBe(builder.bundle)
  })
})
