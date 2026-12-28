/* eslint-disable @typescript-eslint/no-deprecated */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { findWorkspaceDir } from 'pkg-types'
import { getNitroVersion, resolveServerVariant } from '@nuxt/kit'
import { SERVER_BUILDER_CONTRACT, buildDiagnostics, useServerBuild } from '@nuxt/kit/internal'
import type { Nuxt, NuxtBuilder, NuxtConfig, NuxtServerBuilder } from '../schema.ts'

import { loadNuxt } from '../src/index.ts'
import { checkServerBuilderContract, resolveBuildsSeparately } from '../src/core/server.ts'
import { optionsDiagnostics } from '../src/config/diagnostics.ts'
import { getHostServerApis } from '../../kit/src/nitro.ts'

const failingImport = vi.hoisted(() => ({ id: undefined as string | undefined }))
vi.mock('@nuxt/kit', async (original) => {
  const mod = await original<typeof import('@nuxt/kit')>()
  return {
    ...mod,
    importModule: (id: string, ...args: any[]) => id === failingImport.id ? Promise.reject(new Error(`cannot load ${id}`)) : mod.importModule(id, ...args),
  }
})

const repoRoot = await findWorkspaceDir()
const names = { builder: 'my-server', appBuilder: 'my-app-builder' }

afterEach(() => {
  vi.restoreAllMocks()
})

describe('resolveBuildsSeparately', () => {
  it.each([
    [{ serverEnvironment: true }, 'either', false],
    [{ serverEnvironment: true }, 'environment', false],
    [{ serverEnvironment: true }, 'separate', true],
    [{ serverEnvironment: false }, 'either', true],
    [{ serverEnvironment: false }, 'separate', true],
    [{}, 'either', true],
    [undefined, 'either', true],
    [undefined, 'separate', true],
  ] as const)('with app builder %o and server builder %s, builds separately: %s', (appBuilder, serverBuild, expected) => {
    expect(resolveBuildsSeparately({ serverBuild }, appBuilder, names)).toBe(expected)
  })

  it.each([{ serverEnvironment: false }, undefined])('rejects an environment-only server builder on an app builder that cannot host one (%o)', (appBuilder) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => resolveBuildsSeparately({ serverBuild: 'environment' }, appBuilder, names)).toThrow(expect.objectContaining({
      name: 'NUXT_B1033',
      why: expect.stringContaining('`my-server` server builder can only build the server as an environment of the app builder, and `my-app-builder` cannot host one'),
    }))
  })
})

describe('checkServerBuilderContract', () => {
  const nuxt = { options: { rootDir: tmpdir() } } as any

  it('accepts the supported contract', async () => {
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1032')
    await checkServerBuilderContract(nuxt, 'my-server', { contract: SERVER_BUILDER_CONTRACT })
    expect(report).not.toHaveBeenCalled()
  })

  it('asks to upgrade a server builder written for an older contract', async () => {
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1032').mockImplementation(() => ({}) as any)
    await checkServerBuilderContract(nuxt, 'my-server', { contract: SERVER_BUILDER_CONTRACT - 1 })
    expect(report).toHaveBeenCalledWith({
      builder: 'my-server',
      contract: String(SERVER_BUILDER_CONTRACT - 1),
      supported: SERVER_BUILDER_CONTRACT,
      upgrade: '`my-server`',
      upgradeCommand: 'npm i -D my-server',
    })
  })

  it('asks to upgrade Nuxt for a server builder written for a newer contract', async () => {
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1032').mockImplementation(() => ({}) as any)
    await checkServerBuilderContract(nuxt, 'my-server', { contract: SERVER_BUILDER_CONTRACT + 1 })
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ upgrade: '`nuxt`', upgradeCommand: 'npm i nuxt' }))
  })

  it('names a server builder given as a path without an install command', async () => {
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1032').mockImplementation(() => ({}) as any)
    await checkServerBuilderContract(nuxt, '/project/server-builder.ts', {})
    expect(report).toHaveBeenCalledWith(expect.objectContaining({
      contract: 'undefined',
      upgrade: 'the `/project/server-builder.ts` server builder',
      upgradeCommand: undefined,
    }))
  })

  it('reports the builder and both versions', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    buildDiagnostics.NUXT_B1032({ builder: 'my-server', contract: '2', supported: 1, upgrade: '`nuxt`', upgradeCommand: 'pnpm add nuxt' })
    const output = warn.mock.calls.flat().join('\n')
    expect(output).toContain('`my-server` server builder was written for version 2 of the server builder contract, but this version of Nuxt supports version 1')
    expect(output).toContain('Upgrade `nuxt` with `pnpm add nuxt`')
  })
})

