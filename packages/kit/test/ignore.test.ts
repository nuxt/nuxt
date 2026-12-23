import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import ignore from 'ignore'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { Nuxt, NuxtConfig } from '@nuxt/schema'
import { resolveNuxtOptions } from '../../nuxt/src/config/index.ts'
import { isIgnored, resolveGroupSyntax, resolveIgnorePatterns } from '../src/ignore.ts'
import { createIsScanIgnored, getScanIgnorePatterns, markDeclarationImportsAsTypes } from '../src/internal/scan-ignore.ts'
import * as context from '../src/context.ts'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('isIgnored', () => {
  it('should populate _ignore', () => {
    const mockNuxt = { options: { ignore: ['my-dir'], _layers: [] } as NuxtConfig } as unknown as Nuxt
    vi.spyOn(context, 'tryUseNuxt').mockReturnValue(mockNuxt)

    expect(isIgnored('my-dir/my-file.ts')).toBe(true)
    expect(resolveIgnorePatterns()?.includes('my-dir')).toBe(true)
  })

  it('should ignore the local state of deploy target tooling by default', () => {
    const { ignore } = resolveNuxtOptions({})
    const mockNuxt = { options: { ignore, _layers: [] } as unknown as NuxtConfig } as unknown as Nuxt
    vi.spyOn(context, 'tryUseNuxt').mockReturnValue(mockNuxt)

    expect(isIgnored('.wrangler/state/v3/cache/miniflare-CacheObject/db.sqlite-wal')).toBe(true)
  })

  it('should match the root of a nested layer against the parent layer patterns', () => {
    const mockNuxt = {
      options: {
        rootDir: '/project',
        srcDir: '/project',
        alias: {},
        ignore: ['layers/private'],
        _layers: [
          { cwd: '/project', config: { rootDir: '/project', srcDir: '/project' } },
          { cwd: '/project/layers/private', config: { rootDir: '/project/layers/private', srcDir: '/project/layers/private' } },
        ],
      },
    } as unknown as Nuxt
    vi.spyOn(context, 'tryUseNuxt').mockReturnValue(mockNuxt)

    expect(isIgnored('/project/layers/private')).toBe(true)
  })
})

describe('resolveIgnorePatterns', () => {
  it('resolves leading-slash patterns relative to rootDir rather than filesystem root', () => {
    const mockNuxt = {
      options: {
        rootDir: '/a/b/c/project',
        ignore: ['/vendor', '!/vendor', '/server/secret.ts', '!/server/keep.ts', '/**/vendor', '!/**/vendor', 'vendor', '.nuxt', '**/foo', '!**/bar', '*.log', '/*.js'],
      } as NuxtConfig,
    } as unknown as Nuxt
    vi.spyOn(context, 'tryUseNuxt').mockReturnValue(mockNuxt)

    expect(resolveIgnorePatterns('/a/b/c/project/server')).toStrictEqual([
      '../vendor',
      '!../vendor',
      'secret.ts',
      '!keep.ts',
      '**/vendor',
      '!**/vendor',
      '../vendor',
      '../.nuxt',
      '**/foo',
      '!**/bar',
      '*.log',
      '../*.js',
    ])

    expect(resolveIgnorePatterns('/a/b/c/project')).toStrictEqual([
      'vendor',
      '!vendor',
      'server/secret.ts',
      '!server/keep.ts',
      '**/vendor',
      '!**/vendor',
      'vendor',
      '.nuxt',
      '**/foo',
      '!**/bar',
      '*.log',
      '*.js',
    ])

    expect(resolveIgnorePatterns('/a/b/c/api')).toContain('../project/**/vendor')
    expect(resolveIgnorePatterns('/a/b/c/api')).not.toContain('**/vendor')
  })
})

describe('resolveGroupSyntax', () => {
  it('should resolve single group syntax', () => {
    expect(resolveGroupSyntax('**/*.{spec}.{js,ts}')).toStrictEqual([
      '**/*.spec.js',
      '**/*.spec.ts',
    ])
  })

  it('should resolve multi-group syntax', () => {
    expect(resolveGroupSyntax('**/*.{spec,test}.{js,ts}')).toStrictEqual([
      '**/*.spec.js',
      '**/*.spec.ts',
      '**/*.test.js',
      '**/*.test.ts',
    ])
  })

  it('should do nothing with normal globs', () => {
    expect(resolveGroupSyntax('**/*.spec.js')).toStrictEqual([
      '**/*.spec.js',
    ])
  })
})

