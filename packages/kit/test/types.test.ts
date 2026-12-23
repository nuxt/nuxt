import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import { describe, expect, it } from 'vitest'
import { packageName, resolveDeclarationPath, resolveTypePaths } from '../src/types.ts'
import { renderTypeReExports } from '../src/internal/type-reexports.ts'
import { resolveTypeImportSpecifier } from '../src/internal/type-specifier.ts'

const fixtureDir = fileURLToPath(new URL('./types-fixture', import.meta.url))

describe('packageName', () => {
  it('returns the package name for bare and subpath specifiers', () => {
    expect(packageName('vue')).toBe('vue')
    expect(packageName('vue/compiler-sfc')).toBe('vue')
    expect(packageName('vue-router/auto-routes')).toBe('vue-router')
  })

  it('keeps the scope for scoped specifiers', () => {
    expect(packageName('@vue/runtime-core')).toBe('@vue/runtime-core')
    expect(packageName('@vue/runtime-core/dist/runtime-core')).toBe('@vue/runtime-core')
  })
})

describe('resolveDeclarationPath', () => {
  it('strips extensions in TypeScript\'s extensionless retry list', async () => {
    expect(await resolveDeclarationPath(`${fixtureDir}/util.ts`)).toBe(`${fixtureDir}/util`)
    expect(await resolveDeclarationPath(`${fixtureDir}/runtime.d.ts`)).toBe(`${fixtureDir}/runtime`)
  })

  it('preserves `.d.mts` / `.d.cts` declarations', async () => {
    expect(await resolveDeclarationPath(`${fixtureDir}/h3.d.mts`)).toBe(`${fixtureDir}/h3.d.mts`)
    expect(await resolveDeclarationPath(`${fixtureDir}/h3.d.cts`)).toBe(`${fixtureDir}/h3.d.cts`)
  })

  it('rewrites a runtime path to its declaration sibling when one exists', async () => {
    // `h3-runtime.mjs` has an adjacent `h3-runtime.d.mts`
    expect(await resolveDeclarationPath(`${fixtureDir}/h3-runtime.mjs`)).toBe(`${fixtureDir}/h3-runtime.d.mts`)
    // `runtime.mjs` has an adjacent `runtime.d.ts`, which TypeScript finds extensionless
    expect(await resolveDeclarationPath(`${fixtureDir}/runtime.mjs`)).toBe(`${fixtureDir}/runtime`)
  })

  it('returns the runtime path unchanged when no declaration sibling exists', async () => {
    expect(await resolveDeclarationPath(`${fixtureDir}/cache.mjs`)).toBe(`${fixtureDir}/cache.mjs`)
  })
})

describe('resolveTypeImportSpecifier', () => {
  it('does not throw for a path beneath a file', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-type-specifier-')))
    writeFileSync(join(root, 'blocker'), '')

    expect(resolveTypeImportSpecifier(join(root, 'blocker', 'foo.vue'), root)).toBe('./blocker/foo.vue')
  })

  it('strips a configured custom extension so a sibling declaration is found', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-type-specifier-')))
    writeFileSync(join(root, 'foo.md'), '')
    writeFileSync(join(root, 'foo.d.ts'), '')
    writeFileSync(join(root, 'bar.mjs'), '')
    writeFileSync(join(root, 'bar.d.mts'), '')

    expect(resolveTypeImportSpecifier(join(root, 'foo.md'), root)).toBe('./foo.md')
    expect(resolveTypeImportSpecifier(join(root, 'foo.md'), root, { extensions: ['.md'] })).toBe('./foo')
    expect(resolveTypeImportSpecifier(join(root, 'foo.md'), root, { extensions: ['md'] })).toBe('./foo')
    expect(resolveTypeImportSpecifier(join(root, 'bar.mjs'), root, { extensions: ['.md', '.mjs'] })).toBe('./bar.mjs')
  })

  it('selects the declaration sibling of an explicit `.mts` or `.cts` source', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-type-specifier-')))
    writeFileSync(join(root, 'foo.mts'), '')
    writeFileSync(join(root, 'foo.d.ts'), '')
    writeFileSync(join(root, 'bar.cts'), '')
    writeFileSync(join(root, 'bar.d.cts'), '')
    writeFileSync(join(root, 'qux.mts'), '')
    writeFileSync(join(root, 'qux.d.mts'), '')
    writeFileSync(join(root, 'baz.mts'), '')

    expect(resolveTypeImportSpecifier(join(root, 'foo.mts'), root)).toBe('./foo')
    expect(resolveTypeImportSpecifier(join(root, 'bar.cts'), root)).toBe('./bar.cjs')
    expect(resolveTypeImportSpecifier(join(root, 'qux.mts'), root)).toBe('./qux.mjs')
    expect(resolveTypeImportSpecifier(join(root, 'baz.mts'), root)).toBe('./baz.mts')
  })
})

