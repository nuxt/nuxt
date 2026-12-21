import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildDiagnostics } from '@nuxt/kit/internal'
import { build, loadNuxt } from '../src/index.ts'

const missingPackages = vi.hoisted(() => new Set<string>())
const chokidarWatch = vi.hoisted(() => vi.fn())
const ensureDependencyInstalled = vi.hoisted(() => vi.fn((names: string | string[]) => {
  const missing = [names].flat().filter(name => missingPackages.has(name))
  return Promise.resolve(Array.isArray(names) ? (missing.length ? missing : true) : missing.length === 0)
}))

vi.mock('chokidar', () => ({ watch: chokidarWatch }))

vi.mock('@nuxt/kit', async (original) => {
  const mod = await original<typeof import('@nuxt/kit')>()
  return { ...mod, ensureDependencyInstalled }
})

beforeEach(() => {
  missingPackages.clear()
  chokidarWatch.mockClear()
  ensureDependencyInstalled.mockClear()
})

describe('optional peer dependencies', () => {
  it('warns and skips watching when chokidar is missing', async () => {
    missingPackages.add('chokidar')
    const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-chokidar-missing-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const warn = vi.spyOn(buildDiagnostics, 'NUXT_B1041').mockReturnValue({} as never)
    onTestFinished(() => warn.mockRestore())

    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        dev: true,
        _prepare: true,
        experimental: { watcher: 'chokidar' },
      },
    })
    onTestFinished(() => nuxt.close())

    await build(nuxt)

    expect(ensureDependencyInstalled).toHaveBeenCalledWith('chokidar', expect.objectContaining({ rootDir }))
    expect(warn).toHaveBeenCalledOnce()
    expect(chokidarWatch).not.toHaveBeenCalled()
  })
})
