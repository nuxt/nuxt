import { describe, expect, it, vi } from 'vitest'
import { resolve } from 'pathe'
import { loadNuxt } from '@nuxt/kit'
import { useServerBuild } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import type { NitroConfig } from 'nitro/types'

vi.mock('../package.json', async (importOriginal) => {
  const pkg = await importOriginal<{ default: Record<string, unknown> }>()
  return { default: { ...pkg.default, name: '@nuxt/nitro-server-nightly' } }
})

const fixtureDir = resolve(import.meta.dirname, '../../../test/fixtures/minimal')

describe('h3 v1 app shim', () => {
  it('aliases the public `@nuxt/nitro-server/h3` specifier whatever the package is published as', async () => {
    let nitroConfig: NitroConfig | undefined
    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      ready: true,
      overrides: {
        _nitroMajor: 3,
        nitroLegacy: { h3: false },
        modules: [(_options: unknown, nuxt: Nuxt) => {
          nuxt._version = '4.0.0'
          useServerBuild(nuxt).buildsSeparately = true
        }],
        hooks: {
          'nitro:config' (config) {
            nitroConfig = config
          },
        },
      },
    })
    try {
      expect(nitroConfig!.alias!['@nuxt/nitro-server/h3']).toMatch(/nitro-compat\/\w+\/runtime\/h3-v1-app\.[mt]s$/)
      expect(nitroConfig!.alias).not.toHaveProperty(['@nuxt/nitro-server-nightly/h3'])
    } finally {
      await nuxt.close()
    }
  })
})
