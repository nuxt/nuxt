import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { findWorkspaceDir } from 'pkg-types'
import { resolveNuxtOptions } from '../src/config/index.ts'
import { resolveDefaultServerBuilder, resolveInstalledNitroRuntime } from '../src/config/resolve/server-builder.ts'
import { loadNuxt } from '../src/index.ts'

/** Whether runtime packages may only be resolved from the project a test created. */
const nitroResolution = vi.hoisted(() => ({ projectOnly: false }))
vi.mock('exsolve', async (original) => {
  const mod = await original<typeof import('exsolve')>()
  return {
    ...mod,
    // this workspace has both runtimes installed, so a test project only has one when it
    // resolves from that project rather than from Nuxt's own tree
    resolveModulePath: (id: string, options: { from?: string | URL | Array<string | URL> } = {}) => {
      if (!nitroResolution.projectOnly || !/^nitro(?:pack)?(?:$|\/)/.test(id)) {
        return mod.resolveModulePath(id, options as Parameters<typeof mod.resolveModulePath>[1])
      }
      const from = [options.from ?? []].flat().filter((origin) => {
        return (origin instanceof URL ? origin.pathname : origin).startsWith(tmpdir())
      })
      return from.length ? mod.resolveModulePath(id, { ...options, from } as Parameters<typeof mod.resolveModulePath>[1]) : undefined
    },
  }
})

const ensureDependencyInstalled = vi.hoisted(() => vi.fn((_name: string, _options?: unknown) => Promise.resolve(true)))
vi.mock('@nuxt/kit', async (original) => {
  const mod = await original<typeof import('@nuxt/kit')>()
  return { ...mod, ensureDependencyInstalled }
})

const repoRoot = await findWorkspaceDir()

beforeEach(() => {
  nitroResolution.projectOnly = false
  ensureDependencyInstalled.mockReset()
  ensureDependencyInstalled.mockImplementation(() => Promise.resolve(true))
})

function installPackage (nodeModulesDir: string, name: string) {
  const dir = join(nodeModulesDir, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: name === 'nitro' ? '3.0.261103-rc' : '2.14.0', main: './index.mjs' }))
  writeFileSync(join(dir, 'index.mjs'), 'export default {}\n')
}

/**
 * A project directory in the OS temp dir. `declared` packages are installed and declared,
 * `missing` ones are only declared, and `hoisted` ones are only installed in a parent
 * `node_modules`, as npm, yarn and pnpm `shamefully-hoist` leave a transitive dependency.
 */
function createProject ({ declared = [], missing = [], hoisted = [] }: { declared?: string[], missing?: string[], hoisted?: string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nuxt-nitro-runtime-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  nitroResolution.projectOnly = true
  const rootDir = join(dir, 'app')
  mkdirSync(rootDir, { recursive: true })
  writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ name: 'app', private: true, dependencies: Object.fromEntries([...declared, ...missing].map(name => [name, '*'])) }))
  for (const name of declared) {
    installPackage(join(rootDir, 'node_modules'), name)
  }
  for (const name of hoisted) {
    installPackage(join(dir, 'node_modules'), name)
  }
  return { rootDir, workspaceDir: rootDir }
}

describe('resolving the installed Nitro runtime', () => {
  it.each([
    [[], undefined],
    [['nitro'], 'nitro'],
    [['nitropack'], 'nitropack'],
    [['nitro', 'nitropack'], 'nitro'],
  ] as const)('reports %o as %s', (declared, expected) => {
    expect(resolveInstalledNitroRuntime(createProject({ declared: [...declared] }))).toBe(expected)
  })

  it('ignores a Nitro package that is only hoisted from another module\'s dependencies', () => {
    const project = createProject({ hoisted: ['nitropack'] })
    expect(resolveInstalledNitroRuntime(project)).toBeUndefined()
    expect(resolveDefaultServerBuilder(project)).toBe('@nuxt/nitro-server')
  })

  it('ignores a Nitro package that is declared but not installed', () => {
    expect(resolveInstalledNitroRuntime(createProject({ missing: ['nitropack'] }))).toBeUndefined()
  })

  it('picks the builder of the installed Nitro major', () => {
    expect(resolveDefaultServerBuilder(createProject({ declared: ['nitro'] }))).toBe('@nuxt/nitro-server')
    expect(resolveDefaultServerBuilder(createProject({ declared: ['nitropack'] }))).toBe('@nuxt/nitropack-server')
  })

  it('accepts a Nitro package declared by the workspace root', () => {
    const { rootDir } = createProject()
    const workspaceDir = join(rootDir, '..')
    writeFileSync(join(workspaceDir, 'package.json'), JSON.stringify({ name: 'workspace', devDependencies: { nitropack: '*' } }))
    installPackage(join(workspaceDir, 'node_modules'), 'nitropack')
    expect(resolveInstalledNitroRuntime({ rootDir, workspaceDir })).toBe('nitropack')
  })
})

