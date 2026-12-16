import { describe, expect, it, vi } from 'vitest'
import type { Nuxt, NuxtOptions, NuxtServerBuilderMeta } from '@nuxt/schema'

import islandsV2Module from '../src/islands-v2/module.ts'

type ComponentIslands = NuxtOptions['experimental']['componentIslands']

const NITRO_SERVER: NuxtServerBuilderMeta = { contract: 1, serverApis: ['nitro3', 'nuxt', 'nitro2'], engine: { name: 'nitro', major: 3 }, serverBuild: 'either' }
const NITROPACK_SERVER: NuxtServerBuilderMeta = { contract: 1, serverApis: ['nitro2', 'nuxt'], engine: { name: 'nitro', major: 2 }, serverBuild: 'separate' }

describe('islands v2 module', () => {
  it.each([
    ['v2 on nitropack-server', 'v2', '@nuxt/vite-builder', NITROPACK_SERVER, 'NUXT_B5051'],
    ['v2 as an object on nitropack-server', { version: 'v2' }, '@nuxt/vite-builder', NITROPACK_SERVER, 'NUXT_B5051'],
    ['v2 on webpack', 'v2', '@nuxt/webpack-builder', NITRO_SERVER, 'NUXT_B5047'],
    ['v2 on nitro-server', 'v2', '@nuxt/vite-builder', NITRO_SERVER, undefined],
    ['v2 on a server builder without meta', 'v2', '@nuxt/vite-builder', undefined, undefined],
    ['legacy islands on nitropack-server', { selectiveClient: 'deep' }, '@nuxt/vite-builder', NITROPACK_SERVER, undefined],
  ] as [string, ComponentIslands, string, NuxtServerBuilderMeta | undefined, string | undefined][])('%s', async (_, componentIslands, builder, meta, code) => {
    const nuxt = createNuxt(componentIslands, builder, meta)
    const setup = islandsV2Module({}, nuxt)
    if (code) {
      await expect(setup).rejects.toMatchObject({ name: code })
    } else {
      await expect(setup).resolves.not.toBe(false)
    }
  })
})

function createNuxt (componentIslands: ComponentIslands, builder: string, meta: NuxtServerBuilderMeta | undefined): Nuxt {
  return {
    options: { experimental: { componentIslands }, builder, alias: {} },
    hook: vi.fn(),
    hooks: { addHooks: vi.fn() },
    _serverBuilder: { name: 'server-builder', bundle: () => Promise.resolve(), meta },
  } as unknown as Nuxt
}
