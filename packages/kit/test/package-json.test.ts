import { describe, expect, it } from 'vitest'
import { join } from 'pathe'

import { resolvePackageJSON, tryGetPackageScope } from '../src/internal/package-json.ts'
import { withTempDir, writeFiles } from './utils.ts'

describe('resolvePackageJSON', () => {
  it('resolves the manifest of an installed package', () => {
    expect(resolvePackageJSON('nitro', { from: import.meta.url })).toMatch(/nitro[\\/]package\.json$/)
  })

  it('returns `undefined` for an unresolvable module id when `try` is set', () => {
    expect(resolvePackageJSON('@nuxt/definitely-not-installed', { from: import.meta.url, try: true })).toBeUndefined()
    expect(resolvePackageJSON('nitro', { from: '/nonexistent-root/index.js', try: true })).toBeUndefined()
  })

  it('throws for an unresolvable module id without `try`', () => {
    expect(() => resolvePackageJSON('@nuxt/definitely-not-installed', { from: import.meta.url })).toThrow()
  })
})

describe('tryGetPackageScope', () => {
  it('returns undefined for malformed package.json', () => withTempDir({
    'package.json': '{not json',
    'index.mjs': '',
  }, (dir) => {
    expect(tryGetPackageScope(join(dir, 'index.mjs'))).toBeUndefined()
    return Promise.resolve()
  }))

  it('re-reads package.json after an edit by default', async () => {
    await withTempDir({
      'package.json': { name: 'before' },
      'index.mjs': '',
    }, async (dir) => {
      const file = join(dir, 'index.mjs')
      expect(tryGetPackageScope(file)?.name).toBe('before')
      await writeFiles(dir, { 'package.json': { name: 'after' } })
      expect(tryGetPackageScope(file)?.name).toBe('after')
    })
  })
})
