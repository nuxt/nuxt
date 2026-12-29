import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { join, resolve } from 'pathe'
import { findWorkspaceDir } from 'pkg-types'
import type { Nuxt, NuxtConfig } from 'nuxt/schema'
import { addPluginTemplate, addTemplate, addTypeTemplate, defineNuxtModule } from '@nuxt/kit'
import { build, loadNuxt } from '../src/index.ts'
import { createApp, generateApp } from '../src/core/app.ts'

const repoRoot = await findWorkspaceDir()

describe('templates when preparing', () => {
  const rootDir = resolve(repoRoot, 'node_modules/.fixture', randomUUID())
  let nuxt: Nuxt | undefined

  afterEach(async () => {
    await nuxt?.close()
    nuxt = undefined
    await rm(rootDir, { recursive: true, force: true })
  })

  async function load (overrides: NuxtConfig) {
    const virtual = vi.fn(() => 'export default "virtual"')
    const written = vi.fn(() => 'export default "written"')
    const types = vi.fn(() => 'export {}')
    await mkdir(rootDir, { recursive: true })
    await writeFile(join(rootDir, 'nuxt.config.ts'), 'export default {}')
    nuxt = await loadNuxt({
      cwd: rootDir,
      overrides: {
        ...overrides,
        modules: [defineNuxtModule({
          setup () {
            addTemplate({ filename: 'test/virtual.mjs', getContents: virtual })
            addTemplate({ filename: 'test/written.mjs', write: true, getContents: written })
            addTypeTemplate({ filename: 'test/types.d.ts', getContents: types })
            addPluginTemplate({
              filename: 'test/plugin.mjs',
              getContents: () => 'export default defineNuxtPlugin({ name: "test:virtual-plugin", setup () {} })',
            })
          },
        })],
      },
    })
    return { nuxt, virtual, written, types, buildDir: nuxt.options.buildDir }
  }

  it('renders only the templates whose contents are used', async () => {
    const { nuxt, virtual, written, types, buildDir } = await load({ _prepare: true })
    await build(nuxt)

    expect(virtual).not.toHaveBeenCalled()
    expect(written).toHaveBeenCalledOnce()
    expect(types).toHaveBeenCalledOnce()
    expect(existsSync(join(buildDir, 'test/written.mjs'))).toBe(true)
  })

  it('keeps unrendered templates resolvable and in the generated types', async () => {
    const { nuxt, buildDir } = await load({ _prepare: true })
    await build(nuxt)

    expect(nuxt.vfs).toHaveProperty([join(buildDir, 'test/virtual.mjs')])
    expect(nuxt.vfs).toHaveProperty(['#build/test/virtual.mjs'])
    expect(await readFile(join(buildDir, 'types/build.d.ts'), 'utf8')).toContain('declare module "#build/test/virtual.mjs"')
  })

  it('reads the names of templated plugins', async () => {
    const { nuxt, buildDir } = await load({ _prepare: true })
    await build(nuxt)

    expect(await readFile(join(buildDir, 'types/plugins.d.ts'), 'utf8')).toContain('test:virtual-plugin')
  })

  it('renders every template when writing them for debugging', async () => {
    const { nuxt, virtual, buildDir } = await load({ _prepare: true, debug: { templates: 'write' } })
    await build(nuxt)

    expect(virtual).toHaveBeenCalledOnce()
    expect(await readFile(join(buildDir, 'test/virtual.mjs'), 'utf8')).toBe('export default "virtual"')
  })

  it('renders virtual templates when not preparing', async () => {
    const { nuxt, virtual } = await load({})
    await generateApp(nuxt, createApp(nuxt))

    expect(virtual).toHaveBeenCalledOnce()
    expect(nuxt.vfs['#build/test/virtual.mjs']).toBe('export default "virtual"')
  })
})
