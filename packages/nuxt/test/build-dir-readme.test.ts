import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { describe, expect, it, onTestFinished } from 'vitest'
import { join, resolve } from 'pathe'
import { addTemplate } from '@nuxt/kit'
import type { NuxtConfig } from 'nuxt/schema'

import { loadNuxt } from '../src/index.ts'
import { createApp, generateApp } from '../src/core/app.ts'

async function generate (overrides: NuxtConfig = {}) {
  const buildDir = await mkdtemp(join(tmpdir(), 'nuxt-build-dir-'))
  onTestFinished(() => rm(buildDir, { recursive: true, force: true }))
  const nuxt = await loadNuxt({
    cwd: resolve(import.meta.dirname, '../../../test/fixtures/minimal'),
    ready: true,
    overrides: {
      buildDir,
      modules: [() => {
        addTemplate({ filename: 'virtual.mjs', getContents: () => 'export default "secret"' })
        addTemplate({ filename: 'written.mjs', write: true, getContents: () => '' })
      }],
      ...overrides,
    },
  })
  onTestFinished(() => nuxt.close())
  await generateApp(nuxt, nuxt.apps.default = createApp(nuxt))
  const read = (path: string) => readFile(join(buildDir, path), 'utf8')
  return { buildDir, read, readme: await read('README.md') }
}

describe('build directory README', () => {
  it('lists virtual files without their contents', async () => {
    const { buildDir, readme } = await generate({
      hooks: {
        'app:templates': (app) => {
          app.templates.push({ filename: 'from-hook.mjs', getContents: () => '' })
        },
      },
    })
    expect(readme).toMatch(/### nuxt\n\n(?:- .+\n)*- `#build\/paths\.mjs`\n/)
    expect(readme).toMatch(/### .+build-dir-readme\.test\.ts\n\n- `#build\/virtual\.mjs`\n/)
    expect(readme).toContain('### other\n\n- `#build/from-hook.mjs`\n')
    expect(readme).not.toMatch(/written\.mjs|\.d\.ts|secret/)
    expect(existsSync(join(buildDir, 'virtual.mjs'))).toBe(false)
  })

  it('leaves out virtual files when there are none', async () => {
    const { readme } = await generate({
      hooks: {
        'app:templates': (app) => {
          for (const template of app.templates) { template.write = true }
        },
      },
    })
    expect(readme).toMatch(/to regenerate it\.\n$/)
  })
})

it('writes virtual files to disk with `debug.templates: \'write\'`', async () => {
  const [{ read, readme }, expected] = await Promise.all([generate({ debug: { templates: 'write' } }), generate()])
  expect(await read('virtual.mjs')).toBe('export default "secret"')
  expect(readme).toBe(expected.readme)
  expect(await read('types/build.d.ts')).toBe(await expected.read('types/build.d.ts'))
})
