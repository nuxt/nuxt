import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'pathe'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildNuxt, writeTypes } from '@nuxt/kit'
import { loadNuxt } from '../src/index.ts'

describe('shared auto-import declarations', () => {
  it('declares the shared utils with the nitro v3 server builder', async () => {
    const rootDir = mkdtempSync(fileURLToPath(new URL('./shared-imports-', import.meta.url)))
    onTestFinished(() => rmSync(rootDir, { recursive: true, force: true }))
    const buildDir = join(rootDir, '.nuxt')
    const util = join(rootDir, 'shared/utils/greeting.ts')
    mkdirSync(dirname(util), { recursive: true })
    writeFileSync(util, 'export const useSharedGreeting = () => \'hello\'\n')

    const nuxt = await loadNuxt({
      cwd: rootDir,
      ready: true,
      overrides: {
        _prepare: true,
        _nitroMajor: 3,
        buildDir,
      },
    })
    onTestFinished(() => nuxt.close())

    await buildNuxt(nuxt)
    await writeTypes(nuxt)

    expect(readFileSync(join(buildDir, 'types/shared-imports.d.ts'), 'utf8')).toContain('const useSharedGreeting:')
  })
})
