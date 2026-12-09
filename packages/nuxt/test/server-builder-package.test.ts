import { resolve } from 'pathe'
import { describe, expect, it } from 'vitest'
import type { Nitro } from 'nitropack/types'

import { loadNuxt } from '../src/index.ts'

const fixtureDir = resolve(import.meta.dirname, '../../test/fixtures/minimal')

async function loadWithServerBuilder (builder: string) {
  let nitro: Nitro | undefined
  const nuxt = await loadNuxt({
    cwd: fixtureDir,
    ready: true,
    overrides: {
      server: { builder },
      hooks: {
        'nitro:init' (instance) {
          nitro = instance
        },
      },
    },
  })
  return { nuxt, nitro: nitro! }
}

describe('the server builder package', () => {
  it.each(['@nuxt/nitro-server', '@nuxt/nitropack-server'])('builds the server with the Nitro v2 builder configured as `%s`', async (builder) => {
    const { nuxt, nitro } = await loadWithServerBuilder(builder)
    try {
      expect(nuxt.options.server.builder).toBe(builder)
      expect(nuxt.serverBuild.buildsSeparately).toBe(true)
      expect(nitro.options.rootDir.startsWith(fixtureDir)).toBe(true)
    } finally {
      await nuxt.close()
    }
  }, 60_000)

  it('runs the same builder under both names', async () => {
    const [alias, builder] = await Promise.all([
      import('@nuxt/nitro-server'),
      import('@nuxt/nitropack-server'),
    ])

    expect(typeof builder.bundle).toBe('function')
    expect(alias.bundle).toBe(builder.bundle)
  })
})
