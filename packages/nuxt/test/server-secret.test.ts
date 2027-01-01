import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { deriveSecret } from '../src/server/index'

const runtimeConfig = vi.hoisted(() => ({ appSecret: '' as unknown }))

vi.mock('nuxt/internal/server-runtime-config', () => ({
  useRuntimeConfig: () => runtimeConfig,
}))

describe('`deriveSecret`', () => {
  beforeEach(() => {
    runtimeConfig.appSecret = 'a'.repeat(32)
  })

  it('resolves 32 hex-encoded bytes, the same for a purpose and different across purposes', async () => {
    const [a, b, c] = await Promise.all([deriveSecret('one'), deriveSecret('one'), deriveSecret('two')])
    expect(a).toMatch(/^[\da-f]{64}$/)
    expect(a).toBe(b)
    expect(a).not.toBe(c)
  })

  it('pins the derived secret output so existing sessions stay valid across releases', async () => {
    runtimeConfig.appSecret = '0123456789abcdef'.repeat(4)
    expect(await deriveSecret('nuxt-session:nuxt-session')).toBe('34378ca612371522f50a03de264e2bd9c1a0c2a3c28b12542de0a4f468bdc7ff')
  })

  it.for([[''], ['short'], ['a'.repeat(31)], [undefined], [42]])('rejects an unusable `appSecret`: %j', async ([value]) => {
    runtimeConfig.appSecret = value
    await expect(deriveSecret('purpose')).rejects.toMatchObject({
      status: 500,
      unhandled: true,
      message: expect.stringContaining('NUXT_APP_SECRET'),
    })
  })

  it('accepts an `appSecret` of exactly 32 characters', async () => {
    runtimeConfig.appSecret = 'a'.repeat(32)
    await expect(deriveSecret('boundary')).resolves.toMatch(/^[\da-f]{64}$/)
  })

  it('rejects a non-string `purpose`', async () => {
    await expect(deriveSecret(undefined as unknown as string)).rejects.toThrow(TypeError)
    await expect(deriveSecret(null as unknown as string)).rejects.toThrow(TypeError)
  })

  it('caches derived secrets per `appSecret` and `purpose`', async () => {
    const purpose = `cached-purpose-${Math.random()}`
    const deriveBits = vi.spyOn(globalThis.crypto.subtle, 'deriveBits')
    try {
      const first = await deriveSecret(purpose)
      deriveBits.mockClear()
      expect(await deriveSecret(purpose)).toBe(first)
      expect(deriveBits).not.toHaveBeenCalled()

      runtimeConfig.appSecret = 'b'.repeat(32)
      const rotated = await deriveSecret(purpose)
      expect(rotated).not.toBe(first)
      expect(deriveBits).toHaveBeenCalledTimes(1)
    } finally {
      deriveBits.mockRestore()
    }
  })
})

describe('`deriveSecret` in development', () => {
  afterEach(() => {
    delete process.env.NUXT_APP_SECRET_GENERATED
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  async function load () {
    vi.stubGlobal('__TEST_DEV__', true)
    vi.resetModules()
    return (await import('../src/server/secret')).deriveSecret
  }

  it('warns once per process when the generated secret is used', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const derive = await load()
    runtimeConfig.appSecret = '0123456789abcdef'.repeat(4)
    process.env.NUXT_APP_SECRET_GENERATED = '1'

    await derive('one')
    await derive('two')

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]!.join(' ')).toContain('NUXT_B5028')
  })

  it('does not warn for a configured secret', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const derive = await load()
    runtimeConfig.appSecret = '0123456789abcdef'.repeat(4)

    await derive('one')

    expect(warn).not.toHaveBeenCalled()
  })
})
