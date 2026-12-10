import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join, normalize } from 'pathe'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { findWorkspaceDir } from 'pkg-types'
import { resolveServerVariant, writeTypes } from '@nuxt/kit'
import { buildDiagnostics } from '@nuxt/kit/internal'
import { resolveNuxtOptions } from '../src/config/index.ts'
import { resolveDefaultServerBuilder, resolveInstalledNitroRuntime } from '../src/config/resolve/server-builder.ts'
import { loadNuxt } from '../src/index.ts'
import pkg from '../package.json' with { type: 'json' }

/** Whether the packages a test project needs may only be resolved from that project. */
const nitroResolution = vi.hoisted(() => ({ projectOnly: false, uninstallable: new Set<string>() }))
/** The temporary directory every test project is created in, with native separators on Windows. */
const testProjectsDir = `${normalize(tmpdir())}/`
vi.mock('exsolve', async (original) => {
  const mod = await original<typeof import('exsolve')>()
  return {
    ...mod,
    // this workspace has the v2 builder and its runtime installed, so a test project only has
    // them when they resolve from that project rather than from Nuxt's own tree
    resolveModulePath: (id: string, options: { from?: string | URL | Array<string | URL> } = {}) => {
      if (!nitroResolution.projectOnly || !/^(?:@nuxt\/nitropack-server|nitro(?:pack)?)(?:$|\/)/.test(id)) {
        return mod.resolveModulePath(id, options as Parameters<typeof mod.resolveModulePath>[1])
      }
      const from = [options.from ?? []].flat().map((origin) => {
        return normalize(origin instanceof URL ? fileURLToPath(origin) : origin)
      }).filter(origin => origin.startsWith(testProjectsDir))
      return from.length ? mod.resolveModulePath(id, { ...options, from } as Parameters<typeof mod.resolveModulePath>[1]) : undefined
    },
  }
})

const ensureDependencyInstalled = vi.hoisted(() => vi.fn((_names: string | string[], _options?: unknown): Promise<boolean | string[]> => Promise.resolve(true)))
vi.mock('@nuxt/kit', async (original) => {
  const mod = await original<typeof import('@nuxt/kit')>()
  return { ...mod, ensureDependencyInstalled }
})

const repoRoot = await findWorkspaceDir()

beforeEach(() => {
  nitroResolution.projectOnly = false
  nitroResolution.uninstallable.clear()
  ensureDependencyInstalled.mockReset()
  ensureDependencyInstalled.mockImplementation((names) => {
    const stillMissing = [names].flat().filter(name => nitroResolution.uninstallable.has(name))
    return Promise.resolve(stillMissing.length ? stillMissing : true)
  })
})

function installPackage (nodeModulesDir: string, name: string) {
  const dir = join(nodeModulesDir, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: name === 'nitro' ? '3.0.261103-rc' : '2.14.0', main: './index.mjs' }))
  writeFileSync(join(dir, 'index.mjs'), 'export default {}\n')
}

function requestedPackages (): string[] {
  return ensureDependencyInstalled.mock.calls.flatMap(([names]) => [names].flat()).filter(name => name !== 'vue')
}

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

  it('accepts a Nitro package declared by the package containing rootDir', () => {
    const { rootDir } = createProject({ declared: ['nitropack'] })
    const nested = join(rootDir, 'frontend')
    mkdirSync(nested, { recursive: true })
    expect(resolveInstalledNitroRuntime({ rootDir: nested, workspaceDir: nested })).toBe('nitropack')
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

describe('selecting the server builder', () => {
  it('selects the Nitro v3 server builder when only `nitro` is installed', async () => {
    const nuxt = await loadNuxt({ cwd: createProject({ declared: ['nitro'] }).rootDir, ready: false })
    onTestFinished(() => nuxt.close())
    expect(nuxt.options.server.builder).toBe('@nuxt/nitro-server')
    expect(requestedPackages()).toHaveLength(0)
  })

  it('selects the Nitro v2 server builder when `nitropack` and the builder are installed', async () => {
    const nuxt = await loadNuxt({ cwd: createProject({ declared: ['nitropack', '@nuxt/nitropack-server'] }).rootDir, ready: false })
    onTestFinished(() => nuxt.close())
    expect(nuxt.options.server.builder).toBe('@nuxt/nitropack-server')
    expect(requestedPackages()).toHaveLength(0)
  })

  it('does not ask for Nitro when neither is installed but the project configures the Vite server builder', async () => {
    const nuxt = await loadNuxt({ cwd: createProject().rootDir, overrides: { server: { builder: '@nuxt/vite-server' } }, ready: false })
    onTestFinished(() => nuxt.close())
    expect(nuxt.options.server.builder).toBe('@nuxt/vite-server')
    expect(requestedPackages()).toHaveLength(0)
  })

  it('keeps this workspace building with the default server builder', async () => {
    const nuxt = await loadNuxt({ cwd: repoRoot, ready: false })
    onTestFinished(() => nuxt.close())
    expect(nuxt.options.server.builder).toBe('@nuxt/nitro-server')
    expect(requestedPackages()).toHaveLength(0)
  })

  it('checks the installed Nitro version against the range Nuxt declares', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1023').mockImplementation(() => ({}) as never)
    const declared = pkg.peerDependencies.nitro
    pkg.peerDependencies.nitro = '^4.0.0'

    try {
      const nuxt = await loadNuxt({ cwd: repoRoot, ready: false })
      onTestFinished(() => nuxt.close())
      await nuxt.ready()

      expect(report).toHaveBeenCalledWith(expect.objectContaining({ name: 'nitro', range: '^4.0.0' }))
    } finally {
      pkg.peerDependencies.nitro = declared
      report.mockRestore()
    }
  })
})

describe('a project with no Nitro runtime installed', () => {
  it('asks to install `nitro`', async () => {
    const nuxt = await loadNuxt({ cwd: createProject().rootDir, ready: false })
    onTestFinished(() => nuxt.close())

    expect(ensureDependencyInstalled).toHaveBeenCalledWith(['nitro'], expect.objectContaining({ dev: false }))
    expect(nuxt.options.server.builder).toBe('@nuxt/nitro-server')
  })

  it('fails with the install command when it cannot be installed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    nitroResolution.uninstallable.add('nitro')

    await expect(loadNuxt({ cwd: createProject().rootDir, ready: false })).rejects.toMatchObject({
      name: 'NUXT_B1036',
      message: 'The `@nuxt/nitro-server` server builder needs `nitro`, which is not installed.',
      fix: 'Run `npm i nitro` to install it, or `npm i nitropack` to build with the other Nitro major.',
    })
  })
})

