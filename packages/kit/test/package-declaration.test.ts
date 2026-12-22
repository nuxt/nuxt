import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'pathe'
import { afterAll, describe, expect, it } from 'vitest'

import { resolvePackageDeclaration } from '../src/internal/package-declaration.ts'

const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-package-declaration-'))

afterAll(() => rmSync(rootDir, { recursive: true, force: true }))

function createPackage (name: string, manifest: Record<string, unknown>, files: string[]) {
  const dir = join(rootDir, 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, ...manifest }))
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), '')
  }
}

describe('package declarations', () => {
  const cases: Array<{ name: string, manifest: Record<string, unknown>, files: string[], expected: string | undefined }> = [
    { name: 'types-field', manifest: { main: './index.js', types: './types/index.d.ts' }, files: ['index.js', 'types/index.d.ts'], expected: 'types/index.d.ts' },
    { name: 'typings-field', manifest: { main: './index.js', typings: './types/index.d.ts' }, files: ['index.js', 'types/index.d.ts'], expected: 'types/index.d.ts' },
    { name: 'exports-types-condition', manifest: { exports: { '.': { types: './index.d.ts', import: './index.mjs' } } }, files: ['index.d.ts', 'index.mjs'], expected: 'index.d.ts' },
    { name: 'exports-types-condition-after-import', manifest: { exports: { '.': { import: './index.mjs', types: './types/index.d.ts' } } }, files: ['index.mjs', 'types/index.d.ts'], expected: 'types/index.d.ts' },
    { name: 'declaration-beside-entry', manifest: { exports: { '.': './index.mjs' } }, files: ['index.mjs', 'index.d.mts'], expected: 'index.d.mts' },
    { name: 'subpath-declarations-only', manifest: { exports: { '.': './index.mjs', './utils': { types: './utils.d.ts' } } }, files: ['index.mjs', 'utils.d.ts'], expected: undefined },
    { name: 'javascript-only', manifest: { exports: { '.': './index.mjs' } }, files: ['index.mjs'], expected: undefined },
    { name: 'source-only', manifest: { exports: { '.': './index.ts' } }, files: ['index.ts'], expected: undefined },
  ]

  for (const { name, manifest, files } of cases) {
    createPackage(name, manifest, files)
  }

  it.each(cases)('$name', async ({ name, expected }) => {
    const declaration = await resolvePackageDeclaration(name, rootDir)
    expect(declaration && relative(join(rootDir, 'node_modules', name), declaration)).toBe(expected)
  })

  it('ignores a package that is not installed', async () => {
    expect(await resolvePackageDeclaration('missing-package', rootDir)).toBeUndefined()
  })

  it('resolves subpath exports and physical subpaths', async () => {
    createPackage('subpath-exports', {
      types: './root.d.ts',
      exports: {
        './nuxt': { import: './dist/runtime.mjs', types: './dist/nuxt.d.mts' },
      },
    }, ['root.d.ts', 'dist/runtime.mjs', 'dist/runtime.d.mts', 'dist/nuxt.d.mts'])
    createPackage('physical-subpath', {
      main: './dist/module.mjs',
    }, ['dist/module.mjs', 'dist/module.d.ts'])

    const subpathDecl = await resolvePackageDeclaration('subpath-exports/nuxt', rootDir)
    expect(subpathDecl && relative(join(rootDir, 'node_modules/subpath-exports'), subpathDecl)).toBe('dist/nuxt.d.mts')

    const physicalDecl = await resolvePackageDeclaration('physical-subpath/dist/module.mjs', rootDir)
    expect(physicalDecl && relative(join(rootDir, 'node_modules/physical-subpath'), physicalDecl)).toBe('dist/module.d.ts')
  })

  it('ignores inactive export conditions when resolving declarations', async () => {
    createPackage('conditional-subpath', {
      exports: {
        '.': './index.mjs',
        './nuxt': {
          browser: { types: './browser.d.mts', default: './browser.mjs' },
          types: './node.d.mts',
          import: './node.mjs',
          default: './node.mjs',
        },
        './browser-only-types': {
          browser: { types: './browser.d.mts', default: './browser.mjs' },
          import: './index.mjs',
        },
      },
    }, ['index.mjs', 'browser.mjs', 'browser.d.mts', 'node.mjs', 'node.d.mts'])

    const declaration = await resolvePackageDeclaration('conditional-subpath/nuxt', rootDir)
    expect(declaration && relative(join(rootDir, 'node_modules/conditional-subpath'), declaration)).toBe('node.d.mts')
    expect(await resolvePackageDeclaration('conditional-subpath/browser-only-types', rootDir)).toBeUndefined()
  })

  it('resolves pattern export declarations independently of the import condition', async () => {
    createPackage('pattern-exports', {
      exports: {
        './*': {
          import: './dist/*.mjs',
          types: './types/*.d.ts',
        },
      },
    }, ['dist/nuxt.mjs', 'types/nuxt.d.ts'])

    const declaration = await resolvePackageDeclaration('pattern-exports/nuxt', rootDir)
    expect(declaration && relative(join(rootDir, 'node_modules/pattern-exports'), declaration)).toBe('types/nuxt.d.ts')
  })

  it('resolves from an array of search directories in order', async () => {
    const otherDir = mkdtempSync(join(tmpdir(), 'nuxt-package-declaration-order-'))
    try {
      const fallbackDecl = await resolvePackageDeclaration('types-field', [otherDir, rootDir])
      expect(fallbackDecl && relative(join(rootDir, 'node_modules/types-field'), fallbackDecl)).toBe('types/index.d.ts')

      createPackage('ordered-copies', {
        exports: { '.': { types: './root.d.mts', import: './index.mjs' } },
      }, ['index.mjs', 'root.d.mts'])
      const firstPkgDir = join(otherDir, 'node_modules/ordered-copies')
      mkdirSync(firstPkgDir, { recursive: true })
      writeFileSync(join(firstPkgDir, 'package.json'), JSON.stringify({
        name: 'ordered-copies',
        exports: { '.': { import: './index.mjs' } },
      }))
      writeFileSync(join(firstPkgDir, 'index.mjs'), '')
      writeFileSync(join(firstPkgDir, 'index.d.mts'), '')

      expect(await resolvePackageDeclaration('ordered-copies', [otherDir, rootDir])).toBe(join(firstPkgDir, 'index.d.mts'))
      expect(await resolvePackageDeclaration('ordered-copies', [rootDir, otherDir])).toBe(join(rootDir, 'node_modules/ordered-copies/root.d.mts'))
    } finally {
      rmSync(otherDir, { recursive: true, force: true })
    }
  })

  it('resolves declarations nested under the node export condition', async () => {
    createPackage('node-nested-exports', {
      exports: {
        '.': {
          node: { import: './dist/index.mjs', types: './types/node.d.mts' },
        },
      },
    }, ['dist/index.mjs', 'types/node.d.mts'])
    createPackage('node-only-sibling', {
      exports: {
        '.': {
          node: './dist/index.mjs',
        },
      },
    }, ['dist/index.mjs', 'dist/index.d.mts'])
    createPackage('node-before-types', {
      exports: {
        '.': {
          node: './dist/index.mjs',
          types: './types/index.d.ts',
        },
      },
    }, ['dist/index.mjs', 'types/index.d.ts'])

    const nestedDecl = await resolvePackageDeclaration('node-nested-exports', [rootDir])
    expect(nestedDecl && relative(join(rootDir, 'node_modules/node-nested-exports'), nestedDecl)).toBe('types/node.d.mts')

    const siblingDecl = await resolvePackageDeclaration('node-only-sibling', rootDir)
    expect(siblingDecl && relative(join(rootDir, 'node_modules/node-only-sibling'), siblingDecl)).toBe('dist/index.d.mts')

    const typesDecl = await resolvePackageDeclaration('node-before-types', rootDir)
    expect(typesDecl && relative(join(rootDir, 'node_modules/node-before-types'), typesDecl)).toBe('types/index.d.ts')
  })

  it('reads root declaration metadata past a nested dist package.json', async () => {
    createPackage('nested-dist-manifest', {
      main: './dist/module.mjs',
      types: './types/index.d.ts',
    }, ['dist/module.mjs', 'types/index.d.ts'])
    writeFileSync(join(rootDir, 'node_modules/nested-dist-manifest/dist/package.json'), JSON.stringify({ type: 'module' }))

    const declaration = await resolvePackageDeclaration('nested-dist-manifest', rootDir)
    expect(declaration && relative(join(rootDir, 'node_modules/nested-dist-manifest'), declaration)).toBe('types/index.d.ts')
  })

  it('prefers the selected entry sibling over another export condition declaration', async () => {
    createPackage('import-sibling-vs-require-types', {
      exports: {
        './nuxt': {
          import: './dist/nuxt.mjs',
          require: { types: './dist/nuxt.d.cts', default: './dist/nuxt.cjs' },
        },
      },
    }, ['dist/nuxt.mjs', 'dist/nuxt.d.mts', 'dist/nuxt.cjs', 'dist/nuxt.d.cts'])

    const declaration = await resolvePackageDeclaration('import-sibling-vs-require-types/nuxt', rootDir)
    expect(declaration && relative(join(rootDir, 'node_modules/import-sibling-vs-require-types'), declaration)).toBe('dist/nuxt.d.mts')
  })
})
