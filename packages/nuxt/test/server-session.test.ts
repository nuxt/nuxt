import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createSealer } from 'iron-webcrypto'
import { defaults as legacyDefaults, seal as legacyIronSeal } from 'iron-webcrypto/legacy'

import { clearSession, getSession, updateSession, useSession } from '../src/server/index'
import type { RequestEvent, Session, SessionConfig, SessionPassword } from '../src/server/index'

const runtimeConfig = vi.hoisted(() => ({ appSecret: '' }))

vi.mock('nuxt/internal/server-runtime-config', () => ({
  useRuntimeConfig: () => runtimeConfig,
}))

const password = 'a'.repeat(32)

function event (cookie?: string): RequestEvent {
  const request = new Request('https://nuxt.com/', { headers: cookie ? { cookie } : undefined })
  return { req: request, url: new URL(request.url), res: { headers: new Headers() }, context: {} }
}

function sessionCookie (e: RequestEvent, name = 'nuxt-session'): string {
  const header = e.res.headers.getSetCookie().find(c => c.startsWith(`${name}=`))!
  return header.split(';')[0]!
}

const config: SessionConfig = { password }

describe('`getSession`', () => {
  it('creates an empty session and seals it into the response cookie', async () => {
    const e = event()
    const session = await getSession(e, config)
    expect(session.data).toEqual({})
    expect(session.id).toMatch(/^[\da-f-]{36}$/)
    expect(e.res.headers.getSetCookie()).toEqual([expect.stringMatching(/^nuxt-session=Fe26\.3\*/)])
  })

  it('defaults the cookie to httpOnly, secure, lax and the root path', async () => {
    const e = event()
    await getSession(e, config)
    const [cookie] = e.res.headers.getSetCookie()
    expect(cookie).toContain('Path=/')
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('Secure')
    expect(cookie).toContain('SameSite=Lax')
  })

  it('resolves the same session for repeated calls in one request', async () => {
    const e = event()
    expect(await getSession(e, config)).toBe(await getSession(e, config))
    expect(e.res.headers.getSetCookie()).toHaveLength(1)
  })

  it('keeps the data of a session updated while it is still loading', async () => {
    const first = event()
    await updateSession(first, config, { user: 'daniel' })

    const second = event(sessionCookie(first))
    const [loaded, updated] = await Promise.all([
      getSession(second, config),
      updateSession(second, config, { visits: 1 }),
    ])
    expect(loaded).toBe(updated)
    expect(updated.data).toEqual({ user: 'daniel', visits: 1 })

    const third = await getSession(event(sessionCookie(second)), config)
    expect(third.data).toEqual({ user: 'daniel', visits: 1 })
  })

  it('keeps sessions of different names apart', async () => {
    const e = event()
    const a = await getSession(e, { ...config, name: 'a' })
    const b = await getSession(e, { ...config, name: 'b' })
    expect(a.id).not.toBe(b.id)
    expect(e.res.headers.getSetCookie()).toHaveLength(2)
  })

  it('types the data it resolves', async () => {
    const session = await getSession<{ user: string }>(event(), config)
    expectTypeOf(session).toEqualTypeOf<Session<{ user: string }>>()
    expectTypeOf(session.data.user).toEqualTypeOf<string>()
  })
})

describe('`updateSession`', () => {
  it('merges data in and reseals the cookie once', async () => {
    const e = event()
    await updateSession(e, config, { user: 'daniel' })
    const session = await updateSession(e, config, data => ({ visits: (data.visits as number ?? 0) + 1 }))
    expect(session.data).toEqual({ user: 'daniel', visits: 1 })
    expect(e.res.headers.getSetCookie()).toHaveLength(1)
  })

  it('carries the data to the next request that sends the cookie', async () => {
    const first = event()
    await updateSession(first, config, { user: 'daniel' })

    const second = event(sessionCookie(first))
    const session = await getSession(second, config)
    expect(session.data).toEqual({ user: 'daniel' })
    expect(second.res.headers.getSetCookie()).toEqual([])
  })
})

