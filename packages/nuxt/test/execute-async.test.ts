import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { executeAsync } from '../src/app/internal/execute-async'
import { getNuxtAppCtx } from '../src/app/nuxt'
import type { NuxtApp } from '../src/app/nuxt'

describe('executeAsync', () => {
  beforeAll(() => { vi.stubGlobal('__NUXT_ASYNC_CONTEXT__', false) })
  afterAll(() => { vi.unstubAllGlobals() })

  it('should resolve a thenable to its value', async () => {
    const [awaitable, restore] = executeAsync(() => ({ then (resolve: (value: number) => void) { resolve(42) } }) as unknown as Promise<number>)
    const value = await awaitable
    restore()
    expect(value).toBe(42)
  })

  it('should rethrow a rejection from the restore function', async () => {
    const error = new Error('rejected')
    const [awaitable, restore] = executeAsync(() => Promise.reject(error))
    await expect(awaitable).resolves.toBeUndefined()
    expect(restore).toThrow(error)
  })

  it.each([
    ['resolved', () => Promise.resolve()],
    ['rejected', () => Promise.reject(new Error('rejected'))],
  ])('should only restore the nuxt context until the code after a %s await yields', async (_, fn) => {
    const ctx = getNuxtAppCtx()
    const nuxtApp = {} as NuxtApp
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const seen: unknown[] = []

    const run = ctx.callAsync(nuxtApp, async () => {
      const [awaitable, restore] = executeAsync(fn)
      awaitable.then(() => { seen.push(ctx.tryUse()) })
      await awaitable
      try {
        restore()
      } finally {
        seen.push(ctx.tryUse())
      }
      await gate
    }).catch(() => {})

    await new Promise(resolve => setTimeout(resolve))
    seen.push(ctx.tryUse())
    release()
    await run

    expect(seen).toEqual([null, nuxtApp, null])
  })
})
