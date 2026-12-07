import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import { bundlerDiagnostics, createServerBuild } from '@nuxt/kit/internal'

import { ServerEntryPlugin } from '../src/plugins/server-entry.ts'

function createNuxt (dev: boolean, buildsSeparately: boolean) {
  const options = { dev, builder: '@nuxt/vite-builder', buildDir: '/project/.nuxt', rootDir: '/project' } as Nuxt['options']
  const serverBuild = { ...createServerBuild(options), name: 'custom', label: 'Custom', buildsSeparately }
  return { options, serverBuild, buildOutputs: {} } as unknown as Nuxt
}

describe('server entry plugin', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('warns that a separately built server has no entry in development', () => {
    const report = vi.spyOn(bundlerDiagnostics, 'NUXT_B7043').mockImplementation(() => ({}) as any)
    ServerEntryPlugin(createNuxt(true, true), '/project/.nuxt/entry.mjs')
    expect(report).toHaveBeenCalledExactlyOnceWith({ builder: 'Custom' })
  })

  it.each([
    [true, false],
    [false, true],
  ])('does not warn with dev=%s and buildsSeparately=%s', (dev, buildsSeparately) => {
    const report = vi.spyOn(bundlerDiagnostics, 'NUXT_B7043').mockImplementation(() => ({}) as any)
    ServerEntryPlugin(createNuxt(dev, buildsSeparately), '/project/.nuxt/entry.mjs')
    expect(report).not.toHaveBeenCalled()
  })
})
