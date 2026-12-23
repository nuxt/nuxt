/* eslint-disable @typescript-eslint/no-deprecated */
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'pathe'
import { describe, expect, it, onTestFinished } from 'vitest'
import { findWorkspaceDir } from 'pkg-types'
import { resolveModulePath } from 'exsolve'
import { getNitroVersion, useNuxt, writeTypes } from '@nuxt/kit'
import { useServerBuild } from '@nuxt/kit/internal'
import type { NuxtApp, NuxtConfig } from '../schema.ts'

import { loadNuxt } from '../src/index.ts'
import { dollarFetchTemplate } from '../src/core/templates.ts'
import { getHostServerApis } from '../../kit/src/nitro.ts'

const repoRoot = await findWorkspaceDir()
const nitropackServerDir = dirname(resolveModulePath('@nuxt/nitropack-server', { from: repoRoot + '/' }))

describe('the nitropack server builder', () => {
  async function load (overrides: NuxtConfig) {
    const buildDir = mkdtempSync(join(tmpdir(), 'nuxt-nitropack-'))
    onTestFinished(() => rmSync(buildDir, { recursive: true, force: true }))
    const typesDir = join(buildDir, 'types')
    const seen: Record<string, unknown> = {}
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      overrides: {
        buildDir,
        typesDir,
        server: { builder: '@nuxt/nitropack-server' },
        ...overrides,
        hooks: {
          'modules:before': () => {
            seen.beforeModules = { nitroVersion: getNitroVersion(), nitroMajor: useNuxt().options._nitroMajor }
          },
        },
        modules: [(_options, nuxt) => {
          seen.duringSetup = {
            serverApis: getHostServerApis(nuxt),
            nitroVersion: getNitroVersion(nuxt),
            buildsSeparately: useServerBuild(nuxt).buildsSeparately,
            runtime: { ...useServerBuild(nuxt).runtime },
          }
        }],
      },
    })
    onTestFinished(() => nuxt.close())
    return { nuxt, seen }
  }

  it.each(['vite', 'webpack', 'rspack', 'rsbuild'] as const)('declares a separately built nitro v2 server with the %s builder', async (builder) => {
    const { nuxt, seen } = await load({ builder })

    expect(seen).toEqual({
      beforeModules: { nitroVersion: 2, nitroMajor: 2 },
      duringSetup: {
        serverApis: ['nitro2', 'nuxt'],
        nitroVersion: 2,
        buildsSeparately: true,
        runtime: { runtimeConfig: 'nitropack/runtime' },
      },
    })
    expect(nuxt.options.experimental.nitroViteEnvironment).toBe(false)
    expect(useServerBuild(nuxt).buildsSeparately).toBe(true)
  })

  it('registers its `nuxt/server` runtime without a `fetch` module once it has set up nitro', async () => {
    const { nuxt } = await load({})

    expect(useServerBuild(nuxt).runtime).toEqual({
      runtimeConfig: 'nitropack/runtime',
      server: join(nitropackServerDir, 'runtime/server'),
    })

    const contents = await dollarFetchTemplate.getContents!({ nuxt, app: {} as NuxtApp, options: {} })
    expect(contents).not.toMatch(/createFetch/)
    expect(contents).toMatch(/globalThis\.\$fetch = _\$fetch\.create\(/)
  })

  it('sets up the vite dev bridge for `nuxt dev` with the vite builder', async () => {
    const { nuxt } = await load({ dev: true, builder: 'vite' })

    expect((nuxt as any)._nitro.options.virtual).toHaveProperty(['#internal/nuxt/vite-dev-options'])
  })

  it('leaves `tsconfig.server.json` and `nuxt.server.d.ts` to nitro', async () => {
    const { nuxt } = await load({})
    await writeTypes(nuxt)

    const typesDir = nuxt.options.typesDir || nuxt.options.buildDir
    expect(existsSync(join(typesDir, 'tsconfig.app.json'))).toBe(true)
    expect(existsSync(join(typesDir, 'nuxt.server.d.ts'))).toBe(false)
  })
})