describe('a project that installs `nitropack` without its server builder', () => {
  it('asks to install `@nuxt/nitropack-server`', async () => {
    const nuxt = await loadNuxt({ cwd: createProject({ declared: ['nitropack'] }).rootDir, ready: false })
    onTestFinished(() => nuxt.close())

    expect(ensureDependencyInstalled).toHaveBeenCalledWith(['@nuxt/nitropack-server'], expect.objectContaining({ dev: false }))
    expect(nuxt.options.server.builder).toBe('@nuxt/nitropack-server')
  })

  it('fails with the install command when the builder cannot be installed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    nitroResolution.uninstallable.add('@nuxt/nitropack-server')

    await expect(loadNuxt({ cwd: createProject({ declared: ['nitropack'] }).rootDir, ready: false })).rejects.toMatchObject({
      name: 'NUXT_B1037',
      message: 'The `@nuxt/nitropack-server` server builder is not installed, and `nitropack` selects it.',
      fix: 'Run `npm i @nuxt/nitropack-server` to install it, or remove `nitropack` to build with Nitro v3.',
    })
  })

  it('asks for both packages when `server.builder` is set without either installed', async () => {
    const nuxt = await loadNuxt({ cwd: createProject().rootDir, overrides: { server: { builder: '@nuxt/nitropack-server' } }, ready: false })
    onTestFinished(() => nuxt.close())

    expect(ensureDependencyInstalled).toHaveBeenCalledWith(['@nuxt/nitropack-server', 'nitropack'], expect.objectContaining({ dev: false }))
  })

  it('fails with the builder install command when `server.builder` is set without either installed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    nitroResolution.uninstallable.add('@nuxt/nitropack-server').add('nitropack')

    await expect(loadNuxt({ cwd: createProject().rootDir, overrides: { server: { builder: '@nuxt/nitropack-server' } }, ready: false })).rejects.toMatchObject({
      name: 'NUXT_B1037',
      message: 'The `@nuxt/nitropack-server` server builder is not installed, and `nitropack` selects it.',
    })
  })

  it('fails with the runtime install command when only the runtime cannot be installed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    nitroResolution.uninstallable.add('nitropack')

    await expect(loadNuxt({ cwd: createProject().rootDir, overrides: { server: { builder: '@nuxt/nitropack-server' } }, ready: false })).rejects.toMatchObject({
      name: 'NUXT_B1036',
      message: 'The `@nuxt/nitropack-server` server builder needs `nitropack`, which is not installed.',
      fix: 'Run `npm i nitropack` to install it, or change `server.builder` in your `nuxt.config`.',
    })
  })

  it('does not offer the other Nitro major when `server.builder` is configured', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    nitroResolution.uninstallable.add('nitropack')

    await expect(loadNuxt({
      cwd: createProject({ declared: ['@nuxt/nitropack-server'] }).rootDir,
      overrides: { server: { builder: '@nuxt/nitropack-server' } },
      ready: false,
    })).rejects.toMatchObject({
      name: 'NUXT_B1036',
      fix: 'Run `npm i nitropack` to install it, or change `server.builder` in your `nuxt.config`.',
    })
  })
})

