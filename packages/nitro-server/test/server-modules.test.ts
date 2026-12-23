import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'pathe'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createHooks } from 'hookable'
import { loadNuxt } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'
import type { Nitro, NitroConfig } from 'nitro/types'

import { findServerModules, setupServerModules } from '../src/server-modules.ts'
import { nitroBuildDiagnostics } from '../src/diagnostics.ts'

const fixtureDir = resolve(import.meta.dirname, '../../../test/fixtures/minimal')

afterEach(() => {
  vi.restoreAllMocks()
})

function spyReport () {
  return vi.spyOn(nitroBuildDiagnostics, 'NUXT_B9018').mockImplementation(() => ({}) as any)
}

function createProject (files: Record<string, string> | string[]) {
  const rootDir = mkdtempSync(join(tmpdir(), 'nitro-server-modules-'))
  onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
  const entries = Array.isArray(files) ? Object.fromEntries(files.map(file => [file, 'export default () => {}\n'])) : files
  for (const [file, contents] of Object.entries(entries)) {
    mkdirSync(dirname(join(rootDir, file)), { recursive: true })
    writeFileSync(join(rootDir, file), contents)
  }
  return rootDir
}

function createNuxt (rootDir: string, options: Record<string, any> = {}) {
  const hooks = createHooks()
  return {
    hooks,
    hook: hooks.hook,
    callHook: hooks.callHook,
    options: {
      rootDir,
      srcDir: rootDir,
      serverDir: join(rootDir, 'server'),
      dev: false,
      ignore: [],
      _layers: [{ config: { rootDir, srcDir: rootDir }, cwd: rootDir }],
      ...options,
    },
  } as unknown as Nuxt
}

const relativeTo = (rootDir: string, paths: string[]) => paths.map(path => path.slice(rootDir.length + 1))

describe('findServerModules', () => {
  it('finds the files nitro loads as modules from each scan dir', () => {
    const rootDir = createProject([
      'server/modules/analytics.ts',
      'server/modules/feature.flags.mjs',
      'server/modules/auth/index.ts',
      'server/modules/auth/helpers.ts',
      'server/modules/nested/deep/index.ts',
      'server/modules/analytics.test.ts',
      'server/modules/types.d.ts',
      'server/modules/notes.md',
      'server/plugins/sentry.ts',
      'layer/server/modules/layer.ts',
    ])
    mkdirSync(join(rootDir, 'server/modules/directory.ts'))
    mkdirSync(join(rootDir, 'server/modules/empty/index.ts'), { recursive: true })
    symlinkSync(join(rootDir, 'server/plugins/sentry.ts'), join(rootDir, 'server/modules/linked.ts'))
    const found = findServerModules(createNuxt(rootDir), { scanDirs: [join(rootDir, 'server'), join(rootDir, 'layer/server')], ignore: [], listed: new Set() })
    expect(relativeTo(rootDir, found)).toEqual([
      'layer/server/modules/layer.ts',
      'server/modules/analytics.ts',
      'server/modules/auth/index.ts',
      'server/modules/feature.flags.mjs',
      'server/modules/linked.ts',
    ])
  })

  it('leaves out files listed in `nitro.modules` or excluded by `nitro.ignore`', () => {
    const rootDir = createProject(['server/modules/listed.ts', 'server/modules/ignored.ts', 'server/modules/other.ts'])
    const found = findServerModules(createNuxt(rootDir), {
      scanDirs: [join(rootDir, 'server')],
      ignore: ['modules/ignored.ts'],
      listed: new Set([join(rootDir, 'server/modules/listed.ts')]),
    })
    expect(relativeTo(rootDir, found)).toEqual(['server/modules/other.ts'])
  })
})