describe('loading the server builder', () => {
  function createServerBuilder (source: string) {
    const dir = mkdtempSync(join(tmpdir(), 'nuxt-server-builder-'))
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
    const path = join(dir, 'acme-server.mjs')
    writeFileSync(path, source)
    return path
  }

  async function load (overrides: NuxtConfig) {
    let duringSetup: Record<string, unknown> | undefined
    const nuxt = await loadNuxt({
      cwd: repoRoot,
      overrides: {
        ...overrides,
        modules: [(_options, nuxt) => {
          duringSetup = {
            serverApis: getHostServerApis(nuxt),
            nitroVersion: getNitroVersion(nuxt),
            nitroMajor: nuxt.options._nitroMajor,
            variant: resolveServerVariant({ nitro2: 'nitro2', nuxt: 'nuxt' }),
            buildsSeparately: useServerBuild(nuxt).buildsSeparately,
          }
        }],
      },
    })
    onTestFinished(() => nuxt.close())
    return { nuxt, duringSetup }
  }

  it('reports the server APIs and nitro major a custom builder declares, before modules run', async () => {
    const builder = createServerBuilder(`
      export const meta = { contract: 1, serverApis: ['nitro2', 'nuxt'], engine: { name: 'nitro', major: 2 }, serverBuild: 'separate' }
      export async function bundle () {}
    `)
    const { nuxt, duringSetup } = await load({ server: { builder } })

    expect(duringSetup).toEqual({ serverApis: ['nitro2', 'nuxt'], nitroVersion: 2, nitroMajor: 2, variant: 'nitro2', buildsSeparately: true })
    expect(nuxt.options.experimental.nitroViteEnvironment).toBe(false)
    expect(useServerBuild(nuxt).runtime).toEqual({ runtimeConfig: 'nitropack/runtime' })
  })

  it('treats a builder without meta as a separately built server without nitro', async () => {
    const builder = createServerBuilder('export async function bundle () {}')
    const { nuxt, duringSetup } = await load({ server: { builder } })

    expect(duringSetup).toEqual({ serverApis: ['nuxt'], nitroVersion: undefined, nitroMajor: undefined, variant: 'nuxt', buildsSeparately: true })
    expect(nuxt.options.experimental.nitroViteEnvironment).toBe(false)
    expect(useServerBuild(nuxt).runtime).toEqual({ fetch: 'nitro', runtimeConfig: 'nitro/runtime-config' })
  })

  it('builds as an environment of an app builder that can host one', async () => {
    const server: NuxtServerBuilder = { bundle: () => Promise.resolve(), meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'either' } }
    const { nuxt, duringSetup } = await load({ server: { builder: server } })

    expect(duringSetup).toMatchObject({ buildsSeparately: false })
    expect(useServerBuild(nuxt).buildsSeparately).toBe(false)
    expect(nuxt.options.experimental.nitroViteEnvironment).toBe(true)
  })

  it('builds as an environment of a custom app builder that can host one', async () => {
    const app: NuxtBuilder = { bundle: () => Promise.resolve(), meta: { serverEnvironment: true } }
    const server: NuxtServerBuilder = { bundle: () => Promise.resolve(), meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'either' } }
    const { nuxt, duringSetup } = await load({ builder: app, server: { builder: server } })

    expect(duringSetup).toMatchObject({ buildsSeparately: false })
    expect(nuxt.options.experimental.nitroViteEnvironment).toBe(true)
  })

  it('builds separately with an app builder that declares nothing', async () => {
    const app: NuxtBuilder = { bundle: () => Promise.resolve() }
    const server: NuxtServerBuilder = { bundle: () => Promise.resolve(), meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'either' } }
    const { nuxt, duringSetup } = await load({ builder: app, server: { builder: server } })

    expect(duringSetup).toMatchObject({ buildsSeparately: true })
    expect(nuxt.options.experimental.nitroViteEnvironment).toBe(false)
  })

  it('ignores `experimental.nitroViteEnvironment: false` without a warning in tests', async () => {
    const report = vi.spyOn(optionsDiagnostics, 'NUXT_B5044')
    const { nuxt } = await load({ test: true, experimental: { nitroViteEnvironment: false } })

    expect(useServerBuild(nuxt).buildsSeparately).toBe(false)
    expect(nuxt.options.experimental.nitroViteEnvironment).toBe(true)
    expect(report).not.toHaveBeenCalled()
  })

  it('resolves what the default server builder declares once Nuxt is ready', async () => {
    const nuxt = await loadNuxt({ cwd: repoRoot, ready: false })
    onTestFinished(() => nuxt.close())

    expect(nuxt.options._nitroMajor).toBeUndefined()
    expect(useServerBuild(nuxt).buildsSeparately).toBe(true)

    await nuxt.ready()

    expect(nuxt.options._nitroMajor).toBe(3)
    expect(useServerBuild(nuxt).buildsSeparately).toBe(false)
  })

  it('reports a missing server builder before any module runs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const setup = vi.fn()
    await expect(loadNuxt({ cwd: repoRoot, overrides: { server: { builder: 'acme-missing-server' }, modules: [setup] } })).rejects.toMatchObject({ name: 'NUXT_B1018' })
    expect(setup).not.toHaveBeenCalled()
  })

  it('calls `build:error` when the server builder cannot build with the app builder', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const onError = vi.fn()
    const preload = vi.fn(() => Promise.resolve())
    const app: NuxtBuilder = { bundle: () => Promise.resolve() }
    const server = { preload, bundle: () => Promise.resolve(), meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'environment' } } as NuxtServerBuilder
    await expect(loadNuxt({ cwd: repoRoot, overrides: { builder: app, server: { builder: server }, hooks: { 'build:error': onError } } })).rejects.toMatchObject({ name: 'NUXT_B1033' })
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ name: 'NUXT_B1033' }))
    expect(preload).not.toHaveBeenCalled()
  })

  it('fails when a module changes `server.builder` after it was loaded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const bundle = vi.fn(() => Promise.resolve())
    const server: NuxtServerBuilder = { bundle, meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'separate' } }
    const changeBuilder = (_options: unknown, nuxt: Nuxt) => { nuxt.options.server.builder = '@nuxt/vite-server' }
    await expect(loadNuxt({ cwd: repoRoot, overrides: { server: { builder: server }, modules: [changeBuilder] } })).rejects.toMatchObject({ name: 'NUXT_B1034' })
    expect(bundle).not.toHaveBeenCalled()
  })

  it('fails when a module replaces an inline `server.builder` with another object', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const bundle = vi.fn(() => Promise.resolve())
    const server: NuxtServerBuilder = { bundle, meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'separate' } }
    const replaceBuilder = (_options: unknown, nuxt: Nuxt) => { nuxt.options.server.builder = { bundle, meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'environment' } } }
    await expect(loadNuxt({ cwd: repoRoot, overrides: { server: { builder: server }, modules: [replaceBuilder] } })).rejects.toMatchObject({ name: 'NUXT_B1034' })
    expect(bundle).not.toHaveBeenCalled()
  })

  it('fails when a module replaces the `bundle` of an inline `server.builder`', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const bundle = vi.fn(() => Promise.resolve())
    const server: NuxtServerBuilder = { bundle, meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'separate' } }
    const replaceBundle = (_options: unknown, nuxt: Nuxt) => { (nuxt.options.server.builder as NuxtServerBuilder).bundle = () => Promise.resolve() }
    await expect(loadNuxt({ cwd: repoRoot, overrides: { server: { builder: server }, modules: [replaceBundle] } })).rejects.toMatchObject({ name: 'NUXT_B1034' })
    expect(bundle).not.toHaveBeenCalled()
  })

  it('fails when a module changes the app builder the server build was resolved with', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const bundle = vi.fn(() => Promise.resolve())
    const server: NuxtServerBuilder = { bundle, meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'either' } }
    const changeAppBuilder = (_options: unknown, nuxt: Nuxt) => { nuxt.options.builder = '@nuxt/webpack-builder' }
    await expect(loadNuxt({ cwd: repoRoot, overrides: { server: { builder: server }, modules: [changeAppBuilder] } })).rejects.toMatchObject({ name: 'NUXT_B1035' })
    expect(bundle).not.toHaveBeenCalled()
  })

  it('allows a module to change the app builder when the server builds separately', async () => {
    const bundle = vi.fn(() => Promise.resolve())
    const server: NuxtServerBuilder = { bundle, meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'separate' } }
    const app: NuxtBuilder = { bundle: () => Promise.resolve() }
    const nuxt = await loadNuxt({ cwd: repoRoot, overrides: { server: { builder: server }, modules: [(_options, nuxt) => { nuxt.options.builder = app }] } })
    onTestFinished(() => nuxt.close())
    expect(bundle).toHaveBeenCalledWith(nuxt)
  })

  it('sets up the server builder loaded before modules ran', async () => {
    const bundle = vi.fn(() => Promise.resolve())
    const server: NuxtServerBuilder = { bundle, meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'separate' } }
    const { nuxt } = await load({ server: { builder: server } })

    expect(bundle).toHaveBeenCalledWith(nuxt)
  })

  it('reports an app builder that fails to load when the server can only build as its environment', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const server: NuxtServerBuilder = { bundle: () => Promise.resolve(), meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'environment' } }
    failingImport.id = '@nuxt/webpack-builder'
    onTestFinished(() => { failingImport.id = undefined })
    await expect(loadNuxt({ cwd: repoRoot, overrides: { builder: 'webpack', server: { builder: server } } })).rejects.toMatchObject({ name: 'NUXT_B1017' })
  })

  it('overlaps server builder preload with module setup and finishes before bundling', async () => {
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let preloadStarted = false
    let preloadFinished = false
    let moduleRan = false
    let bundled = false
    const server = {
      meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'separate' },
      async preload () {
        preloadStarted = true
        await gate
        preloadFinished = true
      },
      bundle () {
        expect(preloadFinished).toBe(true)
        bundled = true
        return Promise.resolve()
      },
    } as NuxtServerBuilder
    const loading = loadNuxt({
      cwd: repoRoot,
      overrides: {
        server: { builder: server },
        modules: [() => {
          expect(preloadStarted).toBe(true)
          expect(preloadFinished).toBe(false)
          moduleRan = true
        }],
      },
    })
    loading.catch(() => {})
    try {
      await vi.waitFor(() => expect(moduleRan).toBe(true))
      expect(bundled).toBe(false)
    } finally {
      release()
    }
    const nuxt = await loading
    onTestFinished(() => nuxt.close())
    expect(bundled).toBe(true)
  })

  it('reports a server builder preload failure through build:error', async () => {
    const failure = new Error('server preload failed')
    const onError = vi.fn()
    const bundle = vi.fn(() => Promise.resolve())
    const server = {
      meta: { contract: 1, serverApis: ['nuxt'], serverBuild: 'separate' },
      preload: () => Promise.reject(failure),
      bundle,
    } as NuxtServerBuilder
    await expect(loadNuxt({ cwd: repoRoot, overrides: { server: { builder: server }, hooks: { 'build:error': onError } } })).rejects.toThrow('server preload failed')
    expect(onError).toHaveBeenCalledWith(failure)
    expect(bundle).not.toHaveBeenCalled()
  })
})
