import { rm } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildNuxt, loadNuxt } from '@nuxt/kit'
import { writeFiles } from './utils.ts'

const fixtureDir = fileURLToPath(new URL('../../../test/fixtures-temp/vite-warmup-budget', import.meta.url))

describe('dev server warmup', () => {
  beforeAll(async () => {
    await writeFiles(fixtureDir, { 'app/app.vue': '<template><div/></template>' })
  }, 30000)

  afterAll(async () => {
    await rm(fixtureDir, { recursive: true, force: true })
  })

  it('should warm the client graph when the server graph uses up the budget', async () => {
    const warmed = new Set<string>()
    let elapsed = 0
    const now = performance.now.bind(performance)
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now() + elapsed)

    const nuxt = await loadNuxt({
      cwd: fixtureDir,
      dev: true,
      overrides: {
        test: false,
        devtools: { enabled: false },
        vite: {
          plugins: [{
            name: 'test:slow-server-graph',
            transform (_code, id) {
              if (!id.endsWith('/app/app.vue')) { return }
              warmed.add(this.environment.name)
              // stands in for a server graph that takes longer to transform than the whole budget
              if (this.environment.name === 'ssr') { elapsed += 60_000 }
            },
          }],
        },
      },
    })

    try {
      await buildNuxt(nuxt)
      await expect.poll(() => [...warmed].sort(), { timeout: 20000 }).toEqual(['client', 'ssr'])
    } finally {
      await nuxt.close()
      clock.mockRestore()
    }
  }, 60000)
})