describe('preparing without the Nitro runtime installed', () => {
  it('warns with the install command instead of failing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1036')
    onTestFinished(() => {
      warn.mockRestore()
      error.mockRestore()
      report.mockRestore()
    })

    const nuxt = await loadNuxt({ cwd: createProject().rootDir, ready: true, overrides: { _prepare: true } })
    onTestFinished(() => nuxt.close())
    await writeTypes(nuxt)

    expect(report).toHaveBeenCalledWith({
      builder: '@nuxt/nitro-server',
      runtime: 'nitro',
      installCommand: 'npm i nitro',
      alternative: 'npm i nitropack',
    }, { method: 'warn' })
    expect(warn.mock.calls.flat().join('\n')).toContain('[NUXT_B1036]')
    expect(error).not.toHaveBeenCalled()
    expect(nuxt._serverBuilder).toBeUndefined()
    expect(readFileSync(join(nuxt.options.buildDir, 'nuxt.d.ts'), 'utf8')).not.toContain('nitro-server')
    expect(readFileSync(join(nuxt.options.buildDir, 'nuxt.node.d.ts'), 'utf8')).not.toContain('nitro-server')
    expect(readFileSync(join(nuxt.options.buildDir, 'nuxt.shared.d.ts'), 'utf8')).not.toContain('nitro-server')
    expect(requestedPackages()).toHaveLength(0)
  })

  it('warns with the builder install command when `nitropack` selects a builder that is missing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1037')
    onTestFinished(() => {
      warn.mockRestore()
      error.mockRestore()
      report.mockRestore()
    })

    let variant: string | undefined
    const nuxt = await loadNuxt({
      cwd: createProject({ declared: ['nitropack'] }).rootDir,
      ready: true,
      overrides: {
        _prepare: true,
        modules: [() => {
          variant = resolveServerVariant({ nitro2: 'v2', nitro3: 'v3' })
        }],
      },
    })
    onTestFinished(() => nuxt.close())
    await writeTypes(nuxt)

    expect(report).toHaveBeenCalledWith({
      builder: '@nuxt/nitropack-server',
      runtime: 'nitropack',
      installCommand: 'npm i @nuxt/nitropack-server',
    }, { method: 'warn' })
    const warnings = warn.mock.calls.flat().join('\n')
    expect(warnings).toContain('[NUXT_B1037]')
    expect(warnings).not.toContain('[NUXT_B8024]')
    expect(error).not.toHaveBeenCalled()
    expect(variant).toBe('v2')
    expect(nuxt._serverBuilder).toBeUndefined()
    expect(readFileSync(join(nuxt.options.buildDir, 'nuxt.d.ts'), 'utf8')).not.toContain('@nuxt/nitropack-server')
    expect(readFileSync(join(nuxt.options.buildDir, 'nuxt.node.d.ts'), 'utf8')).not.toContain('@nuxt/nitropack-server')
    expect(requestedPackages()).toHaveLength(0)
  })

  it('still fails when the command that needs the server loads the same project', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const report = vi.spyOn(buildDiagnostics, 'NUXT_B1036')
    onTestFinished(() => {
      warn.mockRestore()
      error.mockRestore()
      report.mockRestore()
    })
    const { rootDir } = createProject()
    nitroResolution.uninstallable.add('nitro')

    const prepared = await loadNuxt({ cwd: rootDir, ready: true, overrides: { _prepare: true } })
    onTestFinished(() => prepared.close())
    await writeTypes(prepared)
    await prepared.close()
    expect(warn.mock.calls.flat().join('\n')).toContain('[NUXT_B1036]')
    expect(requestedPackages()).toHaveLength(0)

    await expect(loadNuxt({ cwd: rootDir, ready: false, overrides: { _prepare: false } })).rejects.toMatchObject({ name: 'NUXT_B1036' })
    expect(report).toHaveBeenLastCalledWith(expect.anything(), { method: 'error' })
  })
})

describe('preparing with the Nitro runtime installed', () => {
  it('loads the server builder as a build does', async () => {
    const b1036 = vi.spyOn(buildDiagnostics, 'NUXT_B1036')
    const b1037 = vi.spyOn(buildDiagnostics, 'NUXT_B1037')
    onTestFinished(() => {
      b1036.mockRestore()
      b1037.mockRestore()
    })
    const buildDir = mkdtempSync(join(tmpdir(), 'nuxt-nitro-runtime-prepare-'))
    onTestFinished(() => rmSync(buildDir, { recursive: true, force: true }))

    const nuxt = await loadNuxt({ cwd: repoRoot, ready: true, overrides: { _prepare: true, buildDir, typesDir: buildDir } })
    onTestFinished(() => nuxt.close())
    await writeTypes(nuxt)

    expect(nuxt._serverBuilder?.name).toBe('@nuxt/nitro-server')
    for (const file of ['nuxt.d.ts', 'nuxt.node.d.ts', 'nuxt.shared.d.ts']) {
      expect(readFileSync(join(buildDir, file), 'utf8')).toContain('nitro-server')
    }
    expect(b1036).not.toHaveBeenCalled()
    expect(b1037).not.toHaveBeenCalled()
    expect(requestedPackages()).toHaveLength(0)
  })
})
