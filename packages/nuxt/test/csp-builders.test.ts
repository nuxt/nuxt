import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadNuxt } from 'nuxt'
import type { NuxtConfig } from '@nuxt/schema'

it.each<[string, NonNullable<NuxtConfig['builder']>, boolean]>([
  ['vite', 'vite', false],
  ['a custom builder', { bundle: () => Promise.resolve() }, false],
  ['webpack', 'webpack', true],
  ['rspack', 'rspack', true],
  ['rsbuild', 'rsbuild', true],
])('sets the nonce of webpack styles with %s: %s', { timeout: 60_000 }, async (_, builder, expected) => {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-csp-')))
  const nuxt = await loadNuxt({ cwd, overrides: { builder, csp: true } })
  try {
    const template = nuxt.options.build.templates.find(template => template.filename === 'unhead-client.mjs')!
    const contents = await template.getContents!({ nuxt, app: nuxt.apps.default!, options: {} })
    expect(contents).toContain('cspHeadPlugin(')
    expect(contents.includes('__webpack_nonce__')).toBe(expected)
  } finally {
    await nuxt.close()
    await rm(cwd, { recursive: true, force: true })
  }
})
