import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { expect, it, onTestFinished } from 'vitest'
import { join, resolve } from 'pathe'
import { addTemplate } from '@nuxt/kit'

import { loadNuxt } from '../src/index.ts'
import { createApp, generateApp } from '../src/core/app.ts'

it('lists virtual files in the build directory README, without their contents', async () => {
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
      hooks: {
        'app:templates': (app) => {
          app.templates.push({ filename: 'from-hook.mjs', getContents: () => '' })
        },
      },
    },
  })
  onTestFinished(() => nuxt.close())
  await generateApp(nuxt, nuxt.apps.default = createApp(nuxt))

  const readme = await readFile(join(buildDir, 'README.md'), 'utf8')
  expect(readme).toMatch(/### nuxt\n\n(?:- .+\n)*- `#build\/paths\.mjs`\n/)
  expect(readme).toMatch(/### .+build-dir-readme\.test\.ts\n\n- `#build\/virtual\.mjs`\n/)
  expect(readme).toContain('### other\n\n- `#build/from-hook.mjs`\n')
  expect(readme).not.toContain('written.mjs')
  expect(readme).not.toContain('.d.ts')
  expect(readme).not.toContain('secret')
})
