import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import { describe, expect, it } from 'vitest'
import { $fetch } from '@nuxt/test-utils/e2e'

import { isWebpack, runsOncePerBuildInMatrix } from './matrix'
import { setupFixture } from './utils'

const fixtureURL = new URL('./fixtures/ssr-external-resolve/', import.meta.url)

const esm = (value: string) => ({ 'package.json': JSON.stringify({ name: value, type: 'module', exports: './index.js' }), 'index.js': `export const value = '${value}'\n` })

const PACKAGES: Record<string, Record<string, string>> = {
  'redirect-to-project': esm('redirect-to-project'),
  'redirect-to-esm-package': esm('redirect-to-esm-package'),
  'redirect-to-cjs-package': esm('redirect-to-cjs-package'),
  'redirect-to-virtual': esm('redirect-to-virtual'),
  'redirect-to-same-package': { ...esm('redirect-to-same-package'), 'redirected.js': 'export const value = \'same package\'\n' },
  'redirect-target-esm': esm('esm package'),
  'redirect-target-cjs': { 'package.json': JSON.stringify({ name: 'redirect-target-cjs' }), 'index.js': 'exports.value = \'cjs package\'\n' },
}

/** Install each package as a copy, so that it resolves inside `node_modules` like a published dependency. */
function installPackages (rootDir: string) {
  const nodeModules = join(rootDir, 'node_modules')
  mkdirSync(nodeModules, { recursive: true })
  for (const [name, files] of Object.entries(PACKAGES)) {
    const dir = join(nodeModules, name)
    const isInstalled = () => Object.entries(files).every(([file, contents]) => existsSync(join(dir, file)) && readFileSync(join(dir, file), 'utf8') === contents)
    if (isInstalled()) {
      continue
    }
    // the matrix projects share the fixture, so each writes a package aside and the first to move it into place wins
    const staging = mkdtempSync(join(nodeModules, '.staging-'))
    for (const [file, contents] of Object.entries(files)) {
      writeFileSync(join(staging, file), contents)
    }
    if (existsSync(dir) && !isInstalled()) {
      rmSync(dir, { recursive: true, force: true })
    }
    try {
      renameSync(staging, dir)
    } catch (error) {
      rmSync(staging, { recursive: true, force: true })
      if (!isInstalled()) {
        throw error
      }
    }
  }
}

const runs = runsOncePerBuildInMatrix && !isWebpack

if (runs) {
  installPackages(fileURLToPath(fixtureURL))
}

await setupFixture(fixtureURL, runs)

describe.skipIf(!runs)('a vite plugin redirecting a dependency imported during SSR', () => {
  it('renders what each redirect resolves to', async () => {
    const html = await $fetch<string>('/')
    expect(html).toContain('<ul><li>project file</li><li>esm package</li><li>cjs package</li><li>same package</li><li>virtual module</li></ul>')
  })
})