describe('`clearSession`', () => {
  it('expires the cookie and forgets the data held for the request', async () => {
    const e = event()
    await updateSession(e, config, { user: 'daniel' })
    await clearSession(e, config)

    expect(e.res.headers.getSetCookie()).toEqual(['nuxt-session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax'])
    await expect(getSession(e, config)).resolves.toMatchObject({ data: {} })
  })

  it('clears a configured `cookie.expires` and sets `Vary: cookie`', async () => {
    const e = event()
    await clearSession(e, { ...config, cookie: { expires: new Date('2099-01-01T00:00:00Z') } })

    const [cookie] = e.res.headers.getSetCookie()
    expect(cookie).toContain('Max-Age=0')
    expect(cookie).not.toContain('Expires=')
    expect(e.res.headers.get('vary')).toBe('cookie')
  })

  it('mirrors session cookies and `Vary: cookie` onto `res.errHeaders` when present', async () => {
    const e = event()
    const errHeaders = new Headers()
    ;(e.res as { errHeaders?: Headers }).errHeaders = errHeaders

    await updateSession(e, config, { user: 'daniel' })
    expect(errHeaders.get('vary')).toBe('cookie')
    expect(errHeaders.getSetCookie()).toEqual(e.res.headers.getSetCookie())

    await clearSession(e, config)
    expect(errHeaders.getSetCookie()).toEqual(['nuxt-session=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax'])
  })
})

describe('`useSession`', () => {
  it('reads and writes the session through the manager', async () => {
    const e = event()
    const session = await useSession<{ user: string }>(e, config)
    expect(session.data).toEqual({})

    await session.update({ user: 'daniel' })
    expect(session.data.user).toBe('daniel')
    expectTypeOf(session.data.user).toEqualTypeOf<string>()

    const id = session.id
    await session.clear()
    expect(session.data).toEqual({})
    expect(session.id).not.toBe(id)
  })

  it('keeps every manager for the same session in step', async () => {
    const e = event()
    const [a, b] = await Promise.all([useSession<{ user: string }>(e, config), useSession<{ user: string }>(e, config)])

    await a.update({ user: 'daniel' })
    expect(b.data.user).toBe('daniel')

    await b.clear()
    expect(a.data).toEqual({})
    expect(a.id).toBe(b.id)
  })
})

describe('an untrustworthy cookie', () => {
  it('is replaced when it was sealed with another password', async () => {
    const first = event()
    await updateSession(first, config, { role: 'admin' })

    const second = event(sessionCookie(first))
    const session = await getSession(second, { password: 'b'.repeat(32) })
    expect(session.data).toEqual({})
  })

  it('is replaced when it has been tampered with', async () => {
    const first = event()
    await updateSession(first, config, { role: 'user' })

    const tampered = sessionCookie(first).slice(0, -4) + 'aaaa'
    const session = await getSession(event(tampered), config)
    expect(session.data).toEqual({})
  })
})