describe('createIsScanIgnored', () => {
  function createMockNuxt (rootDir: string, overrides: Record<string, unknown> = {}): Nuxt {
    const resolved = resolveNuxtOptions({ rootDir, ...overrides })
    return {
      options: {
        ...resolved,
        _layers: [{ cwd: rootDir, config: { rootDir, srcDir: rootDir } }],
      },
    } as unknown as Nuxt
  }

  it('admits declaration files outside Nuxt async context while preserving explicit ignore rules', () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-scan-ignore-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    writeFileSync(join(rootDir, '.nuxtignore'), 'shared/types/private.d.ts\n')

    const nuxt = createMockNuxt(rootDir)
    const isScanIgnored = createIsScanIgnored(nuxt)

    expect(isScanIgnored(join(rootDir, 'shared/types/index.d.ts'))).toBe(false)
    expect(isScanIgnored(join(rootDir, 'shared/types/module.d.mts'))).toBe(false)
    expect(isScanIgnored(join(rootDir, 'shared/types/common.d.cts'))).toBe(false)
    expect(isScanIgnored(join(rootDir, 'shared/types/private.d.ts'))).toBe(true)
    expect(isScanIgnored(join(rootDir, 'shared/types/comp.d.vue.ts'))).toBe(true)
    expect(isScanIgnored(join(rootDir, 'shared/types/index.test.ts'))).toBe(true)
  })

  it('refreshes declaration ignore rules when nuxt._ignore is re-initialised after modules run', () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-scan-ignore-refresh-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))

    const nuxt = createMockNuxt(rootDir)
    const isScanIgnored = createIsScanIgnored(nuxt)
    const target = join(rootDir, 'shared/types/module-ignored.d.ts')

    expect(isScanIgnored(target)).toBe(false)

    nuxt.options.ignore.push('shared/types/module-ignored.d.ts')
    nuxt._ignore = ignore(nuxt.options.ignoreOptions).add(nuxt.options.ignore.flatMap(resolveGroupSyntax))

    expect(isScanIgnored(target)).toBe(true)
  })

  it('preserves explicit grouped or single declaration ignore rules from user config', () => {
    const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-scan-ignore-user-'))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))

    const withGrouped = createMockNuxt(rootDir, { ignore: ['**/*.d.{cts,mts,ts}'] })
    expect(createIsScanIgnored(withGrouped)(join(rootDir, 'shared/types/index.d.ts'))).toBe(true)
    expect(createIsScanIgnored(withGrouped)(join(rootDir, 'shared/types/module.d.mts'))).toBe(true)
    expect(getScanIgnorePatterns(withGrouped)).toContain('**/*.d.{cts,mts,ts}')

    const withoutDefault = createMockNuxt(rootDir)
    withoutDefault.options.ignore = ['**/*.d.ts']
    expect(createIsScanIgnored(withoutDefault)(join(rootDir, 'shared/types/index.d.ts'))).toBe(true)
  })
})

describe('markDeclarationImportsAsTypes', () => {
  it('marks declaration exports as types, normalises default aliases, and deduplicates against runtime siblings', () => {
    const result = markDeclarationImportsAsTypes([
      { name: 'default', as: 'indexD', from: '/project/shared/types/index.d.ts' },
      { name: 'default', as: 'userProfileD', from: '/project/shared/types/user-profile.d.mts' },
      { name: 'default', as: 'siblingD', from: '/project/shared/types/sibling.d.ts' },
      { name: 'default', as: 'sibling', from: '/project/shared/types/sibling.js' },
      { name: 'SharedType', as: 'SharedType', from: '/project/shared/types/index.d.ts', type: true },
    ])

    expect(result).toStrictEqual([
      { name: 'default', as: 'types', from: '/project/shared/types/index.d.ts', type: true },
      { name: 'default', as: 'userProfile', from: '/project/shared/types/user-profile.d.mts', type: true },
      { name: 'default', as: 'sibling', from: '/project/shared/types/sibling.js' },
      { name: 'SharedType', as: 'SharedType', from: '/project/shared/types/index.d.ts', type: true },
    ])
  })
})
