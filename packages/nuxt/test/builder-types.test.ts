import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'pathe'
import { afterAll, describe, expect, it } from 'vitest'

import { hasTypeDeclarations } from '../src/core/typescript.ts'

const rootDir = mkdtempSync(join(tmpdir(), 'nuxt-builder-types-'))

afterAll(() => rmSync(rootDir, { recursive: true, force: true }))

function createBuilder (name: string, manifest: Record<string, unknown>, files: string[]) {
  const dir = join(rootDir, 'node_modules', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, ...manifest }))
  for (const file of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    writeFileSync(join(dir, file), '')
  }
}

describe('builder type declarations', () => {
  const cases: Array<{ name: string, manifest: Record<string, unknown>, files: string[], expected: boolean }> = [
    { name: 'types-field', manifest: { main: './index.js', types: './types/index.d.ts' }, files: ['index.js', 'types/index.d.ts'], expected: true },
    { name: 'typings-field', manifest: { main: './index.js', typings: './types/index.d.ts' }, files: ['index.js', 'types/index.d.ts'], expected: true },
    { name: 'exports-types-condition', manifest: { exports: { '.': { types: './index.d.ts', import: './index.mjs' } } }, files: ['index.d.ts', 'index.mjs'], expected: true },
    { name: 'exports-types-condition-after-import', manifest: { exports: { '.': { import: './index.mjs', types: './types/index.d.ts' } } }, files: ['index.mjs', 'types/index.d.ts'], expected: true },
    { name: 'declaration-beside-entry', manifest: { exports: { '.': './index.mjs' } }, files: ['index.mjs', 'index.d.mts'], expected: true },
    { name: 'subpath-declarations-only', manifest: { exports: { '.': './index.mjs', './utils': { types: './utils.d.ts' } } }, files: ['index.mjs', 'utils.d.ts'], expected: false },
    { name: 'javascript-only', manifest: { exports: { '.': './index.mjs' } }, files: ['index.mjs'], expected: false },
    { name: 'source-only', manifest: { exports: { '.': './index.ts' } }, files: ['index.ts'], expected: false },
  ]

  for (const { name, manifest, files } of cases) {
    createBuilder(name, manifest, files)
  }

  it.each(cases)('$name', async ({ name, expected }) => {
    expect(await hasTypeDeclarations(name, rootDir)).toBe(expected)
  })

  it('ignores a builder that is not installed', async () => {
    expect(await hasTypeDeclarations('missing-builder', rootDir)).toBe(false)
  })
})
