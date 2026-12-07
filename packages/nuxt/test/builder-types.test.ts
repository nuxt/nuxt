import { describe, expect, it } from 'vitest'
import type { PackageJson } from 'pkg-types'

import { hasTypeDeclarations } from '../src/core/typescript.ts'

describe('builder type declarations', () => {
  it.each<[string, PackageJson]>([
    ['a `types` field', { name: 'builder', types: './dist/index.d.mts' }],
    ['a `typings` field', { name: 'builder', typings: './dist/index.d.ts' }],
    ['a `types` condition in `exports`', { name: 'builder', exports: { '.': { types: './dist/index.d.ts', import: './dist/index.mjs' } } }],
    ['a `types` condition nested under `node`', { name: 'builder', exports: { '.': { node: { types: './dist/index.d.ts', import: './dist/index.mjs' } } } }],
    ['a TypeScript source entry', { name: 'builder', exports: { '.': './src/index.ts' } }],
  ])('counts %s', (_, pkg) => {
    expect(hasTypeDeclarations(pkg)).toBe(true)
  })

  it.each<[string, PackageJson | null]>([
    ['a missing manifest', null],
    ['a JavaScript entry only', { name: 'builder', exports: { '.': './dist/index.mjs' } }],
    ['no entry at all', { name: 'builder' }],
  ])('ignores %s', (_, pkg) => {
    expect(hasTypeDeclarations(pkg)).toBe(false)
  })
})
