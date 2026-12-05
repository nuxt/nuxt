import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { dirname, join, normalize, resolve } from 'pathe'
import { withoutTrailingSlash } from 'ufo'
import { describe, expect, it, onTestFinished } from 'vitest'
import { buildNuxt, writeTypes } from '@nuxt/kit'
import { loadNuxt } from '../src/index.ts'

const fixtureDir = withoutTrailingSlash(normalize(fileURLToPath(new URL('./pages-fixture', import.meta.url))))

describe('server auto-import declarations in the app program', () => {
  it('declares only the server globals the app does not declare, next to the server types', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'nuxt-app-server-imports-'))
    onTestFinished(() => rmSync(tmpDir, { recursive: true, force: true }))
    const buildDir = join(tmpDir, 'build')
    const typesDir = join(tmpDir, 'types')
    const util = join(tmpDir, 'utils/greeting.ts')
    mkdirSync(dirname(util), { recursive: true })
    writeFileSync(util, 'export const useGreeting = () => \'hello\'\n')

    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      ready: true,
      overrides: {
        _prepare: true,
        _nitroMajor: 3,
        buildDir,
        typesDir,
        experimental: { nitroAutoImports: true },
        modules: [
          (_options, nuxt) => {
            nuxt.hook('nitro:config', (config) => {
              config.imports ||= {}
              config.imports.imports ||= []
              config.imports.imports.push({ name: 'useGreeting', from: util })
            })
          },
        ],
      },
    })
    onTestFinished(() => nuxt.close())

    rmSync(buildDir, { recursive: true, force: true })
    await buildNuxt(nuxt)
    await writeTypes(nuxt)

    const appImports = readFileSync(join(buildDir, 'types/imports.d.ts'), 'utf8')
    for (const name of ['defineAppConfig', 'setInterval', 'requestIdleCallback', 'cancelIdleCallback']) {
      expect(appImports).not.toContain(`const ${name}:`)
    }

    expect(existsSync(join(buildDir, 'types/app-server-imports.d.ts'))).toBe(false)
    const appServerImportsPath = join(typesDir, 'types/app-server-imports.d.ts')
    const appServerImports = readFileSync(appServerImportsPath, 'utf8')
    const serverGlobals = readFileSync(join(typesDir, 'types/server-globals.d.ts'), 'utf8')
    expect(appServerImports).toContain('const defineEventHandler:')
    for (const name of ['defineAppConfig', 'useAppConfig', 'useRuntimeConfig', 'createError']) {
      expect(serverGlobals).toContain(`const ${name}:`)
      expect(appServerImports).not.toContain(`const ${name}:`)
    }
    const greeting = appServerImports.match(/const useGreeting: typeof import\('([^']+)'\)/)?.[1]
    expect(greeting && resolve(dirname(appServerImportsPath), greeting)).toBe(util.replace(/\.ts$/, ''))

    expect(serverGlobals).toContain('const useGreeting:')
    expect(readFileSync(join(typesDir, 'types/server-imports.d.ts'), 'utf8')).not.toContain('declare global')

    const appReferences = readFileSync(join(typesDir, 'nuxt.d.ts'), 'utf8')
    expect(appReferences).toContain('types/app-server-imports.d.ts')
    expect(appReferences).not.toContain('types/server-globals.d.ts')
    expect(appReferences).not.toContain('types/server-imports.d.ts')
    expect(readFileSync(join(typesDir, 'nuxt.server.d.ts'), 'utf8')).toContain('types/server-globals.d.ts')
  })
})