describe('resolving `server.builder`', () => {
  it('selects the builder of the installed Nitro major', () => {
    expect(resolveNuxtOptions(createProject({ declared: ['nitropack'] })).server.builder).toBe('@nuxt/nitropack-server')
    expect(resolveNuxtOptions(createProject({ declared: ['nitro'] })).server.builder).toBe('@nuxt/nitro-server')
  })

  it('defaults to Nitro v3 when both are installed', () => {
    expect(resolveNuxtOptions(createProject({ declared: ['nitro', 'nitropack'] })).server.builder).toBe('@nuxt/nitro-server')
  })

  it('defaults to Nitro v3 when neither is installed', () => {
    expect(resolveNuxtOptions(createProject()).server.builder).toBe('@nuxt/nitro-server')
  })

  it('keeps a configured server builder', () => {
    expect(resolveNuxtOptions({ ...createProject({ declared: ['nitropack'] }), server: { builder: '@nuxt/vite-server' } }).server.builder).toBe('@nuxt/vite-server')
    expect(resolveNuxtOptions({ ...createProject({ declared: ['nitropack'] }), server: { builder: 'vite' } }).server.builder).toBe('@nuxt/vite-server')
  })
})

describe('loading a project with the Nitro runtime installed', () => {
  it('selects the Nitro v2 server builder when only `nitropack` is installed', async () => {
    const nuxt = await loadNuxt({ cwd: createProject({ declared: ['nitropack'] }).rootDir, ready: false })
    onTestFinished(() => nuxt.close())
    expect(nuxt.options.server.builder).toBe('@nuxt/nitropack-server')
    expect(ensureDependencyInstalled).not.toHaveBeenCalledWith('nitropack', expect.anything())
  })

  it('selects the Nitro v3 server builder when only `nitro` is installed', async () => {
    const nuxt = await loadNuxt({ cwd: createProject({ declared: ['nitro'] }).rootDir, ready: false })
    onTestFinished(() => nuxt.close())
    expect(nuxt.options.server.builder).toBe('@nuxt/nitro-server')
    expect(ensureDependencyInstalled).not.toHaveBeenCalledWith('nitro', expect.anything())
  })

  it('does not ask for Nitro when neither is installed but the project configures the Vite server builder', async () => {
    const nuxt = await loadNuxt({ cwd: createProject().rootDir, overrides: { server: { builder: '@nuxt/vite-server' } }, ready: false })
    onTestFinished(() => nuxt.close())
    expect(nuxt.options.server.builder).toBe('@nuxt/vite-server')
    expect(ensureDependencyInstalled).not.toHaveBeenCalledWith('nitro', expect.anything())
  })
})

describe('a project with a Nitro runtime installed', () => {
  it('does not ask to install it', async () => {
    const nuxt = await loadNuxt({ cwd: createProject({ declared: ['nitro'] }).rootDir, ready: false })
    onTestFinished(() => nuxt.close())
    expect(ensureDependencyInstalled).not.toHaveBeenCalledWith('nitro', expect.anything())
  })

  it('keeps this workspace building with the default server builder', async () => {
    const nuxt = await loadNuxt({ cwd: repoRoot, ready: false })
    onTestFinished(() => nuxt.close())
    expect(nuxt.options.server.builder).toBe('@nuxt/nitro-server')
    expect(ensureDependencyInstalled).not.toHaveBeenCalledWith('nitro', expect.anything())
  })
})

describe('a project with no Nitro runtime installed', () => {
  it('asks to install `nitro`', async () => {
    const nuxt = await loadNuxt({ cwd: createProject().rootDir, ready: false })
    onTestFinished(() => nuxt.close())

    expect(ensureDependencyInstalled).toHaveBeenCalledWith('nitro', expect.objectContaining({ dev: true }))
    expect(nuxt.options.server.builder).toBe('@nuxt/nitro-server')
  })

  it('fails with the install command when it cannot be installed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    ensureDependencyInstalled.mockImplementation(name => Promise.resolve(name !== 'nitro'))

    await expect(loadNuxt({ cwd: createProject().rootDir, ready: false })).rejects.toMatchObject({
      name: 'NUXT_B1036',
      message: 'The `@nuxt/nitro-server` server builder needs `nitro`, which is not installed.',
      fix: 'Run `npm i -D nitro` to install it, or `npm i -D nitropack` to build with the other Nitro major.',
    })
  })
})
