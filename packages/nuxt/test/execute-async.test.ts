import { describe, expect, it } from 'vitest'
import { executeAsync } from '../src/app/internal/execute-async'

describe('executeAsync', () => {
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
})
