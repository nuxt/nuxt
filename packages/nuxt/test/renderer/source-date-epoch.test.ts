import { afterEach, describe, expect, it, vi } from 'vitest'

import { resolveSourceDateEpoch } from '../../src/runtime/server/renderer/source-date-epoch.ts'

describe('resolveSourceDateEpoch', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('should return nothing without SOURCE_DATE_EPOCH', () => {
    vi.stubEnv('SOURCE_DATE_EPOCH', undefined)
    expect(resolveSourceDateEpoch()).toBeUndefined()
  })

  it('should use SOURCE_DATE_EPOCH in seconds', () => {
    vi.stubEnv('SOURCE_DATE_EPOCH', '1700000000')
    expect(resolveSourceDateEpoch()).toBe(1_700_000_000_000)
  })

  it.each(['', 'abc', '-1', '1.5', '1e9', '99999999999999999999'])('should ignore an invalid SOURCE_DATE_EPOCH %j', (value) => {
    vi.stubEnv('SOURCE_DATE_EPOCH', value)
    expect(resolveSourceDateEpoch()).toBeUndefined()
  })
})
