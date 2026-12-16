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
})
