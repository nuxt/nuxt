import { describe, expect, it } from 'vitest'
import type { Nuxt } from '@nuxt/schema'
import { runWithNuxtContext } from '@nuxt/kit'
import { createServerBuild } from '@nuxt/kit/internal'

import { ssr, ssrEnvironment } from '../src/shared/server.ts'

function createNuxt (buildsSeparately: boolean) {
  const options = { dev: false, builder: '@nuxt/vite-builder', buildDir: '/project/.nuxt', rootDir: '/project', build: { transpile: [] }, sourcemap: { server: false } } as unknown as Nuxt['options']
  const serverBuild = { ...createServerBuild(options), name: 'custom', label: 'Custom', buildsSeparately }
  return { options, serverBuild } as unknown as Nuxt
}

describe('ssr environment', () => {
  it('does not externalise internal Nitro paths for separately built servers', () => {
    const nuxt = createNuxt(true)
    runWithNuxtContext(nuxt, () => {
      const environment = ssrEnvironment(nuxt, 'entry.mjs', {})
      for (const external of [ssr(nuxt).external, environment.build.rolldownOptions.external]) {
        expect(external).toContain('nitro/runtime-config')
        expect(external).not.toContain('#internal/nitro')
        expect(external).not.toContain('#internal/nitro/utils')
      }
      expect(environment.build.rolldownOptions.external).toContain('nitropack/runtime')
    })
  })
})
