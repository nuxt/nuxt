import { rm } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildNuxt, loadNuxt } from '@nuxt/kit'
import { writeFiles } from './utils.ts'

const fixtureDir = fileURLToPath(new URL('../../../test/fixtures-temp/vite-warmup-budget', import.meta.url))

describe('dev server warmup', () => {
  beforeAll(async () => {
    await writeFiles(fixtureDir, {
      'app/app.vue': '<script setup lang="ts">\nconst load = () => import("./after-budget")\n</script>\n<template><button @click="load">load</button></template>',
      'app/after-budget.ts': 'export const value = 1\n',
    })
  }, 30000)

  afterAll(async () => {
    await rm(fixtureDir, { recursive: true, force: true, maxRetries: 3 })
  })

  async function runWarmup (serverAdvanceMs: number) {
    const warmed = new Set<string>()
    let serverTransformedAfterBudget = false
    let advanced = false
    let elapsed = 0
    let ticks = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed + (++ticks) * 1e-4)
    let nuxt: Awaited<ReturnType<typeof loadNuxt>> | undefined

    try {
      nuxt = await loadNuxt({
        cwd: fixtureDir,
        dev: true,
        overrides: {
          compatibilityDate: 'latest',
          test: false,
          devtools: { enabled: false },
          // the server also loads the app when it starts, which is not limited by the budget
          experimental: { nativeDevRuntime: false },
          vite: {
            plugins: [{
              name: 'test:slow-server-graph',
              transform (_code, id) {
                if (this.environment.name === 'ssr' && id.endsWith('/app/after-budget.ts')) {
                  serverTransformedAfterBudget = true
                }
                if (!id.endsWith('/app/app.vue')) { return }
                warmed.add(this.environment.name)
                if (this.environment.name === 'ssr' && !advanced) {
                  advanced = true
                  elapsed += serverAdvanceMs
                }
              },
            }],
          },
        },
      })

      await buildNuxt(nuxt)
      await expect.poll(() => [...warmed].sort(), { timeout: 20000 }).toEqual(['client', 'ssr'])
      return { serverTransformedAfterBudget }
    } finally {
      try {
        await nuxt?.close()
      } finally {
        clock.mockRestore()
      }
    }
  }

  it('should warm the client graph when the server graph uses up the budget', async () => {
    await runWarmup(60_000)
  }, 60000)

  it('should stop the server crawl at the reserved client budget', async () => {
    const { serverTransformedAfterBudget } = await runWarmup(19_000)
    expect(serverTransformedAfterBudget).toBe(false)
  }, 60000)
})
