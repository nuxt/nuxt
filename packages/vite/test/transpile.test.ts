import { fileURLToPath } from 'node:url'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'pathe'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildNuxt, loadNuxt, runWithNuxtContext } from '@nuxt/kit'
import type { Nuxt } from '@nuxt/schema'

import { getTranspilePatterns, getTranspileStrings } from '../src/utils/transpile.ts'

const fixtureDir = fileURLToPath(new URL('../../../test/fixtures-temp/transpile-test', import.meta.url))

describe('transpile patterns', () => {
  it('should resolve strings, regular expressions and functions, skipping falsy function results', () => {
    const nuxt = { options: { build: { transpile: ['alpha', /beta/, ({ isServer }: { isServer?: boolean }) => isServer && 'gamma', () => '', () => false] } } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => {
      expect(getTranspilePatterns({ isDev: false, isServer: true })).toEqual([/alpha/, /beta/, /gamma/])
      expect(getTranspilePatterns({ isDev: false, isClient: true })).toEqual([/alpha/, /beta/])
      expect(getTranspileStrings({ isDev: false, isServer: true })).toEqual(['alpha', 'gamma'])
    })
  })

  it.each(['/project/modules/local', '/project/modules/local/'])('should not match dependencies installed beneath an absolute directory (%s)', (dir) => {
    const nuxt = { options: { build: { transpile: [dir] } } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => {
      const [pattern] = getTranspilePatterns({ isDev: true, isServer: true })
      expect(pattern!.test('/project/modules/local')).toBe(true)
      expect(pattern!.test('/project/modules/local/runtime/plugin.ts')).toBe(true)
      expect(pattern!.test('/project/modules/local/src/node_modules_helper.ts')).toBe(true)
      expect(pattern!.test('/project/modules/local/Comp.vue?vue&type=script')).toBe(true)
      expect(pattern!.test('file:///project/modules/local/runtime/plugin.ts')).toBe(true)
      expect(pattern!.test('/project/modules/local/node_modules/dep/index.mjs')).toBe(false)
      expect(pattern!.test('/project/modules/local/playground/node_modules/dep/index.mjs')).toBe(false)
      expect(pattern!.test('file:///project/modules/local/node_modules/dep/index.mjs')).toBe(false)
      expect(pattern!.test('/project/modules/local-other/index.ts')).toBe(false)
      expect(pattern!.test('/other/project/modules/local/index.ts')).toBe(false)
      expect(pattern!.test('file:///other/project/modules/local/index.ts')).toBe(false)
    })
  })

  it.each(['C:/project/modules/local/', 'C:\\project\\modules\\local'])('should match Windows paths and file URLs for an absolute directory (%s)', (dir) => {
    const nuxt = { options: { build: { transpile: [dir] } } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => {
      const [pattern] = getTranspilePatterns({ isDev: true, isServer: true })
      for (const separator of ['/', '\\']) {
        const id = (path: string) => path.replaceAll('/', separator)
        expect(pattern!.test(id('C:/project/modules/local'))).toBe(true)
        expect(pattern!.test(id('C:/project/modules/local/runtime/plugin.ts'))).toBe(true)
        expect(pattern!.test(id('C:/project/modules/local/node_modules/dep/index.mjs'))).toBe(false)
        expect(pattern!.test(id('C:/project/modules/local-other/index.ts'))).toBe(false)
        expect(pattern!.test(id('C:/other/project/modules/local/index.ts'))).toBe(false)
      }
      expect(pattern!.test('file:///C:/project/modules/local/runtime/plugin.ts')).toBe(true)
      expect(pattern!.test('file:///C:/project/modules/local/node_modules/dep/index.mjs')).toBe(false)
      expect(pattern!.test('file:///C:/project/modules/local-other/index.ts')).toBe(false)
      expect(pattern!.test('file:///C:/other/project/modules/local/index.ts')).toBe(false)
    })
  })

  it('should match files of an absolute directory that itself lives inside node_modules', () => {
    const nuxt = { options: { build: { transpile: ['/project/node_modules/pkg/components', 'C:\\project\\node_modules\\pkg\\components'] } } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => {
      const [posix, win] = getTranspilePatterns({ isDev: true, isServer: true })
      expect(posix!.test('/project/node_modules/pkg/components/Button.mjs')).toBe(true)
      expect(posix!.test('file:///project/node_modules/pkg/components/Button.mjs')).toBe(true)
      expect(posix!.test('/project/node_modules/pkg/components/node_modules/dep/index.mjs')).toBe(false)

      expect(win!.test('C:/project/node_modules/pkg/components/Button.mjs')).toBe(true)
      expect(win!.test('C:\\project\\node_modules\\pkg\\components\\Button.mjs')).toBe(true)
      expect(win!.test('file:///C:/project/node_modules/pkg/components/Button.mjs')).toBe(true)
      expect(win!.test('file:///C:/project/node_modules/pkg/components/node_modules/dep/index.mjs')).toBe(false)
    })
  })

  it('should match an absolute file entry with or without a query or hash', () => {
    const nuxt = { options: { build: { transpile: ['/project/modules/local/module.ts'] } } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => {
      const [pattern] = getTranspilePatterns({ isDev: true, isServer: true })
      expect(pattern!.test('/project/modules/local/module.ts')).toBe(true)
      expect(pattern!.test('/project/modules/local/module.ts?v=123')).toBe(true)
      expect(pattern!.test('/project/modules/local/module.ts#hash')).toBe(true)
      expect(pattern!.test('/project/modules/local/module.tsx')).toBe(false)
    })
  })

  it('should match child files beneath a filesystem root while excluding node_modules', () => {
    const nuxt = { options: { build: { transpile: ['/', 'C:\\'] } } } as unknown as Nuxt

    runWithNuxtContext(nuxt, () => {
      const [posixRoot, winRoot] = getTranspilePatterns({ isDev: true, isServer: true })
      expect(posixRoot!.test('/')).toBe(true)
      expect(posixRoot!.test('/runtime/plugin.ts')).toBe(true)
      expect(posixRoot!.test('file:///runtime/plugin.ts')).toBe(true)
      expect(posixRoot!.test('/node_modules/dep/index.mjs')).toBe(false)
      expect(posixRoot!.test('/app/node_modules/dep/index.mjs')).toBe(false)
      expect(posixRoot!.test('file:///node_modules/dep/index.mjs')).toBe(false)
      expect(posixRoot!.test('relative/plugin.ts')).toBe(false)
      expect(posixRoot!.test('')).toBe(false)

      expect(winRoot!.test('C:/runtime/plugin.ts')).toBe(true)
      expect(winRoot!.test('C:\\runtime\\plugin.ts')).toBe(true)
      expect(winRoot!.test('file:///C:/runtime/plugin.ts')).toBe(true)
      expect(winRoot!.test('C:/node_modules/dep/index.mjs')).toBe(false)
      expect(winRoot!.test('C:\\app\\node_modules\\dep\\index.mjs')).toBe(false)
      expect(winRoot!.test('file:///C:/node_modules/dep/index.mjs')).toBe(false)
    })
  })
})

// https://github.com/nuxt/nuxt/issues/33828
describe('async transpile to optimizeDeps.exclude', () => {
  let capturedExclude: string[] = []

  beforeAll(async () => {
    await rm(fixtureDir, { recursive: true, force: true })
    await mkdir(join(fixtureDir, 'app'), { recursive: true })
    await writeFile(join(fixtureDir, 'app/app.vue'), '<template><div/></template>')
    await writeFile(join(fixtureDir, 'nuxt.config.ts'), `
export default defineNuxtConfig({
  modules: [
    (_, nuxt) => {
      nuxt.options.build.transpile.push('my-async-package')
    },
  ],
})
`)
  }, 30000)

  afterAll(async () => {
    await rm(fixtureDir, { recursive: true, force: true })
  })

  it('includes async transpile entry in optimizeDeps.exclude', async () => {
    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      dev: true,
    })

    nuxt.hook('vite:configResolved', (config, { isClient }) => {
      if (isClient) {
        capturedExclude = config.environments?.client?.optimizeDeps?.exclude || config.optimizeDeps?.exclude || []
      }
    })

    await buildNuxt(nuxt)
    await nuxt.close()

    expect(capturedExclude).toContain('my-async-package')
  }, 60000)
})
