import type { Nuxt, NuxtCompatibility } from '@nuxt/schema'
import { describe, expect, it } from 'vitest'

import { checkNuxtCompatibility } from '../src/compatibility.ts'
import { hasNuxtModuleCompatibility } from '../src/module/compatibility.ts'
import { fakePackage, withTempDir } from './utils.ts'

interface MockVersions {
  nuxt?: string
  nitro?: string
  rootDir?: string
}

async function isCompatible (constraints: NuxtCompatibility, { nuxt = '5.0.0', nitro = '3.0.0', rootDir = '/' }: MockVersions) {
  const issues = await checkNuxtCompatibility(constraints, {
    _version: nuxt,
    _nitro: { meta: { version: nitro } },
    callHook: () => Promise.resolve(),
    options: { builder: '@nuxt/vite-builder', rootDir, workspaceDir: rootDir },
  } as unknown as Nuxt)
  return issues.length === 0
}

type Row = [version: string, constraint: string, compatible: boolean]

describe('checkNuxtCompatibility', () => {
  it.each<Row>([
    ['5.0.0-alpha.0', '^5.0.0', true],
    ['5.0.0-beta.1', '^5.0.0', true],
    ['5.0.0-rc.1', '^5.0.0', true],
    ['5.0.0-2612020132-5616c73', '^5.0.0', true],
    ['5.0.0', '^5.0.0', true],
    ['5.1.0-rc.1', '^5.1.0', true],
    ['5.1.0-rc.1', '^5.0.0', true],
    ['5.0.0-alpha.0', '^4.0.0 || ^5.0.0', true],
    ['5.0.0-alpha.0', '^4.0.0 || ^5.0.0-0', true],
    ['5.0.0-alpha.0', '>=5.0.0', true],
    ['5.0.0-alpha.0', '>=4.0.0', true],
    ['5.0.0-alpha.0', '5.x', true],
    ['5.0.0-alpha.0', '*', true],
    ['5.0.0-alpha.0', '>=5.0.0 <15.0.0-0', true],

    ['5.0.0-alpha.0', '^4.0.0', false],
    ['5.0.0-alpha.0', '4.x', false],
    ['5.0.0-alpha.0', '<5.0.0', false],
    ['5.0.0-rc.1', '<5.0.0', false],
    ['5.0.0-alpha.0', '>=4.0.0 <5.0.0', false],
    ['5.0.0-alpha.0', '>=4.0.0-rc.1 <5.0.0', false],
    ['5.0.0-alpha.0', '>5.0.0', false],
    ['5.0.0-alpha.0', '^5.0.1', false],
    ['5.1.0-rc.1', '~5.0.0', false],
    ['6.0.0-alpha.0', '^5.0.0', false],
    ['4.7.1', '<5.0.0', true],
    ['4.7.1', '^5.0.0', false],

    ['5.0.0-alpha.0', '>=5.0.0-beta.1', false],
    ['5.0.0-beta.1', '>=5.0.0-beta.1', true],
    ['5.0.0-rc.1', '>=5.0.0-beta.1', true],
    ['5.0.0-alpha.0', '^4.0.0 || ^5.0.0-beta.1', false],
    ['5.0.0-rc.1', '^4.0.0 || ^5.0.0-beta.1', true],
    ['5.0.0-alpha.0', '<5.0.0-beta.1', true],
    ['5.0.0-rc.1', '<5.0.0-beta.1', false],
    ['5.0.0-rc.1', '>=5.0.0-beta.1 <5.0.0', true],

    ['5.0.0', 'invalid', false],
  ])('should check nuxt %s against %s', async (nuxt, constraint, compatible) => {
    expect(await isCompatible({ nuxt: constraint }, { nuxt })).toBe(compatible)
  })

  it.each<Row>([
    ['3.0.261221-rc', '^3.0.0', true],
    ['3.0.261221-rc', '>=3.0.260610-beta', true],
    ['3.0.260610-beta', '>=3.0.260610-beta', true],
    ['3.0.261221-rc', '>=3.0.261221', true],
    ['3.0.261221-beta', '>=3.0.261221-rc', false],
    ['3.0.260311-beta', '>=3.0.260610-beta', false],
    ['3.0.0-beta.1', '^3.0.0', true],
    ['3.0.261221-rc', '^2.0.0', false],
    ['3.0.0-beta.1', '<3.0.0', false],
  ])('should check nitro %s against %s', async (nitro, constraint, compatible) => {
    expect(await isCompatible({ nitro: constraint }, { nitro })).toBe(compatible)
  })

  it.each<Row>([
    ['5.0.0-alpha.0', '^5.0.0', true],
    ['5.0.0-alpha.0', '^4.0.0 || ^5.0.0', true],
    ['5.0.0-alpha.0', '^4.0.0', false],
    ['5.0.0-alpha.0', '<5.0.0', false],
    ['5.0.0-alpha.0', '>=5.0.0-beta.1', false],
    ['5.0.0-rc.1', '>=5.0.0-beta.1', true],
  ])('should check builder %s against %s', async (version, constraint, compatible) => {
    await withTempDir(fakePackage('@nuxt/vite-builder', '', { version }), async (rootDir) => {
      expect(await isCompatible({ builder: { vite: constraint } }, { rootDir })).toBe(compatible)
    })
  })
})

describe('hasNuxtModuleCompatibility', () => {
  it.each<Row>([
    ['4.0.0-alpha.8', '>=4.0.0', true],
    ['4.0.0-alpha.8', '^4', true],
    ['4.0.0-alpha.8', '>=4.0.0-0', true],
    ['4.0.0-alpha.8', '>=4.0.0-alpha.8', true],
    ['4.0.0-alpha.7', '>=4.0.0-alpha.8', false],
    ['4.0.0-alpha.8', '^3', false],
    ['3.6.0-beta.1', '<3.6.0', false],
    ['3.5.0', '<3.6.0', true],
  ])('should check module %s against %s', async (version, constraint, compatible) => {
    const nuxt = { options: { _installedModules: [{ meta: { name: 'mod', version } }], modules: [] } } as unknown as Nuxt
    expect(await hasNuxtModuleCompatibility('mod', constraint, nuxt)).toBe(compatible)
  })
})