describe('a cookie that cannot be unsealed', () => {
  it.each([
    ['garbage', 'not-a-seal'],
    ['another format prefix', 'Fe27.1**abc*def*ghi*0*jkl*mno'],
    ['an empty value', ''],
  ])('starts an empty session for %s', async (_, value) => {
    const e = event(`nuxt-session=${value}`)
    const session = await useSession(e, config)
    expect(session.data).toEqual({})
    expect(sessionCookie(e)).toMatch(/^nuxt-session=Fe26\.3\*/)
  })

  it('starts an empty session when the seal has expired', async () => {
    vi.useFakeTimers()
    try {
      const first = event()
      await updateSession(first, { ...config, maxAge: 60 }, { user: 'daniel' })
      vi.advanceTimersByTime(121_000)
      const session = await getSession(event(sessionCookie(first)), { ...config, maxAge: 60 })
      expect(session.data).toEqual({})
    } finally {
      vi.useRealTimers()
    }
  })

  it('starts an empty session for a value sealed by h3 v1 with the same password', async () => {
    const sealed = await legacyIronSeal({ id: globalThis.crypto.randomUUID(), createdAt: Date.now(), data: { role: 'admin' } }, password, legacyDefaults)
    const session = await getSession(event(`nuxt-session=${sealed}`), config)
    expect(session.data).toEqual({})
  })

  it('starts an empty session for a raw Fe26.3 value sealed directly with the same password', async () => {
    const sealer = await createSealer({ secret: password, kdf: 'hkdf-sha256' }, { algorithm: 'aes-256-gcm' })
    const sealed = await sealer.seal({ nuxt: 1, id: globalThis.crypto.randomUUID(), data: { role: 'admin' } })
    const session = await getSession(event(`nuxt-session=${sealed}`), config)
    expect(session.data).toEqual({})
  })

  it('starts an empty session for a legacy payload whose `data` is not a plain object', async () => {
    for (const badData of ['hello', [1, 2], 42]) {
      const sealed = await legacyIronSeal({ nuxt: 1, id: globalThis.crypto.randomUUID(), data: badData }, password, legacyDefaults)
      const session = await getSession(event(`nuxt-session=${sealed}`), config)
      expect(session.data).toEqual({})
    }
  })

  it('does not crash on a legacy Fe26.2 cookie when using a byte password longer than 32 bytes', async () => {
    const legacySealed = await legacyIronSeal({ nuxt: 1, id: globalThis.crypto.randomUUID(), data: { user: 'daniel' } }, password, legacyDefaults)
    const longer = { password: new TextEncoder().encode('d'.repeat(64)) }
    const session = await getSession(event(`nuxt-session=${legacySealed}`), longer)
    expect(session.data).toEqual({})
  })

  it('rejects a cookie replayed under a different cookie name with the same password', async () => {
    const first = event()
    await updateSession(first, { ...config, name: 'a' }, { user: 'daniel' })

    const cookie = sessionCookie(first, 'a').replace(/^a=/, 'b=')
    const session = await getSession(event(cookie), { ...config, name: 'b' })
    expect(session.data).toEqual({})
  })
})

describe('a session read from a cookie', () => {
  it('is sealed afresh when it is written', async () => {
    const first = event()
    await updateSession(first, config, { user: 'daniel' })
    const original = sessionCookie(first)

    const second = event(original)
    await updateSession(second, config, {})
    const resealed = sessionCookie(second)
    expect(resealed).toMatch(/^nuxt-session=Fe26\.3\*/)
    expect(resealed).not.toBe(original)
    expect((await getSession(event(resealed), config)).data).toEqual({ user: 'daniel' })
  })

  it('reads an existing Fe26.2 session cookie and reseals it as Fe26.3 on write', async () => {
    const id = globalThis.crypto.randomUUID()
    const legacySealed = await legacyIronSeal({ nuxt: 1, id, data: { user: 'daniel' } }, password, legacyDefaults)

    const readEvent = event(`nuxt-session=${legacySealed}`)
    const loaded = await getSession(readEvent, config)
    expect(loaded).toEqual({ id, data: { user: 'daniel' } })
    expect(readEvent.res.headers.getSetCookie()).toEqual([])

    const writeEvent = event(`nuxt-session=${legacySealed}`)
    await updateSession(writeEvent, config, { visits: 2 })
    const resealed = sessionCookie(writeEvent)
    expect(resealed).toMatch(/^nuxt-session=Fe26\.3\*/)
    expect((await getSession(event(resealed), config)).data).toEqual({ user: 'daniel', visits: 2 })
  })

  it('round-trips with a custom password', async () => {
    const custom = { password: new TextEncoder().encode('c'.repeat(32)) }
    const first = event()
    await updateSession(first, custom, { user: 'daniel' })
    expect((await getSession(event(sessionCookie(first)), custom)).data).toEqual({ user: 'daniel' })

    const longer = { password: new TextEncoder().encode('d'.repeat(64)) }
    const second = event()
    await updateSession(second, longer, { user: 'daniel' })
    expect((await getSession(event(sessionCookie(second)), longer)).data).toEqual({ user: 'daniel' })
  })
})

