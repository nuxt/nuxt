import { join } from 'pathe'
import { describe, expect, it } from 'vitest'
import { loadNuxt } from '@nuxt/kit'
import { createRsbuild } from '@rsbuild/core'

import { resolveRsbuildConfig } from '../src/config.ts'

const repoRoot = join(import.meta.dirname, '../../..')

describe('rsbuild module directories', () => {
  it('searches the dependencies of nuxt\'s packages and of the builder', async () => {
    const nuxt = await loadNuxt({ cwd: join(repoRoot, 'test/fixtures/minimal'), overrides: { builder: 'rsbuild' } })
    try {
      const config = await resolveRsbuildConfig(nuxt)
      const configs = await (await createRsbuild({ cwd: nuxt.options.rootDir, config })).initConfigs()

      expect(configs).toHaveLength(2)
      for (const { resolve, resolveLoader } of configs) {
        // imported by generated virtual modules, but not linked at the project root by pnpm
        expect(resolve?.modules).toContain(join(repoRoot, 'packages/nitro-server/node_modules'))
        expect(resolve?.modules).toContain(join(repoRoot, 'packages/rsbuild/node_modules'))
        expect(resolveLoader?.modules).toContain(join(repoRoot, 'packages/rsbuild/node_modules'))
      }
    } finally {
      await nuxt.close()
    }
  }, 60_000)
})
