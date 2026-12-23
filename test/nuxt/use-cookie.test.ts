/// <reference path="../fixtures/basic/.nuxt/nuxt.d.ts" />

import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { computed, effectScope, nextTick, ref } from 'vue'
import { withDiagnostics } from '../capture-console.ts'

const MAX_TIMEOUT_DELAY = 2_147_483_647

describe('useCookie', () => {
  it('should watch custom cookie refs', async () => {
    const user = useCookie('userInfo', {
      serializer: 'json',
      default: () => ({ score: -1 }),
      maxAge: 60 * 60,
    })
    const computedVal = computed(() => user.value.score)
    expect(computedVal.value).toBe(-1)
    await nextTick()
    expect(document.cookie).toContain('userInfo=' + encodeURIComponent('{"score":-1}'))
    user.value.score++
    expect(computedVal.value).toBe(0)
    await nextTick()
    expect(document.cookie).toContain('userInfo=' + encodeURIComponent('{"score":0}'))
  })

  it('should not re-read `document.cookie` for every call', async () => {
    document.cookie = 'read-count-a=1'
    document.cookie = 'read-count-b=2'

    let target: any = document
    let descriptor: PropertyDescriptor | undefined
    while (target && !descriptor) {
      descriptor = Object.getOwnPropertyDescriptor(target, 'cookie')
      if (!descriptor) { target = Object.getPrototypeOf(target) }
    }

    let reads = 0
    let writes = 0
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get () {
        reads++
        return descriptor!.get!.call(document)
      },
      set (value) {
        writes++
        descriptor!.set!.call(document, value)
      },
    })

    try {
      for (let i = 0; i < 10; i++) {
        useCookie('read-count-a')
        useCookie('read-count-b')
        useCookie('read-count-absent-' + i)
      }
      expect(reads).toBe(1)
      expect(writes).toBe(0)

      for (let i = 0; i < 10; i++) {
        useCookie('read-count-default', { default: () => 'value' })
      }
      expect(reads).toBe(1)
      expect(writes).toBe(1)

      useCookie('read-count-scoped', { default: () => 'value', domain: 'example.com' })
      useCookie('read-count-a')
      expect(reads).toBe(2)

      // a cookie with the same name can survive a write scoped to the current domain
      useCookie('read-count-current-domain', { default: () => 'value', domain: location.hostname })
      useCookie('read-count-a')
      expect(reads).toBe(3)

      await nextTick()
      useCookie('read-count-a')
      expect(reads).toBe(4)
    } finally {
      delete (document as any).cookie
    }
  })

  it('should invalidate the cached cookie jar after a write', async () => {
    const cookie = useCookie<string>('invalidate-me', { default: () => 'initial' })
    expect(useCookie<string>('invalidate-me').value).toBe('initial')

    cookie.value = 'updated'
    await nextTick()
    expect(useCookie<string>('invalidate-me').value).toBe('updated')
  })

  it('should not read a cookie excluded by `filter`', () => {
    document.cookie = 'filtered-out=set'

    let decodeCallCount = 0
    const cookie = useCookie<string>('filtered-out', {
      default: () => 'default',
      filter: () => false,
      decode (value) {
        decodeCallCount++
        return value
      },
    })
    expect(cookie.value).toBe('default')
    expect(decodeCallCount).toBe(0)
  })

  it('cookie decode function should be invoked once', () => {
    // Pre-set cookies
    document.cookie = 'foo=Foo'
    document.cookie = 'bar=%7B%22s2%22%3A0%7D'
    document.cookie = 'baz=%7B%22s2%22%3A0%7D'

    let barCallCount = 0
    const bazCookie = useCookie<{ s2: number }>('baz', {
      default: () => ({ s2: -1 }),
      decode (value) {
        barCallCount++
        return JSON.parse(decodeURIComponent(value))
      },
    })
    bazCookie.value.s2++
    expect(bazCookie.value.s2).toEqual(1)
    expect(barCallCount).toBe(1)

    let quxCallCount = 0
    const quxCookie = useCookie<{ s3: number }>('qux', {
      default: () => ({ s3: -1 }),
      filter: key => key === 'bar' || key === 'baz',
      decode (value) {
        quxCallCount++
        return JSON.parse(decodeURIComponent(value))
      },
    })
    quxCookie.value.s3++
    expect(quxCookie.value.s3).toBe(0)
    expect(quxCallCount).toBe(0)
  })

  it('should not watch custom cookie refs when shallow', () => {
    for (const value of ['shallow', false] as const) {
      const user = useCookie('shallowUserInfo', {
        serializer: 'json',
        default: () => ({ score: -1 }),
        maxAge: 60 * 60,
        watch: value,
      })
      const computedVal = computed(() => user.value.score)
      expect(computedVal.value).toBe(-1)
      user.value.score++
      expect(computedVal.value).toBe(-1)
    }
  })

  it('should set cookie value when called on client', () => {
    useCookie('cookie-watch-false', { default: () => 'foo', watch: false })
    expect(document.cookie).toContain('cookie-watch-false=foo')

    useCookie('cookie-watch-true', { default: () => 'foo', watch: true })
    expect(document.cookie).toContain('cookie-watch-true=foo')
  })

  it('should not write a readonly cookie with a default value on client', () => {
    const cookie = useCookie('cookie-readonly', { default: () => 'foo', readonly: true })
    expect(cookie.value).toBe('foo')
    expect(document.cookie).not.toContain('cookie-readonly')
  })

  it('should only write an initial cookie when there is something to persist or clear', async () => {
    document.cookie = 'present-expired=value; Path=/'
    document.cookie = 'present-null=null; Path=/'
    await nextTick()

    let target: any = document
    let descriptor: PropertyDescriptor | undefined
    while (target && !descriptor) {
      descriptor = Object.getOwnPropertyDescriptor(target, 'cookie')
      if (!descriptor) { target = Object.getPrototypeOf(target) }
    }

    const writes: string[] = []
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get () {
        return descriptor!.get!.call(document)
      },
      set (value: string) {
        writes.push(value)
        descriptor!.set!.call(document, value)
      },
    })

    try {
      const scope = effectScope()
      scope.run(() => {
        useCookie('absent-null-default', { default: () => null })
        useCookie('absent-undefined-default', { default: () => undefined })
        useCookie('absent-ref-null-default', { default: () => ref(null) })
        useCookie('absent-ref-undefined-default', { default: () => ref(undefined) })
      })
      expect(writes).toEqual([])
      scope.stop()
      expect(writes).toEqual([])

      useCookie('present-expired', { maxAge: 0, default: () => 'value' })
      useCookie('present-null', { serializer: 'json' })
      useCookie('absent-expired-with-default', { maxAge: 0, default: () => 'value' })
      expect(writes).toEqual([
        'present-expired=; Max-Age=0; Path=/',
        'present-null=; Max-Age=0; Path=/',
        'absent-expired-with-default=; Max-Age=0; Path=/',
      ])
    } finally {
      delete (document as any).cookie
    }
  })

  it('should re-write cookie on same-value assignment when refresh is true', async () => {
    const { nextTick } = await import('vue')

    document.cookie = 'refresh-test=initial; Max-Age=3600'
    const cookie = useCookie('refresh-test', {
      maxAge: 3600,
      refresh: true,
    })
    expect(cookie.value).toBe('initial')

    // Assign the same value — should still trigger a cookie write
    cookie.value = 'initial'
    await nextTick()

    expect(document.cookie).toContain('refresh-test=initial')
  })

  it('should not re-write CookieStore updates when refresh is true', async () => {
    const name = 'refresh-cookiestore-test'
    const scope = effectScope()
    const cookie = scope.run(() => useCookie(name, { maxAge: 3600, refresh: true }))!

    let target: any = document
    let descriptor: PropertyDescriptor | undefined
    while (target && !descriptor) {
      descriptor = Object.getOwnPropertyDescriptor(target, 'cookie')
      if (!descriptor) { target = Object.getPrototypeOf(target) }
    }

    const writes: string[] = []
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get () {
        return descriptor!.get!.call(document)
      },
      set (value: string) {
        if (value.startsWith(`${name}=`)) { writes.push(value) }
        descriptor!.set!.call(document, value)
      },
    })

    try {
      cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed: [{ name, value: 'received' }], deleted: [] }))
      expect(cookie.value).toBe('received')
      await nextTick()
      await nextTick()
      expect(writes).toEqual([])

      const value = cookie.value
      cookie.value = value
      await nextTick()
      expect(writes).toHaveLength(1)
      expect(writes[0]).toContain(`${name}=received`)

      cookie.value = 'disposed'
      scope.stop()
      expect(writes).toHaveLength(2)
      expect(writes[1]).toContain(`${name}=disposed`)
    } finally {
      scope.stop()
      delete (document as any).cookie
    }
  })

  it('should write an assignment made straight after a CookieStore update when refresh is true', async () => {
    const name = 'refresh-cookiestore-assign-test'
    const scope = effectScope()
    const cookie = scope.run(() => useCookie(name, { maxAge: 3600, refresh: true }))!

    cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed: [{ name, value: 'received' }], deleted: [] }))
    await nextTick()
    cookie.value = 'local'
    for (let i = 0; i < 4; i++) { await nextTick() }
    expect(document.cookie).toContain(`${name}=local`)

    scope.stop()
  })

  it('should not re-write cookie on same-value assignment when refresh is false', async () => {
    const { nextTick } = await import('vue')

    document.cookie = 'no-refresh-test=original'
    const cookie = useCookie('no-refresh-test', {
      maxAge: 3600,
      refresh: false,
    })
    expect(cookie.value).toBe('original')

    // Clear document.cookie to detect if a write happens
    document.cookie = 'no-refresh-test=; Max-Age=0'
    expect(document.cookie).not.toContain('no-refresh-test=original')

    // Assign the same value — should NOT trigger a cookie write
    cookie.value = 'original'
    await nextTick()

    expect(document.cookie).not.toContain('no-refresh-test=original')
  })

  it('should never write a readonly cookie, even when refresh is true', async () => {
    const { nextTick } = await import('vue')

    document.cookie = 'readonly-refresh-test=original'
    const cookie = useCookie('readonly-refresh-test', {
      maxAge: 3600,
      readonly: true,
      refresh: true,
    })
    expect(cookie.value).toBe('original')

    // Clear document.cookie to detect if a write happens
    document.cookie = 'readonly-refresh-test=; Max-Age=0'
    expect(document.cookie).not.toContain('readonly-refresh-test=original')

    ;(cookie as any).value = 'stray-write'
    expect(cookie.value).toBe('stray-write')
    await nextTick()

    expect(document.cookie).not.toContain('readonly-refresh-test=stray-write')
  })

  it('should re-evaluate expires getter on each cookie write', async () => {
    const { nextTick } = await import('vue')
    let callCount = 0
    const cookie = useCookie('expires-getter', {
      expires: () => {
        callCount++
        return new Date(Date.now() + 60_000)
      },
    })

    // Initial write of default/undefined may or may not happen; start from a known count
    const baseline = callCount
    cookie.value = 'first'
    await nextTick()
    expect(callCount).toBeGreaterThan(baseline)

    const afterFirst = callCount
    cookie.value = 'second'
    await nextTick()
    expect(callCount).toBeGreaterThan(afterFirst)
    expect(document.cookie).toContain('expires-getter=second')
  })

  it('should re-evaluate expires getter on same-value assignment when refresh is true', async () => {
    const { nextTick } = await import('vue')
    let callCount = 0
    document.cookie = 'expires-refresh=token'
    const cookie = useCookie('expires-refresh', {
      refresh: true,
      expires: () => {
        callCount++
        return new Date(Date.now() + 60_000)
      },
    })
    expect(cookie.value).toBe('token')

    document.cookie = 'expires-refresh=; Max-Age=0'
    expect(document.cookie).not.toContain('expires-refresh=token')

    const baseline = callCount
    cookie.value = 'token'
    await nextTick()
    expect(callCount).toBeGreaterThan(baseline)
    expect(document.cookie).toContain('expires-refresh=token')
  })

  it('should support a static Date for expires without a getter', async () => {
    const { nextTick } = await import('vue')
    const cookie = useCookie('expires-static', {
      expires: new Date(Date.now() + 60_000),
    })
    cookie.value = 'static-value'
    await nextTick()
    expect(document.cookie).toContain('expires-static=static-value')
  })

  it('should not treat an expires getter returning undefined as expired', () => {
    const cookie = useCookie('expires-undefined-getter', {
      default: () => 'fallback',
      expires: () => undefined,
    })
    expect(cookie.value).toBe('fallback')
  })

  it('should report a cookie that cannot be serialized', () => {
    withDiagnostics(() => {
      expect(() => useCookie('invalid name', { default: () => 'value' })).toThrow(expect.objectContaining({
        code: 'NUXT_E7011',
        cause: expect.any(TypeError),
      }))
      expect(() => useCookie('invalid-same-site', { default: () => 'value', sameSite: 'none' })).toThrow(expect.objectContaining({
        code: 'NUXT_E7011',
      }))
    }, ['NUXT_E7011', 'NUXT_E7011'])
  })

  it('should keep session cookies without expires or maxAge as plain refs', async () => {
    const { nextTick } = await import('vue')
    vi.useFakeTimers()
    try {
      const cookie = useCookie('session-no-expiry', {
        default: () => 'session',
      })
      cookie.value = 'session'
      await nextTick()
      expect(cookie.value).toBe('session')

      vi.advanceTimersByTime(60_000)
      expect(cookie.value).toBe('session')
    } finally {
      vi.useRealTimers()
    }
  })

  it('should support custom class instances with a custom serializer', async () => {
    const encode = vi.fn((value: Intl.Locale) => value.toString())
    const serializer = {
      decode: (value: string | null | undefined) => new Intl.Locale(value!),
      encode,
    }

    const withDefault = useCookie<Intl.Locale | undefined>('class-locale-default', {
      serializer,
      default: () => new Intl.Locale('de-DE'),
    })
    expect(withDefault.value).toBeInstanceOf(Intl.Locale)
    expect(withDefault.value?.toString()).toBe('de-DE')
    expect(document.cookie).toContain('class-locale-default=de-DE')

    withDefault.value = new Intl.Locale('fr-FR')
    await nextTick()
    expect(withDefault.value).toBeInstanceOf(Intl.Locale)
    expect(withDefault.value?.toString()).toBe('fr-FR')
    expect(document.cookie).toContain('class-locale-default=fr-FR')

    withDefault.value = undefined
    await vi.waitFor(() => expect(document.cookie).not.toContain('class-locale-default='))
    expect(encode.mock.calls.every(([value]) => value instanceof Intl.Locale)).toBe(true)

    document.cookie = 'class-date-read=2026-01-02T03%3A04%3A05.000Z'
    await nextTick()
    const fromCookie = useCookie('class-date-read', {
      decode: value => new Date(decodeURIComponent(value!)),
      encode: value => encodeURIComponent(value.toISOString()),
    })
    expect(fromCookie.value).toBeInstanceOf(Date)
    expect(fromCookie.value?.toISOString()).toBe('2026-01-02T03:04:05.000Z')

    fromCookie.value = new Date('2027-06-07T08:09:10.000Z')
    await nextTick()
    expect(fromCookie.value).toBeInstanceOf(Date)
    expect(document.cookie).toContain('class-date-read=' + encodeURIComponent('2027-06-07T08:09:10.000Z'))
  })

  it('should update a readonly cookie with decode-only object and class values via CookieStore', async () => {
    const name = 'readonly-decode-only-cookiestore'
    document.cookie = `${name}=first`
    const className = 'readonly-class-cookiestore'
    document.cookie = `${className}=de-DE`
    await nextTick()

    const scope = effectScope()
    const [cookie, locale] = scope.run(() => [
      useCookie(name, {
        readonly: true,
        decode: value => value ? { raw: value } : undefined,
      }),
      useCookie(className, {
        readonly: true,
        decode: value => value ? new Intl.Locale(value) : undefined,
      }),
    ])!
    onTestFinished(() => scope.stop())

    expect(cookie.value).toEqual({ raw: 'first' })
    expect(locale.value).toBeInstanceOf(Intl.Locale)
    expect(locale.value?.toString()).toBe('de-DE')

    cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed: [{ name, value: 'second' }], deleted: [] }))
    expect(cookie.value).toEqual({ raw: 'second' })

    cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed: [{ name: className, value: 'fr-FR' }], deleted: [] }))
    expect(locale.value).toBeInstanceOf(Intl.Locale)
    expect(locale.value?.toString()).toBe('fr-FR')

    cookieStore.dispatchEvent(new window.CookieChangeEvent('change', { changed: [], deleted: [{ name }, { name: className }] }))
    expect(cookie.value).toBeUndefined()
    expect(locale.value).toBeUndefined()
  })
})

