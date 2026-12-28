import { readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import { withoutTrailingSlash } from 'ufo'
import ts from 'typescript'
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { buildNuxt } from '@nuxt/kit'
import { captureConsole } from '../../../test/capture-console.ts'
import type { ConsoleCapture } from '../../../test/capture-console.ts'
import { loadNuxt } from '../src/index.ts'

const fixtureDir = withoutTrailingSlash(fileURLToPath(new URL('./imports-preset-fixture', import.meta.url)))

describe('generated auto import declarations', () => {
  let logs: ConsoleCapture
  beforeEach(() => {
    logs = captureConsole()
  })
  afterEach(() => {
    logs.restore()
    logs.expectNoLogs()
  })

  it('names the declaration of an extensionless alias that only holds `.mjs` and `.d.mts`', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nuxt-import-declarations-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    await mkdir(join(dir, 'runtime/bar'), { recursive: true })
    await writeFile(join(dir, 'runtime/foo.mjs'), 'export const useFoo = () => true\n')
    await writeFile(join(dir, 'runtime/foo.d.mts'), 'export declare const useFoo: () => boolean\n')
    await writeFile(join(dir, 'runtime/bar/index.mjs'), 'export const useBar = () => true\n')
    await writeFile(join(dir, 'runtime/bar/index.d.mts'), 'export declare const useBar: () => boolean\n')
    const buildDir = join(dir, '.nuxt')

    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      ready: true,
      overrides: {
        _prepare: true,
        buildDir,
        alias: { '#fixture/': join(dir, 'runtime') },
        imports: {
          presets: [
            { from: '#fixture/foo', imports: ['useFoo'] },
            { from: '#fixture/bar', imports: ['useBar'] },
          ],
        },
      },
    })
    onTestFinished(() => nuxt.close())

    await rm(buildDir, { recursive: true, force: true })
    await buildNuxt(nuxt)

    const declaration = join(buildDir, 'types/imports.d.ts')
    const dts = readFileSync(declaration, 'utf8')

    for (const [name, file] of [['useFoo', 'foo.mjs'], ['useBar', 'bar/index.mjs']] as const) {
      const specifier = dts.match(new RegExp(`const ${name}: typeof import\\('([^']+)'\\)\\.${name}`))?.[1]
      expect(specifier).toMatch(new RegExp(`/runtime/${file.replaceAll('.', '\\.')}$`))

      const { resolvedModule } = ts.resolveModuleName(specifier!, declaration, { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys)
      expect(resolvedModule?.resolvedFileName).toBe(join(dir, 'runtime', file.replace(/\.mjs$/, '.d.mts')))
    }
  })

  it('strips a configured custom extension so a sibling declaration is found', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nuxt-import-declarations-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    await mkdir(join(dir, 'runtime'), { recursive: true })
    await writeFile(join(dir, 'runtime/foo.md'), '# foo\n')
    await writeFile(join(dir, 'runtime/foo.d.ts'), 'export declare const useFoo: () => boolean\n')
    const buildDir = join(dir, '.nuxt')

    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      ready: true,
      overrides: {
        _prepare: true,
        buildDir,
        extensions: ['.js', '.mjs', '.ts', '.tsx', '.vue', '.md'],
        imports: { presets: [{ from: join(dir, 'runtime/foo.md'), imports: ['useFoo'] }] },
      },
    })
    onTestFinished(() => nuxt.close())

    await rm(buildDir, { recursive: true, force: true })
    await buildNuxt(nuxt)

    const declaration = join(buildDir, 'types/imports.d.ts')
    const dts = readFileSync(declaration, 'utf8')
    const specifier = dts.match(/const useFoo: typeof import\('([^']+)'\)\.useFoo/)?.[1]
    expect(specifier).toMatch(/\/runtime\/foo$/)

    const { resolvedModule } = ts.resolveModuleName(specifier!, declaration, { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys)
    expect(resolvedModule?.resolvedFileName).toBe(join(dir, 'runtime/foo.d.ts'))
  })

  it('uses the declaration sibling of an explicit `.mts` preset source', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nuxt-import-declarations-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    await mkdir(join(dir, 'runtime'), { recursive: true })
    await writeFile(join(dir, 'runtime/foo.mts'), 'export const useFoo = () => true\n')
    await writeFile(join(dir, 'runtime/foo.d.ts'), 'export declare const useFoo: () => boolean\n')
    const buildDir = join(dir, '.nuxt')

    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      ready: true,
      overrides: {
        _prepare: true,
        buildDir,
        imports: { presets: [{ from: join(dir, 'runtime/foo.mts'), imports: ['useFoo'] }] },
      },
    })
    onTestFinished(() => nuxt.close())

    await rm(buildDir, { recursive: true, force: true })
    await buildNuxt(nuxt)

    const declaration = join(buildDir, 'types/imports.d.ts')
    const dts = readFileSync(declaration, 'utf8')
    const specifier = dts.match(/const useFoo: typeof import\('([^']+)'\)\.useFoo/)?.[1]
    expect(specifier).toMatch(/\/runtime\/foo$/)

    const { resolvedModule } = ts.resolveModuleName(specifier!, declaration, { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys)
    expect(resolvedModule?.resolvedFileName).toBe(join(dir, 'runtime/foo.d.ts'))
  })

  it('uses a runtime specifier for an explicit `.mts` source with a `.d.mts` sibling', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nuxt-import-declarations-'))
    onTestFinished(() => rm(dir, { recursive: true, force: true }))
    await mkdir(join(dir, 'runtime'), { recursive: true })
    await writeFile(join(dir, 'runtime/foo.mts'), 'export const useFoo = () => true\n')
    await writeFile(join(dir, 'runtime/foo.d.mts'), 'export declare const useFoo: () => boolean\n')
    const buildDir = join(dir, '.nuxt')

    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      ready: true,
      overrides: {
        _prepare: true,
        buildDir,
        imports: { presets: [{ from: join(dir, 'runtime/foo.mts'), imports: ['useFoo'] }] },
      },
    })
    onTestFinished(() => nuxt.close())

    await rm(buildDir, { recursive: true, force: true })
    await buildNuxt(nuxt)

    const declaration = join(buildDir, 'types/imports.d.ts')
    const dts = readFileSync(declaration, 'utf8')
    const specifier = dts.match(/const useFoo: typeof import\('([^']+)'\)\.useFoo/)?.[1]
    expect(specifier).toMatch(/\/runtime\/foo\.mjs$/)

    const { resolvedModule } = ts.resolveModuleName(specifier!, declaration, { moduleResolution: ts.ModuleResolutionKind.Bundler }, ts.sys)
    expect(resolvedModule?.resolvedFileName).toBe(join(dir, 'runtime/foo.mts'))
  })
})