describe('writes that overlap', () => {
  /** Hold back the seals `hold` selects, by the order they start in, until `release` is called. */
  function holdSeals (hold: (index: number) => boolean) {
    const encrypt = globalThis.crypto.subtle.encrypt.bind(globalThis.crypto.subtle)
    let release!: () => void
    const released = new Promise<void>((resolve) => { release = resolve })
    let index = 0
    vi.spyOn(globalThis.crypto.subtle, 'encrypt').mockImplementation(async (...args) => {
      if (hold(index++)) { await released }
      return encrypt(...args)
    })
    return { release, started: () => index }
  }

  afterEach(() => { vi.restoreAllMocks() })

  async function signedIn () {
    const first = event()
    await updateSession(first, config, { user: 'daniel' })
    return event(sessionCookie(first))
  }

  it('keeps the newest data when an older write finishes last', async () => {
    const e = await signedIn()
    await getSession(e, config)

    const { release, started } = holdSeals(index => index === 0)
    const older = updateSession(e, config, { visits: 1 })
    await vi.waitFor(() => expect(started()).toBe(1))
    await updateSession(e, config, { visits: 2 })
    release()
    await older

    expect(e.res.headers.getSetCookie()).toHaveLength(1)
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ user: 'daniel', visits: 2 })
  })

  it('keeps an older write when a newer one fails', async () => {
    const e = await signedIn()
    const [written, failed] = await Promise.allSettled([
      updateSession(e, config, { visits: 1 }),
      updateSession(e, config, () => { throw new Error('nope') }),
    ])
    expect(written.status).toBe('fulfilled')
    expect(failed.status).toBe('rejected')
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ user: 'daniel', visits: 1 })
  })

  it('does not let a concurrent failing update break `getSession` on a new request', async () => {
    const e = event()
    const [failed, loaded] = await Promise.allSettled([
      updateSession(e, config, { at: new Date() }),
      getSession(e, config),
    ])
    expect(failed.status).toBe('rejected')
    expect(loaded.status).toBe('fulfilled')
    expect(sessionCookie(e)).toMatch(/^nuxt-session=Fe26\.3\*/)
  })

  it('returns the cleared session when `clearSession` races with `getSession` loading', async () => {
    const e = await signedIn()
    const loading = getSession(e, config)
    await clearSession(e, config)
    const session = await loading
    expect(session.data).toEqual({})
    expect(e.res.headers.getSetCookie()).toEqual([expect.stringMatching(/^nuxt-session=;.*Max-Age=0/)])
  })

  it('does not bring a session back when it is cleared during an update', async () => {
    const e = await signedIn()
    await getSession(e, config)

    const { release, started } = holdSeals(() => true)
    const update = updateSession(e, config, { visits: 1 })
    await vi.waitFor(() => expect(started()).toBe(1))
    await clearSession(e, config)
    release()
    await update

    expect(e.res.headers.getSetCookie()).toEqual([expect.stringMatching(/^nuxt-session=;.*Max-Age=0/)])
    expect((await getSession(e, config)).data).toEqual({})
  })

  it('does not bring a session back when it is cleared while it loads', async () => {
    const e = await signedIn()
    const updater = vi.fn(() => ({ visits: 1 }))
    const update = updateSession(e, config, updater)
    await clearSession(e, config)
    await update

    expect(updater).not.toHaveBeenCalled()
    expect(e.res.headers.getSetCookie()).toEqual([expect.stringMatching(/^nuxt-session=;.*Max-Age=0/)])
    expect((await getSession(e, config)).data).toEqual({})
  })

  it('starts a new session for an update after a clear', async () => {
    const e = await signedIn()
    const session = await useSession(e, config)
    const id = session.id
    await session.clear()
    await session.update({ user: 'sébastien' })

    const next = await getSession(event(sessionCookie(e)), config)
    expect(next.data).toEqual({ user: 'sébastien' })
    expect(next.id).toBe(session.id)
    expect(next.id).not.toBe(id)
  })
})

