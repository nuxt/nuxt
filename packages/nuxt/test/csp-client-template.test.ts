import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadNuxt } from 'nuxt'
import type { NuxtConfig } from '@nuxt/schema'

async function getClientHead (overrides: NuxtConfig) {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), 'nuxt-csp-')))
  const nuxt = await loadNuxt({ cwd, overrides })
  try {
    const template = nuxt.options.build.templates.find(template => template.filename === 'unhead-client.mjs')!
    return await template.getContents!({ nuxt, app: nuxt.apps.default!, options: {} })
  } finally {
    await nuxt.close()
    await rm(cwd, { recursive: true, force: true })
  }
}

it.each<[string, NonNullable<NuxtConfig['builder']>, boolean]>([
  ['vite', 'vite', false],
  ['a custom builder', { bundle: () => Promise.resolve() }, false],
  ['webpack', 'webpack', true],
  ['rspack', 'rspack', true],
  ['rsbuild', 'rsbuild', true],
])('sets the nonce of webpack styles with %s: %s', { timeout: 60_000 }, async (_, builder, expected) => {
  const contents = await getClientHead({ builder, csp: true })
  expect(contents).toContain('cspHeadPlugin(')
  expect(contents.includes('__webpack_nonce__')).toBe(expected)
})

it.each<[NonNullable<NuxtConfig['csp']>, boolean]>([
  [true, true],
  [{ reportOnly: true }, false],
  [{ directives: { 'style-src': ['\'self\'', '\'unsafe-inline\''] } }, false],
])('adopts late styles only when the policy would block them, with `csp: %j`: %s', { timeout: 60_000 }, async (csp, expected) => {
  expect(await getClientHead({ csp })).toContain(`cspHeadPlugin(${expected})`)
})
