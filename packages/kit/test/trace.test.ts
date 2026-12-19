import type { Nuxt } from 'nuxt/schema'
import { describe, expect, it, vi } from 'vitest'

import { runWithNuxtContext } from '../src/context.ts'
import { getUserCaller } from '../src/internal/trace.ts'

vi.mock('errx', () => ({
  captureStackTrace: () => [
    { source: new URL('../src/internal/esm.ts', import.meta.url).href, line: 1, column: 1 },
    { source: 'file:///project/src/modules/deprecated.ts', line: 4, column: 7 },
  ],
}))

const mockNuxt = (dev: boolean) => ({ options: { dev } }) as Nuxt

describe('getUserCaller', () => {
  it('should report the first frame outside kit', () => {
    expect(runWithNuxtContext(mockNuxt(true), () => getUserCaller())).toEqual({
      source: '/project/src/modules/deprecated.ts',
      line: 4,
      column: 7,
    })
  })

  it('should not trace outside a dev context', () => {
    expect(runWithNuxtContext(mockNuxt(false), () => getUserCaller())).toBeNull()
    expect(getUserCaller()).toBeNull()
  })
})