describe('what a request costs', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('seals once for an update that starts a session', async () => {
    await getSession(event(), config)
    const encrypt = vi.spyOn(globalThis.crypto.subtle, 'encrypt')
    const e = event()
    await updateSession(e, config, { user: 'daniel' })
    expect(encrypt).toHaveBeenCalledTimes(1)

    await getSession(e, config)
    expect(encrypt).toHaveBeenCalledTimes(1)
  })

  it.each<[string, SessionConfig]>([
    ['a derived secret', {}],
    ['a string', { password: 'e'.repeat(32) }],
    ['bytes created for each request', { get password () { return new Uint8Array(32).fill(7) } }],
  ])('prepares the key of %s once', async (_, config) => {
    runtimeConfig.appSecret = 'f'.repeat(32)
    const first = event()
    await updateSession(first, config, { user: 'daniel' })

    const importKey = vi.spyOn(globalThis.crypto.subtle, 'importKey')
    const session = await getSession(event(sessionCookie(first)), config)
    expect(session.data).toEqual({ user: 'daniel' })
    // the key of the seal itself is derived per cookie, from the one already imported
    expect(importKey.mock.calls.filter(([format, , algorithm]) => format === 'raw' && (algorithm === 'HKDF' || (algorithm as { name?: string }).name === 'HKDF'))).toEqual([])
  })

  it('tells byte passwords apart after one is changed in place', async () => {
    const bytes = new Uint8Array(32).fill(1)
    const first = event()
    await updateSession(first, { password: bytes }, { user: 'daniel' })
    bytes.fill(2)
    expect((await getSession(event(sessionCookie(first)), { password: bytes })).data).toEqual({})
  })

  it('ignores a cookie longer than one it could have written', async () => {
    const sealer = await createSealer({ secret: password, kdf: 'hkdf-sha256' }, { algorithm: 'aes-256-gcm' })
    const data = { blob: 'x'.repeat(4096) }
    const sealed = await sealer.seal({ nuxt: 1, id: globalThis.crypto.randomUUID(), data }, { aad: ['nuxt-session', 'nuxt-session'] })
    expect((await getSession(event(`nuxt-session=${sealed}`), config)).data).toEqual({})
  })
})

describe('session data', () => {
  const attack = () => JSON.parse('{"__proto__":{"admin":true},"theme":"dark"}') as Record<string, unknown>

  it.each(['new', 'existing'])('keeps a `__proto__` key from setting the prototype of a %s session', async (kind) => {
    const first = event()
    await updateSession(first, config, { user: 'daniel' })
    const e = kind === 'new' ? event() : event(sessionCookie(first))

    const session = await updateSession(e, config, attack())
    expect(session.data.admin).toBeUndefined()
    expect(session.data.theme).toBe('dark')

    const next = await getSession(event(sessionCookie(e)), config)
    expect(next.data.admin).toBeUndefined()
    expect(next.data.theme).toBe('dark')
  })

  it('names the session and offending path whose data cannot be sealed', async () => {
    await expect(updateSession(event(), config, { user: { at: new Date() } })).rejects.toMatchObject({
      status: 500,
      message: expect.stringMatching(/`nuxt-session`.*`session\.user\.at` is a `Date` instance.*JSON/),
    })
    await expect(updateSession(event(), config, { items: [1, 2n] })).rejects.toMatchObject({
      status: 500,
      message: expect.stringMatching(/`session\.items\[1\]` is a `bigint`/),
    })
  })

  it('reports the size of a session far over the limit without encrypting it', async () => {
    const encrypt = vi.spyOn(globalThis.crypto.subtle, 'encrypt')
    try {
      await getSession(event(), config)
      encrypt.mockClear()
      await expect(updateSession(event(), config, { blob: 'x'.repeat(100_000) })).rejects.toMatchObject({
        status: 500,
        message: expect.stringContaining('over the 4096 byte limit'),
      })
      expect(encrypt).not.toHaveBeenCalled()
    } finally {
      encrypt.mockRestore()
    }
  })

  it('does not leave rejected data (including symbols and getters) in memory after a failed update', async () => {
    const e = event()
    await updateSession(e, config, { user: 'daniel' })

    const sym = Symbol('bad')
    await expect(updateSession(e, config, { user: 'other', at: new Date() })).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, { score: Number.NaN })).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, { [sym]: 'nope' } as Record<string, unknown>)).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, { get at () { return new Date() } })).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, { blob: 'x'.repeat(5000) })).rejects.toMatchObject({ status: 500 })

    const current = await getSession(e, config)
    expect(current.data).toEqual({ user: 'daniel' })
    expect(Object.getOwnPropertySymbols(current.data)).toEqual([])

    await updateSession(e, config, { visits: 1 })
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ user: 'daniel', visits: 1 })
  })

  it('rejects an invalid `maxAge` or past `cookie.expires` before sealing', async () => {
    await expect(updateSession(event(), { ...config, maxAge: Number.NaN }, { user: 'daniel' })).rejects.toThrow(RangeError)
    await expect(updateSession(event(), { ...config, maxAge: -10 }, { user: 'daniel' })).rejects.toThrow(RangeError)
    await expect(updateSession(event(), { ...config, maxAge: 1.5 }, { user: 'daniel' })).rejects.toThrow(RangeError)
    await expect(updateSession(event(), { ...config, cookie: { expires: new Date(Date.now() - 1000) } }, { user: 'daniel' })).rejects.toMatchObject({
      status: 500,
      message: expect.stringContaining('cookie.expires'),
    })
  })
})

