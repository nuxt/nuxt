import type { Nuxt } from '@nuxt/schema'
import type { Nitro } from 'nitro/types'
import { fileURLToPath } from 'node:url'
import { resolveModulePath } from 'exsolve'
import { dirname, join } from 'pathe'
import { describe, expect, it } from 'vitest'
import { NitroDevExternalsPlugin } from '../src/vite.ts'

const nitroDir = dirname(resolveModulePath('nitro/package.json', { from: import.meta.url }))
const distDir = fileURLToPath(new URL('../src/', import.meta.url))

function resolveId (importer: string | undefined, { runner, noExternals }: { runner?: string, noExternals?: boolean } = {}) {
  const nuxt = { options: { rootDir: distDir, modulesDir: [], nitro: {} } } as unknown as Nuxt
  const plugin = NitroDevExternalsPlugin(nuxt, { options: { devServer: { runner }, noExternals } } as unknown as Nitro)
  return (plugin.resolveId as unknown as { handler: (id: string, importer?: string) => string | undefined }).handler('h3', importer)
}

describe('NitroDevExternalsPlugin', () => {
  const h3 = resolveModulePath('h3', { from: nitroDir })

  it.each([undefined, '\0virtual', '#nitro/virtual/routing', join(nitroDir, 'dist/runtime/internal/app.mjs')])('resolves a runtime dependency imported by %j from nitro', (importer) => {
    expect(resolveId(importer)).toBe(h3)
  })

  it.each(['/project/server/routes/index.ts', '/project/node_modules/dep/index.mjs', join(nitroDir, 'node_modules/dep/index.mjs')])('leaves the import of %s to resolve from its importer', (importer) => {
    expect(resolveId(importer)).toBeUndefined()
  })

  it('does nothing when the dev server does not run in Node', () => {
    expect(resolveId('\0virtual', { runner: 'miniflare' })).toBeUndefined()
  })

  it('does nothing when Nitro bundles every dependency', () => {
    expect(resolveId('\0virtual', { noExternals: true })).toBeUndefined()
  })
})