describe('setupServerModules', () => {
  it('excludes `modules/` from the nitro scan and reports the files it skips', () => {
    const rootDir = createProject(['server/modules/analytics.ts', 'server/modules/auth/index.ts', 'server/modules/listed.ts'])
    const report = spyReport()
    const nitroConfig: NitroConfig = { rootDir, serverDir: join(rootDir, 'server'), ignore: ['**/drafts/**'], modules: ['./server/modules/listed'] }

    setupServerModules(createNuxt(rootDir), nitroConfig)

    expect(nitroConfig.ignore).toEqual(['**/drafts/**', 'modules/*.{js,mjs,cjs,ts,mts,cts,tsx,jsx}', 'modules/*/index.{js,mjs,cjs,ts,mts,cts,tsx,jsx}'])
    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith({ count: 2, files: '`server/modules/analytics.ts`\n  - `server/modules/auth/index.ts`' })
  })

  it('does not report a symbolic link listed in `nitro.modules`', () => {
    const rootDir = createProject(['shared/analytics.ts'])
    mkdirSync(join(rootDir, 'server/modules'), { recursive: true })
    symlinkSync(join(rootDir, 'shared/analytics.ts'), join(rootDir, 'server/modules/analytics.ts'))
    const report = spyReport()

    setupServerModules(createNuxt(rootDir), { rootDir, serverDir: join(rootDir, 'server'), modules: ['./server/modules/analytics'] })

    expect(report).not.toHaveBeenCalled()
  })

  it('does not report when `server/modules/` is empty', () => {
    const rootDir = createProject(['server/plugins/sentry.ts'])
    const report = spyReport()
    setupServerModules(createNuxt(rootDir), { rootDir, serverDir: join(rootDir, 'server') })
    expect(report).not.toHaveBeenCalled()
  })

  it('reports a file added to `server/modules/` during development once', async () => {
    const rootDir = createProject(['server/plugins/sentry.ts'])
    const report = spyReport()
    const nuxt = createNuxt(rootDir, { dev: true })
    setupServerModules(nuxt, { rootDir, serverDir: join(rootDir, 'server') })

    await nuxt.callHook('builder:watch', 'add', 'server/modules/late.ts')
    await nuxt.callHook('builder:watch', 'add', 'server/modules/late.ts')
    await nuxt.callHook('builder:watch', 'add', 'server/modules/late/helpers.ts')
    await nuxt.callHook('builder:watch', 'change', 'server/modules/other.ts')

    expect(report).toHaveBeenCalledTimes(1)
    expect(report).toHaveBeenCalledWith({ count: 1, files: '`server/modules/late.ts`' })
  })
})

describe('server modules in a nuxt build', () => {
  const moduleSource = (name: string) => `export default { setup (nitro) { (globalThis.__serverModules ||= []).push(${JSON.stringify(name)}) } }\n`

  async function withNitro (serverDir: string, nitro: NitroConfig, fn: (nitro: Nitro) => void) {
    let instance: Nitro | undefined
    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      ready: true,
      overrides: {
        serverDir,
        nitro,
        _nitroMajor: 3,
        hooks: { 'nitro:init' (_nitro) { instance = _nitro } },
      },
    })
    try {
      fn(instance!)
    } finally {
      await nuxt.close()
    }
  }

  it('installs modules listed in `nitro.modules` and not the files in `server/modules/`', async () => {
    const rootDir = createProject({
      'server/modules/scanned.ts': moduleSource('scanned'),
      'server/modules/nested/index.ts': moduleSource('nested'),
      'server/modules/listed.ts': moduleSource('listed'),
    })
    const report = spyReport()
    const installed: string[] = []
    vi.stubGlobal('__serverModules', installed)

    await withNitro(join(rootDir, 'server'), { modules: [join(rootDir, 'server/modules/listed.ts')] }, (nitro) => {
      expect(nitro.options.modules).toEqual([join(rootDir, 'server/modules/listed.ts')])
      expect(installed).toEqual(['listed'])
      expect(report).toHaveBeenCalledWith({ count: 2, files: [`\`${join(rootDir, 'server/modules/nested/index.ts')}\``, `\`${join(rootDir, 'server/modules/scanned.ts')}\``].join('\n  - ') })
    })
  })

  it('keeps scanning other files under `modules/`, such as a routes directory', async () => {
    const rootDir = createProject(['server/modules/routes/health.get.ts'])
    spyReport()

    await withNitro(join(rootDir, 'server'), { routesDir: 'modules/routes' }, (nitro) => {
      expect(nitro.scannedHandlers).toContainEqual(expect.objectContaining({ route: '/health', method: 'get', handler: join(rootDir, 'server/modules/routes/health.get.ts') }))
    })
  })
})