describe('useCookie expiration timeout', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('should expire cookie ref after maxAge elapses', () => {
    const maxAge = 60 // 60 seconds
    const cookie = useCookie('expire-short', {
      default: () => 'value',
      maxAge,
    })

    expect(cookie.value).toBe('value')

    // Setting the cookie starts the expiration timeout
    cookie.value = 'updated'
    expect(cookie.value).toBe('updated')

    // Advance time just before expiration
    vi.advanceTimersByTime(maxAge * 1000 - 1)
    expect(cookie.value).toBe('updated')

    // Advance past expiration
    vi.advanceTimersByTime(1)
    expect(cookie.value).toBeUndefined()
  })

  it('should expire cookie ref when maxAge exceeds MAX_TIMEOUT_DELAY', () => {
    // 30 days in seconds — exceeds MAX_TIMEOUT_DELAY (~24.8 days in ms)
    const maxAge = 30 * 24 * 60 * 60
    const delayMs = maxAge * 1000

    // Sanity check: this delay requires chunked timeouts
    expect(delayMs).toBeGreaterThan(MAX_TIMEOUT_DELAY)

    const cookie = useCookie('expire-long', {
      default: () => 'long-lived',
      maxAge,
    })

    // Trigger the expiration timeout by setting a value
    cookie.value = 'long-lived'
    expect(cookie.value).toBe('long-lived')

    // Advance past one MAX_TIMEOUT_DELAY chunk — should still be alive
    vi.advanceTimersByTime(MAX_TIMEOUT_DELAY)
    expect(cookie.value).toBe('long-lived')

    // Advance remaining time minus 1ms
    const remaining = delayMs - MAX_TIMEOUT_DELAY
    vi.advanceTimersByTime(remaining - 1)
    expect(cookie.value).toBe('long-lived')

    // Final millisecond triggers expiration
    vi.advanceTimersByTime(1)
    expect(cookie.value).toBeUndefined()
  })

  it('should expire cookie ref when maxAge requires more than two timeout chunks', () => {
    // 60 days in seconds — requires 3 chunks
    const maxAge = 60 * 24 * 60 * 60
    const delayMs = maxAge * 1000

    expect(delayMs).toBeGreaterThan(MAX_TIMEOUT_DELAY * 2)

    const cookie = useCookie('expire-very-long', {
      default: () => 'value',
      maxAge,
    })

    cookie.value = 'value'
    expect(cookie.value).toBe('value')

    // Advance through first two chunks
    vi.advanceTimersByTime(MAX_TIMEOUT_DELAY)
    expect(cookie.value).toBe('value')

    vi.advanceTimersByTime(MAX_TIMEOUT_DELAY)
    expect(cookie.value).toBe('value')

    // Advance remaining time
    const remaining = delayMs - MAX_TIMEOUT_DELAY * 2
    vi.advanceTimersByTime(remaining)
    expect(cookie.value).toBeUndefined()
  })

  it('should reset expiration when cookie value is re-set', () => {
    const maxAge = 60
    const cookie = useCookie('expire-reset', {
      default: () => 'initial',
      maxAge,
    })

    cookie.value = 'first'

    // Advance halfway
    vi.advanceTimersByTime(maxAge * 1000 / 2)
    expect(cookie.value).toBe('first')

    // Re-set the value — this should reset the expiration timer
    cookie.value = 'second'

    // Advance to what would have been the original expiration
    vi.advanceTimersByTime(maxAge * 1000 / 2)
    expect(cookie.value).toBe('second')

    // Advance the remaining half — now it should expire
    vi.advanceTimersByTime(maxAge * 1000 / 2)
    expect(cookie.value).toBeUndefined()
  })

  it('should be reactive when cookie expires', () => {
    const maxAge = 10
    const cookie = useCookie('expire-reactive', {
      default: () => 'tracked',
      maxAge,
    })

    cookie.value = 'tracked'
    const derived = computed(() => cookie.value ?? 'expired')
    expect(derived.value).toBe('tracked')

    vi.advanceTimersByTime(maxAge * 1000)
    expect(derived.value).toBe('expired')
  })

  it('should reset expiration when expires getter is re-evaluated on set', () => {
    const cookie = useCookie('expire-getter-reset', {
      default: () => 'initial',
      expires: () => new Date(Date.now() + 1000),
    })

    cookie.value = 'first'
    expect(cookie.value).toBe('first')

    vi.advanceTimersByTime(500)
    expect(cookie.value).toBe('first')

    // Re-set — getter returns a fresh Date 1000ms from now
    cookie.value = 'second'
    expect(cookie.value).toBe('second')

    vi.advanceTimersByTime(500)
    expect(cookie.value).toBe('second')

    vi.advanceTimersByTime(500)
    expect(cookie.value).toBeUndefined()
  })

  it('should not extend a fixed expires Date beyond its absolute time on re-set', () => {
    const expires = new Date(Date.now() + 1000)
    const cookie = useCookie('expire-fixed-date', {
      default: () => 'initial',
      expires,
    })

    cookie.value = 'first'
    expect(cookie.value).toBe('first')

    vi.advanceTimersByTime(500)
    expect(cookie.value).toBe('first')

    // Re-set should use remaining time to the fixed Date, not restart a full 1000ms
    cookie.value = 'second'
    expect(cookie.value).toBe('second')

    vi.advanceTimersByTime(500)
    expect(cookie.value).toBeUndefined()
  })

  it('should prefer maxAge over expires for the client expiration timer', () => {
    const cookie = useCookie('expire-maxage-precedence', {
      default: () => 'value',
      maxAge: 2,
      expires: () => new Date(Date.now() + 60_000),
    })

    cookie.value = 'value'
    expect(cookie.value).toBe('value')

    vi.advanceTimersByTime(2000)
    expect(cookie.value).toBeUndefined()
  })

  it('should start an expiration timer when expires changes from undefined to a Date', () => {
    const state: { expires?: Date } = {}
    const cookie = useCookie('expire-session-to-date', {
      default: () => 'initial',
      expires: () => state.expires,
    })

    cookie.value = 'session'
    vi.advanceTimersByTime(1000)
    expect(cookie.value).toBe('session')

    state.expires = new Date(Date.now() + 1000)
    cookie.value = 'persistent'

    vi.advanceTimersByTime(1000)
    expect(cookie.value).toBeUndefined()
  })

  it('should clear the expiration timer when expires changes from a Date to undefined', () => {
    const state: { expires?: Date } = { expires: new Date(Date.now() + 1000) }
    const cookie = useCookie('expire-date-to-session', {
      default: () => 'initial',
      expires: () => state.expires,
    })

    cookie.value = 'persistent'
    vi.advanceTimersByTime(500)
    expect(cookie.value).toBe('persistent')

    state.expires = undefined
    cookie.value = 'session'

    vi.advanceTimersByTime(1000)
    expect(cookie.value).toBe('session')
  })
})