describe('resolveTypeImportSpecifier for declarations', () => {
  it.each([
    ['ts', 'js'],
    ['mts', 'mjs'],
    ['cts', 'cjs'],
  ])('names a `.d.%s` file rather than the source next to it', (ext, runtimeExt) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-type-specifier-')))
    writeFileSync(join(root, `alone.d.${ext}`), '')
    writeFileSync(join(root, `both.d.${ext}`), '')
    writeFileSync(join(root, `both.${ext}`), '')

    expect(resolveTypeImportSpecifier(join(root, `alone.d.${ext}`), root)).toBe(`./alone.${runtimeExt}`)
    expect(resolveTypeImportSpecifier(join(root, `both.d.${ext}`), root)).toBe(`./both.d.${runtimeExt}`)
  })
})

describe('renderTypeReExports', () => {
  it('quotes export names that are not identifiers', () => {
    expect(renderTypeReExports([
      { name: 'foo-bar', as: 'fooBar', from: 'pkg' },
      { name: '$état', from: 'pkg' },
      { name: 'default', as: 'pkg', from: 'pkg', type: true },
    ], i => i.from)).toBe('export { "foo-bar" as fooBar, $état, type default as pkg } from \'pkg\';')
  })
})

describe('resolveTypePaths', () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kit-type-paths-')))
  const dir = join(root, 'node_modules')

  function createPackage (name: string, files: Record<string, string>, pkg: Record<string, unknown>) {
    const pkgDir = join(dir, name)
    for (const [file, contents] of Object.entries(files)) {
      const filePath = join(pkgDir, file)
      mkdirSync(join(filePath, '..'), { recursive: true })
      writeFileSync(filePath, contents)
    }
    mkdirSync(pkgDir, { recursive: true })
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name, ...pkg }))
    return pkgDir
  }

  it('resolves a bare package to its root so TypeScript follows its own `exports` / `types`', async () => {
    // a package whose `.` export condition resolves to a different file than its `types`
    // field (e.g. `nitro`): resolving to the root lets TypeScript pick the canonical entry
    const pkgDir = createPackage('typed-pkg', {
      'dist/runtime.mjs': 'export const useThing = () => true\n',
      'dist/runtime.d.mts': 'export declare const useThing: () => boolean\n',
      'lib/index.d.mts': 'export declare const useThing: () => boolean\n',
    }, {
      type: 'module',
      types: './lib/index.d.mts',
      exports: {
        '.': './dist/runtime.mjs',
      },
    })

    const results = await resolveTypePaths(['typed-pkg'], [dir])
    expect(results).toEqual([['typed-pkg', pkgDir]])
  })

  it('resolves a bare package to its root when the entry has no declaration', async () => {
    // mirrors `vue`, whose runtime entry has no sibling declaration and whose
    // `exports` map has no entry for the resolved file, so the type only resolves
    // through the package root
    const pkgDir = createPackage('untyped-root-pkg', {
      'index.mjs': 'export const useThing = () => true\n',
    }, {
      type: 'module',
      exports: {
        '.': {
          import: './index.mjs',
        },
      },
    })

    const results = await resolveTypePaths(['untyped-root-pkg'], [dir])
    expect(results).toEqual([['untyped-root-pkg', pkgDir]])
  })

  it('resolves a subpath export to its declaration sibling', async () => {
    const pkgDir = createPackage('subpath-pkg', {
      'dist/feature.mjs': 'export const useFeature = () => true\n',
      'dist/feature.d.mts': 'export declare const useFeature: () => boolean\n',
    }, {
      type: 'module',
      exports: {
        './feature': {
          types: './dist/feature.d.mts',
          import: './dist/feature.mjs',
        },
      },
    })

    const results = await resolveTypePaths(['subpath-pkg/feature'], [dir])
    expect(results).toEqual([['subpath-pkg/feature', join(pkgDir, 'dist/feature.d.mts')]])
  })

  it('resolves a scoped subpath export', async () => {
    const pkgDir = createPackage('@scope/pkg', {
      'dist/sub.mjs': 'export const useSub = () => true\n',
      'dist/sub.d.mts': 'export declare const useSub: () => boolean\n',
    }, {
      type: 'module',
      exports: {
        './sub': {
          types: './dist/sub.d.mts',
          import: './dist/sub.mjs',
        },
      },
    })

    const results = await resolveTypePaths(['@scope/pkg/sub'], [dir])
    expect(results).toEqual([['@scope/pkg/sub', join(pkgDir, 'dist/sub.d.mts')]])
  })

  it('omits packages that cannot be resolved', async () => {
    const results = await resolveTypePaths(['does-not-exist'], [dir])
    expect(results).toEqual([])
  })
})
