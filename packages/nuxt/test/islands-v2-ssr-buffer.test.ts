import { describe, expect, it, vi } from 'vitest'

import type { SSRBuffer } from '../src/app/components/ssr-buffer.ts'
import { unroll } from '../src/islands-v2/runtime/ssr/buffer.ts'

describe('unroll', () => {
  it('returns a string synchronously when nothing is async', () => {
    expect(unroll(['a', ['b', ['c']], 'd'])).toBe('abcd')
  })

  it('unrolls thousands of async items, nested ones included, in order', async () => {
    const buffer: SSRBuffer = []
    let expected = ''
    for (let i = 0; i < 5000; i++) {
      buffer.push(`<a${i}>`, Promise.resolve([`<p${i}>`, [Promise.resolve([`<n${i}>`])]]), [`<s${i}>`])
      expected += `<a${i}><p${i}><n${i}><s${i}>`
    }
    expect(await unroll(buffer)).toBe(expected)
  })

  it('never copies the rest of an async buffer per item', async () => {
    const buffer: SSRBuffer = []
    for (let i = 0; i < 3000; i++) { buffer.push(Promise.resolve([`<p${i}>`]), `<s${i}>`) }
    let copied = 0
    const count = (method: 'slice' | 'concat') => {
      const original = Array.prototype[method] as (...args: unknown[]) => unknown[]
      return vi.spyOn(Array.prototype, method).mockImplementation(function (this: unknown[], ...args: unknown[]) {
        const result = original.apply(this, args)
        copied += result.length
        return result
      })
    }
    const spies = [count('slice'), count('concat')]
    try {
      await unroll(buffer)
    } finally {
      for (const spy of spies) { spy.mockRestore() }
    }
    // A copy per awaited item would copy about `length² / 4` items.
    expect(copied).toBeLessThan(buffer.length)
  })

  it('includes items pushed while an earlier item is awaited', async () => {
    const buffer: SSRBuffer = ['a']
    buffer.push(Promise.resolve().then(() => {
      buffer.push('c')
      return ['b']
    }))
    expect(await unroll(buffer)).toBe('abc')
  })

  it('rejects with the first rejection in buffer order', async () => {
    const second = Promise.reject(new Error('second'))
    second.catch(() => {})
    const first = new Promise<SSRBuffer>((_, reject) => setTimeout(() => reject(new Error('first'))))
    await expect(unroll(['a', first, second])).rejects.toThrow('first')
  })
})