describe('useCookie outside components', () => {
  function trackCookieStoreListeners () {
    const added = vi.spyOn(globalThis.cookieStore, 'addEventListener')
    const removed = vi.spyOn(globalThis.cookieStore, 'removeEventListener')
    onTestFinished(() => {
      added.mockRestore()
      removed.mockRestore()
    })
    const changes = (spy: typeof added) => spy.mock.calls.filter(([type]) => type === 'change').length
    return () => changes(added) - changes(removed)
  }

  it('should not add client subscriptions on every navigation', async () => {
    const nuxtApp = useNuxtApp()
    const router = useRouter()
    const values: unknown[] = []
    const unregister = addRouteMiddleware(async () => {
      values.push(useCookie('middleware-cookie').value)
      values.push(useCookie('middleware-cookie-expires', { expires: new Date(Date.now() + 60_000) }).value)
      await nextTick()
      values.push(useCookie('middleware-cookie-after-await', { maxAge: 60 }).value)
    }, { global: true })
    onTestFinished(unregister)

    await router.push({ path: '/', query: { middlewareCookie: 'warm' } })

    const liveCookieListeners = trackCookieStoreListeners()
    const writers = nuxtApp._cookieWriters?.size ?? 0
    const effects = nuxtApp._scope.effects.length

    for (let i = 0; i < 3; i++) {
      await router.push({ path: '/', query: { middlewareCookie: String(i) } })
    }

    expect(values).toHaveLength(12)
    expect(liveCookieListeners()).toBe(0)
    expect(nuxtApp._cookieWriters?.size ?? 0).toBe(writers)
    expect(nuxtApp._scope.effects.length).toBe(effects)
  })

  it('should read the current cookie value on every call', async () => {
    document.cookie = 'outside-component-read=first'
    const cookie = useCookie('outside-component-read')
    expect(cookie.value).toBe('first')

    await nextTick()
    document.cookie = 'outside-component-read=second'
    expect(useCookie('outside-component-read')).toBe(cookie)
    expect(cookie.value).toBe('second')

    await nextTick()
    document.cookie = 'outside-component-read=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
    expect(useCookie('outside-component-read')).toBe(cookie)
    expect(cookie.value).toBeUndefined()
  })

  it('should read the current value of a cookie scoped to the current domain', async () => {
    const domain = location.hostname
    const cookie = useCookie('outside-component-domain', { domain })
    expect(cookie.value).toBeUndefined()

    const scope = effectScope()
    scope.run(() => useCookie('outside-component-domain', { domain }))!.value = 'set-elsewhere'
    await nextTick()
    scope.stop()

    expect(useCookie('outside-component-domain', { domain })).toBe(cookie)
    expect(cookie.value).toBe('set-elsewhere')
  })

  it.each([
    ['parent-domain', 'app.example.com', '.EXAMPLE.COM', 'example.com'],
    ['exact-ipv4', '127.0.0.1', '127.0.0.1', '127.0.0.1'],
  ])('should re-read on sync for a matching domain (%s)', async (slug, hostname, initialDomain, syncDomain) => {
    const { pathname, protocol } = window.location
    const spy = vi.spyOn(window, 'location', 'get').mockReturnValue({ hostname, pathname, protocol } as Location)
    onTestFinished(() => spy.mockRestore())

    const name = `outside-component-domain-match-${slug}`
    const cookie = useCookie(name, { domain: initialDomain })
    expect(cookie.value).toBeUndefined()

    await nextTick()
    document.cookie = `${name}=updated`
    expect(useCookie(name, { domain: syncDomain })).toBe(cookie)
    expect(cookie.value).toBe('updated')
  })

  it.each([
    ['unrelated', 'app.example.com', 'other.com'],
    ['partial-label-suffix', 'notexample.com', 'example.com'],
    ['ipv4-suffix', '127.0.0.1', '0.0.1'],
    ['dot-empty-host', '', '.'],
    ['dot-trailing-dot-host', 'example.com.', '.'],
  ])('should not re-read on sync for a non-matching domain (%s)', async (slug, hostname, domain) => {
    const { pathname, protocol } = window.location
    const spy = vi.spyOn(window, 'location', 'get').mockReturnValue({ hostname, pathname, protocol } as Location)
    onTestFinished(() => spy.mockRestore())

    const name = `outside-component-domain-nomatch-${slug}`
    const cookie = useCookie(name, { domain })
    expect(cookie.value).toBeUndefined()

    await nextTick()
    document.cookie = `${name}=should-not-read`
    expect(useCookie(name, { domain })).toBe(cookie)
    expect(cookie.value).toBeUndefined()
  })

  it('should apply the default again once the cookie is removed', async () => {
    const cookie = useCookie<string | null>('outside-component-default', { default: () => 'fallback' })
    expect(cookie.value).toBe('fallback')

    cookie.value = null
    await vi.waitFor(() => expect(document.cookie).not.toContain('outside-component-default='))

    expect(useCookie('outside-component-default', { default: () => 'fallback' })).toBe(cookie)
    expect(cookie.value).toBe('fallback')
    expect(document.cookie).toContain('outside-component-default=fallback')
  })

  it('should unwrap a ref returned by `default` on every call', async () => {
    const cookie = useCookie<string | null>('outside-component-ref-default', { default: () => ref('fallback') })
    cookie.value = null
    await vi.waitFor(() => expect(document.cookie).not.toContain('outside-component-ref-default='))

    useCookie('outside-component-ref-default', { default: () => ref('fallback') })
    expect(cookie.value).toBe('fallback')
  })

  it('should use the latest `expires` date', async () => {
    vi.useFakeTimers()
    onTestFinished(() => vi.useRealTimers())

    const cookie = useCookie('outside-component-expires', { default: () => 'value', expires: new Date(Date.now() + 1000) })
    expect(cookie.value).toBe('value')

    vi.advanceTimersByTime(1000)
    await Promise.resolve()
    expect(useCookie('outside-component-expires', { default: () => 'value', expires: new Date(Date.now() + 1000) })).toBe(cookie)
    expect(cookie.value).toBe('value')
    expect(document.cookie).toContain('outside-component-expires=value')
  })

  it('should not write a nested change when `watch` is not deep', async () => {
    const cookie = useCookie('outside-component-shallow', { serializer: 'json', default: () => ({ count: 1 }), watch: 'shallow' })
    await nextTick()
    cookie.value.count++

    useCookie('outside-component-shallow', { serializer: 'json', default: () => ({ count: 1 }), watch: 'shallow' })
    expect(cookie.value.count).toBe(2)
    expect(document.cookie).toContain('outside-component-shallow=' + encodeURIComponent(JSON.stringify({ count: 1 })))
  })

  it('should keep an assignment that has not been written yet', () => {
    useCookie('outside-component-pending').value = 'assigned'

    expect(useCookie('outside-component-pending').value).toBe('assigned')
    expect(document.cookie).toContain('outside-component-pending=assigned')
  })

  it('should keep writing a cookie ref created in route middleware', async () => {
    const router = useRouter()
    let cookie: { value: string | null | undefined } | undefined
    const unregister = addRouteMiddleware(() => {
      cookie ||= useCookie('middleware-kept-cookie')
      cookie.value = 'written'
    }, { global: true })
    onTestFinished(unregister)

    await router.push({ path: '/', query: { middlewareCookieKept: '1' } })
    expect(document.cookie).toContain('middleware-kept-cookie=written')

    unregister()
    cookie!.value = 'after-the-navigation'
    await nextTick()

    expect(document.cookie).toContain('middleware-kept-cookie=after-the-navigation')
  })

  it('should keep a separate ref for calls with different behaviour', () => {
    const writable = useCookie('shared-behaviour-cookie')

    expect(useCookie('shared-behaviour-cookie')).toBe(writable)
    expect(useCookie('shared-behaviour-cookie', { readonly: true })).not.toBe(writable)
    expect(useCookie('shared-behaviour-cookie', { watch: false })).not.toBe(writable)
    expect(useCookie('shared-behaviour-cookie', { maxAge: 60 })).not.toBe(writable)
    const customA = $cookie.create({ encode: v => `a-${v}`, decode: v => v?.slice(2) })
    const customB = $cookie.create({ encode: v => `b-${v}`, decode: v => v?.slice(2) })
    expect(useCookie('shared-behaviour-cookie', { $cookie: customA })).not.toBe(writable)
    expect(useCookie('shared-behaviour-cookie', { $cookie: customA })).not.toBe(useCookie('shared-behaviour-cookie', { $cookie: customB }))
    expect(useCookie('shared-behaviour-cookie', { $cookie: customA })).toBe(useCookie('shared-behaviour-cookie', { $cookie: customA }))
  })

  it('should not keep options a later call left out', async () => {
    const encode = (value: string | null | undefined) => `encoded-${value}`
    const cookie = useCookie<string | null>('outside-component-options', { encode, default: () => 'first' })
    await nextTick()
    expect(document.cookie).toContain('outside-component-options=encoded-first')

    const shared = useCookie<string | null>('outside-component-options')
    expect(shared).toBe(cookie)

    shared.value = 'second'
    await nextTick()

    expect(document.cookie).toContain('outside-component-options=second')
    expect(document.cookie).not.toContain('encoded-second')
  })

  it('should not reuse a plain ref for an expiring call', () => {
    vi.useFakeTimers()
    onTestFinished(() => vi.useRealTimers())

    const removed = useCookie('outside-component-expiry-kind', { maxAge: 0, default: () => 'value' })
    const expiring = useCookie('outside-component-expiry-kind', { maxAge: 60, default: () => 'value' })

    expect(expiring).not.toBe(removed)

    expiring.value = 'value'
    vi.advanceTimersByTime(60_000)
    expect(expiring.value).toBeUndefined()
  })

  it('should apply new options when a nested change is pending', async () => {
    vi.useFakeTimers()
    onTestFinished(() => vi.useRealTimers())

    const cookie = useCookie('outside-component-pending-options', { serializer: 'json', default: () => ({ count: 1 }), watch: 'shallow', maxAge: 60 })
    await nextTick()
    cookie.value.count++

    expect(useCookie('outside-component-pending-options', { serializer: 'json', default: () => ({ count: 1 }), watch: 'shallow', maxAge: 3600 })).toBe(cookie)

    cookie.value = { ...cookie.value }
    vi.advanceTimersByTime(120_000)

    expect(cookie.value).toEqual({ count: 2 })
  })

  it('should restart the expiration timer when a removed cookie is written back', async () => {
    vi.useFakeTimers()
    onTestFinished(() => vi.useRealTimers())

    const cookie = useCookie('outside-component-rearm', { default: () => 'value', maxAge: 60 })
    cookie.value = 'value'

    document.cookie = 'outside-component-rearm=; expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/'
    await nextTick()
    expect(document.cookie).not.toContain('outside-component-rearm=')

    expect(useCookie('outside-component-rearm', { default: () => 'value', maxAge: 3600 })).toBe(cookie)
    expect(document.cookie).toContain('outside-component-rearm=value')

    vi.advanceTimersByTime(120_000)

    expect(cookie.value).toBe('value')
  })

  it('should write when a later call enables the watcher', async () => {
    useCookie('outside-component-watch-option', { watch: undefined })

    const cookie = useCookie('outside-component-watch-option', { watch: true })
    cookie.value = 'written'
    await nextTick()

    expect(document.cookie).toContain('outside-component-watch-option=written')
  })

  it('should not share cookie refs created in another scope', () => {
    const liveCookieListeners = trackCookieStoreListeners()
    const scope = effectScope()
    const [first, second] = scope.run(() => [useCookie('scoped-cookie'), useCookie('scoped-cookie')])!

    expect(first).not.toBe(second)
    expect(liveCookieListeners()).toBe(2)
    scope.stop()
    expect(liveCookieListeners()).toBe(0)
  })

  it('should update a readonly cookie with decode-only object values on sync', async () => {
    const name = 'outside-component-readonly-decode-only'
    const decode = (value: string | null | undefined) => value ? { raw: value } : undefined
    document.cookie = `${name}=first`
    await nextTick()

    const cookie = useCookie(name, { readonly: true, decode })
    expect(cookie.value).toEqual({ raw: 'first' })

    await nextTick()
    document.cookie = `${name}=second`
    expect(useCookie(name, { readonly: true, decode })).toBe(cookie)
    expect(cookie.value).toEqual({ raw: 'second' })

    await nextTick()
    document.cookie = `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT`
    expect(useCookie(name, { readonly: true, decode })).toBe(cookie)
    expect(cookie.value).toBeUndefined()
  })

  it('should apply a changed decoder on sync even when the encoded value matches', async () => {
    const name = 'outside-component-codec-sync'
    document.cookie = `${name}=1`
    await nextTick()

    const first = useCookie(name)
    expect(first.value).toBe('1')

    const numeric = useCookie(name, {
      decode: value => Number(value),
      encode: String,
    })
    expect(numeric).toBe(first)
    expect(numeric.value).toBe(1)
  })
})
