import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { buildDiagnostics } from '@nuxt/kit/internal'
import { loadNuxt } from '../src/index.ts'

/** A project whose configured server builder is not installed. */
function builderlessProject () {
  const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-server-builder-'))
  onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
  writeFileSync(join(rootDir, 'package.json'), JSON.stringify({ name: 'builderless', private: true, type: 'module' }))
  writeFileSync(join(rootDir, 'nuxt.config.mjs'), 'export default { modulesDir: [] }')
  return rootDir
}

describe('a server builder that is not installed', () => {
  it('warns rather than failing a run that is preparing', async () => {
    const warn = vi.spyOn(buildDiagnostics, 'NUXT_B1018').mockImplementation(() => ({}) as never)
    const nuxt = await loadNuxt({
      cwd: builderlessProject(),
      ready: true,
      overrides: {
        _prepare: true,
        server: { builder: '@nuxt/nonexistent-server-builder' },
      },
    })
    try {
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ builder: '@nuxt/nonexistent-server-builder' }),
        { method: 'warn' },
      )
    } finally {
      warn.mockRestore()
      await nuxt.close()
    }
  })

  it('still fails a run that builds', async () => {
    const error = vi.spyOn(buildDiagnostics, 'NUXT_B1018').mockImplementation((params, options) => {
      if (options?.method === 'error') {
        return new Error('NUXT_B1018') as never
      }
      return { method: options?.method } as never
    })
    await expect(loadNuxt({
      cwd: builderlessProject(),
      ready: true,
      overrides: { server: { builder: '@nuxt/nonexistent-server-builder' } },
    })).rejects.toThrow('NUXT_B1018')
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ builder: '@nuxt/nonexistent-server-builder' }),
      { method: 'error' },
    )
    error.mockRestore()
  })
})
