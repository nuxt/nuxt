import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { resolve } from 'pathe'

import * as aliasAugments from '@nuxt/nitro-server/augments'
import * as aliasIndex from '@nuxt/nitro-server'
import * as aliasH3 from '@nuxt/nitro-server/h3'
import * as aliasRequestTypes from '@nuxt/nitro-server/request-types'
import * as builderAugments from '@nuxt/nitropack-server/augments'
import * as builderIndex from '@nuxt/nitropack-server'
import * as builderH3 from '@nuxt/nitropack-server/h3'
import * as builderRequestTypes from '@nuxt/nitropack-server/request-types'

const repoRoot = resolve(import.meta.dirname, '../../..')
const aliasDir = resolve(repoRoot, 'packages/nitro-server')
const builderDir = resolve(repoRoot, 'packages/nitropack-server')
const readManifest = (dir: string) => JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'))

const subpaths = {
  '.': [aliasIndex, builderIndex],
  './augments': [aliasAugments, builderAugments],
  './h3': [aliasH3, builderH3],
  './request-types': [aliasRequestTypes, builderRequestTypes],
} as const

describe('the @nuxt/nitro-server alias package', () => {
  it('exports every subpath of @nuxt/nitropack-server', () => {
    const builder = readManifest(builderDir)
    const alias = readManifest(aliasDir)
    const builderSubpaths = Object.keys(builder.exports).sort()

    expect(builderSubpaths).toEqual(Object.keys(subpaths).concat('./package.json').sort())
    expect(Object.keys(alias.exports).sort()).toEqual(builderSubpaths)
    expect(Object.keys(alias.publishConfig.exports).sort()).toEqual(Object.keys(builder.publishConfig.exports).sort())
    expect(alias.typesVersions).toEqual(builder.typesVersions)
  })

  it('resolves to the package it forwards to', () => {
    expect(readManifest(aliasDir).dependencies['@nuxt/nitropack-server']).toBeDefined()
    expect(readManifest(builderDir).name).toBe('@nuxt/nitropack-server')
  })

  for (const [subpath, [alias, builder]] of Object.entries(subpaths)) {
    it(`re-exports every name \`${subpath}\` exports`, () => {
      expect(Object.keys(alias).sort()).toEqual(Object.keys(builder).sort())
    })
  }

  it('is the same module instance as the package it forwards to', () => {
    expect(aliasIndex.bundle).toBe(builderIndex.bundle)
    expect(aliasH3.createError).toBe(builderH3.createError)
  })
})
