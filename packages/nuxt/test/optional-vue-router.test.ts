import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'pathe'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildNuxt } from '@nuxt/kit'
import { loadNuxt } from '../src/index.ts'

vi.mock('vue-router/unplugin', () => { throw new Error('vue-router is not installed') })

it('prepares an app without pages when `vue-router` is not installed', async () => {
  const buildDir = await mkdtemp(join(tmpdir(), 'nuxt-optional-vue-router-'))
  onTestFinished(() => rm(buildDir, { recursive: true, force: true }))

  const cwd = fileURLToPath(new URL('./imports-preset-fixture', import.meta.url))
  const nuxt = await loadNuxt({ cwd, ready: true, overrides: { _prepare: true, buildDir } })
  onTestFinished(() => nuxt.close())
  await buildNuxt(nuxt)

  expect(nuxt.options.pages.enabled).toBe(false)
  expect(nuxt.vfs['#build/routes.mjs']).toContain('pagePaths = []')
})