describe('the `vary` header', () => {
  it('includes `cookie` for a response that read a session', async () => {
    const first = event()
    await updateSession(first, config, { user: 'daniel' })
    const e = event(sessionCookie(first))
    e.res.headers.set('vary', 'accept-language')
    await getSession(e, config)
    await updateSession(e, config, { visits: 1 })
    expect(e.res.headers.get('vary')).toBe('accept-language, cookie')
  })
})

describe('the password type', () => {
  it('is a string or bytes, owned by `nuxt/server`', () => {
    expectTypeOf<SessionPassword>().toEqualTypeOf<string | Uint8Array>()
    expectTypeOf<SessionConfig['password']>().toEqualTypeOf<SessionPassword | undefined>()
  })
})

describe('the cookie size limit', () => {
  it('refuses to write a session larger than browsers accept', async () => {
    const e = event()
    await expect(updateSession(e, config, { blob: 'x'.repeat(5000) })).rejects.toMatchObject({
      status: 500,
      message: expect.stringContaining('over the 4096 byte limit'),
    })
  })
})

describe('without a `password`', () => {
  it('seals with a secret derived from `appSecret`, and reads it back', async () => {
    runtimeConfig.appSecret = 'a'.repeat(32)
    const first = event()
    await updateSession(first, {}, { user: 'daniel' })

    const session = await getSession(event(sessionCookie(first)))
    expect(session.data).toEqual({ user: 'daniel' })
  })

  it('derives a different secret for each cookie name', async () => {
    runtimeConfig.appSecret = 'a'.repeat(32)
    const first = event()
    await updateSession(first, { name: 'a' }, { user: 'daniel' })

    const cookie = sessionCookie(first, 'a').replace(/^a=/, 'b=')
    const session = await getSession(event(cookie), { name: 'b' })
    expect(session.data).toEqual({})
  })

  it('rejects a request when `appSecret` is unset, rather than starting a session', async () => {
    runtimeConfig.appSecret = ''
    const e = event()
    await expect(getSession(e)).rejects.toMatchObject({ status: 500, message: expect.stringContaining('NUXT_APP_SECRET') })
    expect(e.res.headers.getSetCookie()).toEqual([])
  })

  it('rejects a request carrying a cookie when `appSecret` is unset', async () => {
    runtimeConfig.appSecret = 'a'.repeat(32)
    const first = event()
    await updateSession(first, {}, { user: 'daniel' })

    runtimeConfig.appSecret = ''
    await expect(getSession(event(sessionCookie(first)))).rejects.toMatchObject({ status: 500 })
  })
})
