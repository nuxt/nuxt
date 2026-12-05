import { describe, expect, it } from 'vitest'
import type { Nuxt, NuxtOptions } from '@nuxt/schema'

import { createServerBuild } from '../src/internal/server-build.ts'
import { getNitroMajor, getServerBuilderMeta, resolveServerBuilderMeta } from '../src/internal/server-builder.ts'

describe('server builder meta', () => {
  it('defaults to a separately built server that runs portable code only', () => {
    expect(resolveServerBuilderMeta(undefined)).toEqual({ serverApis: ['nuxt'], engine: undefined, serverBuild: 'separate' })
  })

  it('fills in what a partial declaration leaves out', () => {
    expect(resolveServerBuilderMeta({ contract: 1, engine: { name: 'nitro', major: 3 } })).toEqual({
      serverApis: ['nuxt'],
      engine: { name: 'nitro', major: 3 },
      serverBuild: 'separate',
    })
  })

  it('is unknown on a host that has not loaded the server builder', () => {
    expect(getServerBuilderMeta({} as Nuxt)).toBeUndefined()
    expect(getServerBuilderMeta({ _serverBuilder: { name: 'custom', bundle: () => Promise.resolve() } } as unknown as Nuxt)).toEqual(resolveServerBuilderMeta(undefined))
  })

  it('reads the nitro major from a nitro engine only', () => {
    expect(getNitroMajor(resolveServerBuilderMeta({ engine: { name: 'nitro', major: 2 } }))).toBe(2)
    expect(getNitroMajor(resolveServerBuilderMeta({ engine: { name: 'other', major: 2 } }))).toBeUndefined()
    expect(getNitroMajor(resolveServerBuilderMeta(undefined))).toBeUndefined()
  })
})

describe('createServerBuild', () => {
  it('builds the server separately until the host resolves otherwise', () => {
    for (const builder of ['@nuxt/vite-builder', '@nuxt/webpack-builder']) {
      const options = { builder, rootDir: '/project', buildDir: '/project/.nuxt', server: {}, experimental: {} } as unknown as NuxtOptions
      expect(createServerBuild(options).buildsSeparately).toBe(true)
    }
  })

  it('defaults the runtime to the nitro major stamped on the options', () => {
    const options = (nitroMajor?: number) => ({ _nitroMajor: nitroMajor, rootDir: '/project', buildDir: '/project/.nuxt', server: {}, experimental: {} }) as unknown as NuxtOptions
    expect(createServerBuild(options(2)).runtime).toEqual({ runtimeConfig: 'nitropack/runtime' })
    expect(createServerBuild(options(3)).runtime).toEqual({ fetch: 'nitro', runtimeConfig: 'nitro/runtime-config' })
    expect(createServerBuild(options()).runtime).toEqual({ fetch: 'nitro', runtimeConfig: 'nitro/runtime-config' })
  })
})
