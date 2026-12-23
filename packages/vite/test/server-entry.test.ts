import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import { setBuildOutput } from '@nuxt/kit'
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

  it('warns once that a separately built server has no entry in development', async () => {
    const report = vi.spyOn(bundlerDiagnostics, 'NUXT_B7043').mockImplementation(() => ({}) as any)
    const nuxt = createNuxt(true, true)
    ServerEntryPlugin(nuxt, '/project/.nuxt/entry.mjs')
    expect(await nuxt.buildOutputs.serverEntry()).toContain('dist/server/server.mjs')
    await nuxt.buildOutputs.serverEntry()
    expect(report).toHaveBeenCalledExactlyOnceWith({ builder: 'Custom' })
  })

  it('does not warn once a server builder replaces the entry', async () => {
    const report = vi.spyOn(bundlerDiagnostics, 'NUXT_B7043').mockImplementation(() => ({}) as any)
    const nuxt = createNuxt(true, true)
    ServerEntryPlugin(nuxt, '/project/.nuxt/entry.mjs')
    setBuildOutput('serverEntry', () => 'export { default } from "/custom/entry.mjs"', nuxt)
    await nuxt.buildOutputs.serverEntry()
    expect(report).not.toHaveBeenCalled()
  })

  it.each([
    [true, false],
    [false, true],
  ])('does not warn with dev=%s and buildsSeparately=%s', async (dev, buildsSeparately) => {
    const report = vi.spyOn(bundlerDiagnostics, 'NUXT_B7043').mockImplementation(() => ({}) as any)
    const nuxt = createNuxt(dev, buildsSeparately)
    ServerEntryPlugin(nuxt, '/project/.nuxt/entry.mjs')
    await nuxt.buildOutputs.serverEntry()
    expect(report).not.toHaveBeenCalled()
  })
})
