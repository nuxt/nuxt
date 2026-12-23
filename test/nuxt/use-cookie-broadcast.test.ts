/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick } from 'vue'
import type { EffectScope } from 'vue'
import type { CookieOptions } from '#app/composables/cookie'

vi.mock('#build/nuxt.config.mjs', async original => ({
  ...await original<Record<string, unknown>>(),
  cookieStore: false,
}))

function nextBroadcast (name: string) {
  return new Promise<void>((resolve) => {
    const probe = new BroadcastChannel(`nuxt:cookies:${name}`)
    probe.onmessage = () => {
      probe.close()
      setTimeout(resolve, 10)
    }
  })
}

describe('useCookie without cookieStore', () => {
  let scope: EffectScope

  afterEach(() => scope?.stop())

  it('keeps the value of a write that is not visible to the current document', async () => {
    scope = effectScope()
    const cookie = scope.run(() => useCookie('broadcast-scoped', { path: '/elsewhere' }))!

    const broadcast = nextBroadcast('broadcast-scoped')
    cookie.value = 'written'
    await nextTick()
    await broadcast

    expect(document.cookie).not.toContain('broadcast-scoped=')
    expect(cookie.value).toBe('written')
  })

  it('syncs a write that is not visible to the current document to other refs', async () => {
    scope = effectScope()
    const [writer, reader] = scope.run(() => [
      useCookie('broadcast-scoped-sync', { path: '/elsewhere' }),
      useCookie('broadcast-scoped-sync', { path: '/elsewhere' }),
    ])!

    const broadcast = nextBroadcast('broadcast-scoped-sync')
    writer.value = 'written'
    await nextTick()
    await broadcast

    expect(reader.value).toBe('written')

    const updated = nextBroadcast('broadcast-scoped-sync')
    $cookie.set('broadcast-scoped-sync', 'imperative', { path: '/elsewhere' })
    await updated
    expect(writer.value).toBe('imperative')
    expect(reader.value).toBe('imperative')

    const removed = nextBroadcast('broadcast-scoped-sync')
    $cookie.remove('broadcast-scoped-sync', { path: '/elsewhere' })
    await removed
    expect(writer.value).toBeUndefined()
    expect(reader.value).toBeUndefined()
  })

  it('resets the expiration timer on refreshCookie even when the value is unchanged', async () => {
    const waitForMessage = (name: string) => new Promise<void>((resolve) => {
      const probe = new BroadcastChannel(`nuxt:cookies:${name}`)
      probe.onmessage = () => {
        probe.close()
        queueMicrotask(resolve)
      }
    })

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    try {
      scope = effectScope()
      const cookie = scope.run(() => useCookie('broadcast-renew', { maxAge: 60 }))!

      const initial = waitForMessage('broadcast-renew')
      cookie.value = 'active'
      await nextTick()
      await initial

      vi.advanceTimersByTime(40_000)
      expect(cookie.value).toBe('active')

      const refreshed = waitForMessage('broadcast-renew')
      refreshCookie('broadcast-renew')
      await refreshed

      vi.advanceTimersByTime(40_000)
      expect(cookie.value).toBe('active')

      vi.advanceTimersByTime(20_000)
      expect(cookie.value).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([false, 'shallow'] as const)('does not overwrite local mutations from its own initial default broadcast (watch: %s)', async (watch) => {
    const name = `broadcast-local-${String(watch)}`
    scope = effectScope()
    const initial = nextBroadcast(name)
    const cookie = scope.run(() => useCookie(name, {
      serializer: 'json',
      default: () => ({ score: 0 }),
      watch,
    }))!

    cookie.value.score++
    await initial
    await nextTick()

    expect(cookie.value).toEqual({ score: 1 })
  })

  it.each([
    ['without a $cookie instance', () => undefined],
    ['with an instance from $cookie.create()', () => $cookie.create({ sameSite: 'lax' })],
    ['with a hand-written instance', () => ({
      options: {},
      has: (name: string) => $cookie.has(name),
      get: (name: string) => $cookie.get(name),
      set: (name: string, value: string | null | undefined) => $cookie.set(name, value),
      onChange: (name: string, callback: (value: any) => void, opts?: CookieOptions) => $cookie.onChange(name, callback, opts),
    })],
  ])('does not receive its own writes %s', async (title, createInstance) => {
    const name = `broadcast-echo-${title.replace(/[^a-z]+/gi, '-')}`
    const decode = vi.fn((value: string | null | undefined) => value)
    scope = effectScope()
    const cookie = scope.run(() => useCookie(name, { $cookie: createInstance(), decode }))!

    const own = nextBroadcast(name)
    cookie.value = 'own'
    await nextTick()
    await own
    expect(decode).not.toHaveBeenCalled()

    const other = nextBroadcast(name)
    $cookie.set(name, 'other')
    await other
    expect(decode).toHaveBeenCalledExactlyOnceWith('other')
    expect(cookie.value).toBe('other')
  })

  it('updates a readonly cookie with decode-only object values via BroadcastChannel', async () => {
    const name = 'broadcast-readonly-decode-only'
    scope = effectScope()
    const reader = scope.run(() => useCookie(name, {
      readonly: true,
      decode: value => value ? { raw: value } : undefined,
    }))!

    const first = nextBroadcast(name)
    $cookie.set(name, 'first')
    await first
    expect(reader.value).toEqual({ raw: 'first' })

    const second = nextBroadcast(name)
    $cookie.set(name, 'second')
    await second
    expect(reader.value).toEqual({ raw: 'second' })

    const removed = nextBroadcast(name)
    $cookie.remove(name)
    await removed
    expect(reader.value).toBeUndefined()
  })
})
