import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import vm from 'node:vm'
import { createSealer } from 'iron-webcrypto'
import { defaults as legacyDefaults, seal as legacyIronSeal } from 'iron-webcrypto/legacy'

import { createAsyncCache } from '../src/server/cache'
import { seal as sealIron, unseal as unsealIron } from '../src/server/iron'
import { clearSession, deriveSecret, getSession, updateSession, useSession } from '../src/server/index'
import type { RequestEvent, Session, SessionConfig, SessionData, SessionPassword, SessionUpdate } from '../src/server/index'

const runtimeConfig = vi.hoisted(() => ({ appSecret: '' }))

vi.mock('nuxt/internal/server-runtime-config', () => ({
  useRuntimeConfig: () => runtimeConfig,
}))

beforeEach(() => {
  runtimeConfig.appSecret = ''
})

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
    await updateSession(first, config, { user: 'daniel', temp: 'yes' })

    const second = event(sessionCookie(first))
    const session = await getSession(second, config)
    expect(session.data).toEqual({ user: 'daniel', temp: 'yes' })
    expect(second.res.headers.getSetCookie()).toEqual([])

    await updateSession(second, config, { temp: undefined })
    const third = await getSession(event(sessionCookie(second)), config)
    expect(third.data).toEqual({ user: 'daniel' })
    expect('temp' in third.data).toBe(false)

    await updateSession(second, config, { ephemeral: 'gone' })
    await updateSession(second, config, (data) => {
      delete data.ephemeral
      return undefined
    })
    expect('ephemeral' in (await getSession(second, config)).data).toBe(false)
    expect('ephemeral' in (await getSession(event(sessionCookie(second)), config)).data).toBe(false)
  })

  it('preserves unrelated Set-Cookie headers including ones sharing a name prefix', async () => {
    const e = event()
    e.res.headers.append('set-cookie', 'nuxt-session-other=1; Path=/')
    e.res.headers.append('set-cookie', 'theme=dark; Path=/')
    await updateSession(e, config, { user: 'daniel' })
    expect(e.res.headers.getSetCookie()).toEqual([
      'nuxt-session-other=1; Path=/',
      'theme=dark; Path=/',
      expect.stringMatching(/^nuxt-session=Fe26\.3\*/),
    ])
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

  it('expires the cookie where it was set, and stays cleared when the session is read again', async () => {
    const scoped = { ...config, cookie: { domain: 'nuxt.com', path: '/app', secure: false } }
    const e = event()
    await updateSession(e, scoped, { user: 'daniel' })
    await clearSession(e, scoped)
    await getSession(e, scoped)
    expect(e.res.headers.getSetCookie()).toEqual(['nuxt-session=; Max-Age=0; Domain=nuxt.com; Path=/app; HttpOnly; SameSite=Lax'])
  })

  it('clears a configured `cookie.expires`', async () => {
    const e = event()
    await clearSession(e, { ...config, cookie: { expires: new Date('2099-01-01T00:00:00Z') } })

    const [cookie] = e.res.headers.getSetCookie()
    expect(cookie).toContain('Max-Age=0')
    expect(cookie).not.toContain('Expires=')
  })

  it('mirrors session cookies onto `res.errHeaders` when present', async () => {
    const e = event()
    const errHeaders = new Headers()
    ;(e.res as { errHeaders?: Headers }).errHeaders = errHeaders

    await updateSession(e, config, { user: 'daniel' })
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

  it('does not crash on a legacy Fe26.2 cookie when using a byte password longer than 32 bytes, a Uint8Array subclass, or a multi-byte UTF-8 password', async () => {
    const legacySealed = await legacyIronSeal({ nuxt: 1, id: globalThis.crypto.randomUUID(), data: { user: 'daniel' } }, password, legacyDefaults)

    const longer = { password: new TextEncoder().encode('d'.repeat(64)) }
    expect((await getSession(event(`nuxt-session=${legacySealed}`), longer)).data).toEqual({})

    class TaggedBytes extends Uint8Array {}
    Object.defineProperty(TaggedBytes.prototype, Symbol.toStringTag, { value: 'TaggedBytes' })
    const subclass = { password: new TaggedBytes(64).fill(9) }
    expect((await getSession(event(`nuxt-session=${legacySealed}`), subclass)).data).toEqual({})

    // 16 UTF-16 code units = 32 UTF-8 bytes (valid for Fe26.3, rejected by Fe26.2's 32-char check)
    const multibyte = { password: 'é'.repeat(16) }
    expect((await getSession(event(`nuxt-session=${legacySealed}`), multibyte)).data).toEqual({})
  })

  it('reads a legacy Fe26.2 cookie sealed with an exact 32-byte Uint8Array password', async () => {
    const id = globalThis.crypto.randomUUID()
    const key32 = new Uint8Array(32).fill(5)
    const legacySealed = await legacyIronSeal({ nuxt: 1, id, data: { user: 'daniel' } }, key32, legacyDefaults)
    const loaded = await getSession(event(`nuxt-session=${legacySealed}`), { password: key32 })
    expect(loaded).toEqual({ id, data: { user: 'daniel' } })
  })

  it.each<[string, () => string | Promise<string>]>([
    ['malformed', () => 'Fe26.2*garbage'],
    ['truncated', async () => (await legacyIronSeal({ nuxt: 1, id: 'id', data: { user: 'daniel' } }, password, legacyDefaults)).slice(0, -4)],
    ['sealed with another password', () => legacyIronSeal({ nuxt: 1, id: 'id', data: { user: 'daniel' } }, 'b'.repeat(32), legacyDefaults)],
    ['expired', () => legacyIronSeal({ nuxt: 1, id: 'id', data: { user: 'daniel' } }, password, { ...legacyDefaults, ttl: 1, localtimeOffsetMsec: -120_000 })],
  ])('starts an empty session for a Fe26.2 cookie that is %s', async (_, seal) => {
    const e = event(`nuxt-session=${await seal()}`)
    expect((await getSession(e, config)).data).toEqual({})
    expect(sessionCookie(e)).toMatch(/^nuxt-session=Fe26\.3\*/)
  })

  it('surfaces invalid password configuration errors instead of swallowing them', async () => {
    const first = event()
    await updateSession(first, config, { user: 'daniel' })
    const cookie = sessionCookie(first)

    await expect(getSession(event(cookie), { password: '' })).rejects.toThrow(RangeError)
    await expect(getSession(event(cookie), { password: 'short' })).rejects.toThrow(RangeError)
    await expect(getSession(event(cookie), { password: new Uint8Array(16) })).rejects.toThrow(RangeError)
    await expect(getSession(event(cookie), { password: 123 as unknown as SessionPassword })).rejects.toThrow(TypeError)

    // Non-Uint8Array TypedArrays must still reject even when a Uint8Array with matching numeric elements is cached
    await updateSession(event(), { password: new Uint8Array(32).fill(7) }, { user: 'daniel' })
    await expect(getSession(event(cookie), { password: new Uint16Array(32).fill(7) as unknown as SessionPassword })).rejects.toThrow(TypeError)
  })

  it('snapshots byte passwords synchronously and does not alias lone surrogates in the sealer cache', async () => {
    // Mutating/zeroing a Uint8Array immediately after calling seal() must neither affect the in-flight seal nor poison the sealer cache
    const key = new Uint8Array(32).fill(0x42)
    const pending = sealIron({ user: 'daniel' }, key, ['nuxt-session', 'toctou'], 0)
    key.fill(0)
    const first = await pending

    expect(await unsealIron(first, new Uint8Array(32).fill(0x42), ['nuxt-session', 'toctou'])).toEqual({ user: 'daniel' })
    expect(await unsealIron(first, new Uint8Array(32).fill(0), ['nuxt-session', 'toctou'])).toBeUndefined()

    const second = await sealIron({ user: 'after' }, new Uint8Array(32).fill(0x42), ['nuxt-session', 'toctou'], 0)
    expect(await unsealIron(second, new Uint8Array(32).fill(0x42), ['nuxt-session', 'toctou'])).toEqual({ user: 'after' })
    expect(await unsealIron(second, new Uint8Array(32).fill(0), ['nuxt-session', 'toctou'])).toBeUndefined()

    // Legacy Fe26.2 unseal also snapshots Uint8Array passwords synchronously
    const legacyKey = new Uint8Array(32).fill(0x33)
    const legacyToken = await legacyIronSeal({ user: 'legacy' }, legacyKey, legacyDefaults)
    const unsealPending = unsealIron(legacyToken, legacyKey, ['nuxt-session', 'toctou'])
    legacyKey.fill(0)
    expect(await unsealPending).toEqual({ user: 'legacy' })

    // A lone surrogate must reject rather than hit the cache entry for U+FFFD
    const replacement = event()
    await updateSession(replacement, { password: '\uFFFD' + 's'.repeat(32) }, { user: 'valid' })
    await expect(getSession(event(sessionCookie(replacement)), { password: '\uD800' + 's'.repeat(32) })).rejects.toThrow(RangeError)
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

  it.each([
    ['nuxt-session', 'Fe26.3**A256GCM**4DB9JIhZvbSXXS1zjvfiOqsfnfR3DSBW*nWb6N26bz1dEJ9hxqxif1G6r1i-YEv6IRTmLpeS2lt_pdZqXzdVjLXOg2gT76XpUpM9rT9EfKtUO7PthQ0lI6g0oanyed5vjQVeVYGgFAVjCe1vV_dqj-hF27WNlrD2lNslntAboIvVEpOzMwnjDAW48TKgfd8L2QI6jjYIqkQ'],
    ['account', 'Fe26.3**A256GCM**6TIyIXmVeaDQ6PnqCZY-nYG4WLBAmWME*0wPXiluSDEvvk1tekZTS5NOTxdymGyTwSIPRzMLoLwFuz9KOWkJ0i49v4mENEV36257X0O2etnrJQBzZmUqY_gWYFcVNfsGBmX9NopFemq47klnPFg-FDaI6DZN7LZZafi5R5X-YEyVT42cSOjwSlHhbBtZqEX8LA2vhLSLKbA'],
  ])('reads a fixed `%s` cookie, so sessions stay valid across releases', async (name, sealed) => {
    expect((await getSession(event(`${name}=${sealed}`), { ...config, name })).data).toEqual({ user: 'daniel' })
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

describe('writes that overlap', () => {
  afterEach(() => { vi.restoreAllMocks() })

  async function signedIn () {
    const first = event()
    await updateSession(first, config, { user: 'daniel' })
    return event(sessionCookie(first))
  }

  it('applies overlapping writes in order even when an earlier write is slow', async () => {
    const e = await signedIn()
    await getSession(e, config)

    const { release, started } = holdSeals(index => index === 0)
    const older = updateSession(e, config, { visits: 1 })
    await vi.waitFor(() => expect(started()).toBe(1))
    const newer = updateSession(e, config, { visits: 2 })
    await new Promise(resolve => setTimeout(resolve, 20)) // let `newer` race ahead if nothing holds it back
    release()
    await Promise.all([older, newer])

    expect(e.res.headers.getSetCookie()).toHaveLength(1)
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ user: 'daniel', visits: 2 })
  })

  it('does not lose a write that starts while another is being sealed', async () => {
    const e = await signedIn()
    await getSession(e, config)

    const { release, started } = holdSeals(index => index === 0)
    const increment = (data: SessionData) => ({ visits: (data.visits as number ?? 0) + 1 })
    const first = updateSession(e, config, increment)
    await vi.waitFor(() => expect(started()).toBe(1))
    const second = updateSession(e, config, increment)
    await new Promise(resolve => setTimeout(resolve, 20)) // let `second` finish if nothing holds it back
    release()
    await Promise.all([first, second])

    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ user: 'daniel', visits: 2 })
  })

  it('isolates a concurrent failing update from a sibling valid update', async () => {
    const e = await signedIn()
    const [failed, written] = await Promise.allSettled([
      updateSession(e, config, { at: new Date() }),
      updateSession(e, config, { visits: 1 }),
    ])
    expect(failed.status).toBe('rejected')
    expect(written.status).toBe('fulfilled')
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ user: 'daniel', visits: 1 })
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

    expect((await update).data).toEqual({})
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

  it.each<[string, (e: RequestEvent) => Promise<unknown>, RegExp, SessionData]>([
    ['an update', e => updateSession(e, config, { user: 'daniel' }), /^nuxt-session=Fe26\.3\*/, { user: 'daniel' }],
    ['a clear', e => clearSession(e, config), /^nuxt-session=;.*Max-Age=0/, {}],
  ])('does not overwrite %s with the empty session `getSession` was still sealing', async (_, write, cookie, data) => {
    const e = event()
    const { release, started } = holdSeals(index => index === 0)
    const loading = getSession(e, config)
    await vi.waitFor(() => expect(started()).toBe(1))
    const writing = write(e)
    release()
    await writing

    expect(await loading).toBe(await getSession(e, config))
    expect(e.res.headers.getSetCookie()).toEqual([expect.stringMatching(cookie)])
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual(data)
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

  it('seals once for an update that starts a session (including with a concurrent `getSession` in either order)', async () => {
    await getSession(event(), config)
    const encrypt = vi.spyOn(globalThis.crypto.subtle, 'encrypt')
    const first = event()
    await Promise.all([
      updateSession(first, config, { user: 'daniel' }),
      getSession(first, config),
    ])
    expect(encrypt).toHaveBeenCalledTimes(1)

    await getSession(first, config)
    expect(encrypt).toHaveBeenCalledTimes(1)

    encrypt.mockClear()
    const second = event()
    await Promise.all([
      getSession(second, config),
      updateSession(second, config, { user: 'daniel' }),
    ])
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

  it('tells a text password from bytes that read the same', async () => {
    const bytes = new Uint8Array(32).fill(7)
    const first = event()
    await updateSession(first, { password: bytes }, { user: 'daniel' })
    expect((await getSession(event(sessionCookie(first)), { password: bytes.join() })).data).toEqual({})
  })

  it('ignores a cookie longer than one it could have written', async () => {
    const sealer = await createSealer({ secret: password, kdf: 'hkdf-sha256' }, { algorithm: 'aes-256-gcm' })
    const data = { blob: 'x'.repeat(4096) }
    const sealed = await sealer.seal({ nuxt: 1, id: globalThis.crypto.randomUUID(), data }, { aad: ['nuxt-session', 'nuxt-session'] })
    expect((await getSession(event(`nuxt-session=${sealed}`), config)).data).toEqual({})

    const legacy = await legacyIronSeal({ nuxt: 1, id: globalThis.crypto.randomUUID(), data }, password, legacyDefaults)
    expect((await getSession(event(`nuxt-session=${legacy}`), config)).data).toEqual({})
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
      unhandled: true,
      message: expect.stringMatching(/`nuxt-session`.*`session\.user\.at` is of type `Date`.*JSON/),
    })
    await expect(updateSession(event(), config, { items: [1, 2n] })).rejects.toMatchObject({
      status: 500,
      unhandled: true,
      message: expect.stringMatching(/`session\.items\.1` is of type `BigInt`/),
    })
    await expect(updateSession(event(), config, { items: [1, undefined] })).rejects.toMatchObject({
      status: 500,
      unhandled: true,
      message: expect.stringMatching(/`session\.items\.1` is of type `Undefined`/),
    })
    await expect(updateSession(event(), config, { nested: { get bad () { throw '' } } })).rejects.toMatchObject({
      status: 500,
      unhandled: true,
      message: expect.stringMatching(/cannot be stored/),
    })

    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    await expect(updateSession(event(), config, { cycle })).rejects.toMatchObject({
      status: 500,
      message: expect.stringMatching(/`session\.cycle\.self` is a circular reference/),
    })

    const shared = { ok: true }
    await expect(updateSession(event(), config, { first: shared, second: shared, at: new Date() })).rejects.toMatchObject({
      message: expect.stringMatching(/`session\.at` is of type `Date`/),
    })

    // eslint-disable-next-line no-sparse-arrays
    await expect(updateSession(event(), config, { sparse: [1, , 3] })).rejects.toMatchObject({
      status: 500,
      message: expect.stringMatching(/its data must be JSON/),
    })

    const forged = Object.create(Object.create(null))
    await expect(updateSession(event(), config, { forged })).rejects.toMatchObject({
      status: 500,
      message: expect.stringMatching(/its data must be JSON/),
    })

    const crossRealmArray = vm.runInNewContext('[1, 2]')
    await expect(updateSession(event(), config, { items: crossRealmArray, at: new Date() })).rejects.toMatchObject({
      status: 500,
      message: expect.stringMatching(/`session\.at` is of type `Date`/),
    })
  })

  it('reports the size of a session far over the limit without encrypting it', async () => {
    const encrypt = vi.spyOn(globalThis.crypto.subtle, 'encrypt')
    try {
      await getSession(event(), config)
      encrypt.mockClear()
      await expect(updateSession(event(), config, { blob: 'x'.repeat(10_000) })).rejects.toMatchObject({
        status: 500,
        message: expect.stringContaining('over the 4096 byte limit'),
      })
      expect(encrypt).not.toHaveBeenCalled()
    } finally {
      encrypt.mockRestore()
    }
  })

  it('does not leave rejected data (including symbols, getters, and direct updater mutations) in memory after a failed update', async () => {
    const e = event()
    await updateSession(e, config, { user: 'daniel' })

    const sym = Symbol('bad')
    await expect(updateSession(e, config, { user: 'other', at: new Date() })).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, { score: Number.NaN })).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, { [sym]: 'nope' } as Record<string, unknown>)).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, { get at () { return new Date() } })).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, { user: 'corrupted', get boom () { throw new Error('boom') } })).rejects.toThrow('boom')
    await expect(updateSession(e, config, (data) => {
      data.at = new Date()
      return undefined
    })).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, { blob: 'x'.repeat(5000) })).rejects.toMatchObject({ status: 500 })
    await expect(updateSession(e, config, ['a', 'b'] as unknown as SessionData)).rejects.toThrow(TypeError)
    await expect(updateSession(e, config, new Date() as unknown as SessionData)).rejects.toThrow(TypeError)
    await expect(updateSession(e, config, new Map([['a', 1]]) as unknown as SessionData)).rejects.toThrow(TypeError)
    await expect(updateSession(e, config, new Uint8Array([1, 2]) as unknown as SessionData)).rejects.toThrow(TypeError)
    await expect(updateSession(e, config, (() => Promise.resolve({ user: 'async' })) as unknown as SessionData)).rejects.toThrow(TypeError)

    const current = await getSession(e, config)
    expect(current.data).toEqual({ user: 'daniel' })
    expect(Object.getOwnPropertySymbols(current.data)).toEqual([])

    await updateSession(e, config, { visits: 1 })
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ user: 'daniel', visits: 1 })
  })

  it('expires a session with a negative `maxAge` at once', async () => {
    vi.useFakeTimers()
    try {
      const expired = { ...config, maxAge: -10 }
      const e = event()
      await updateSession(e, expired, { user: 'daniel' })
      expect(e.res.headers.getSetCookie()[0]).toContain('Max-Age=0')
      vi.advanceTimersByTime(61_000) // past the clock skew that is tolerated
      expect((await getSession(event(sessionCookie(e)), expired)).data).toEqual({})
    } finally {
      vi.useRealTimers()
    }
  })

  it('accepts a `maxAge` longer than any real lifetime and fractional `maxAge` values', async () => {
    const forever = { ...config, maxAge: Number.MAX_SAFE_INTEGER }
    const e = event()
    await updateSession(e, forever, { user: 'daniel' })
    expect((await getSession(event(sessionCookie(e)), forever)).data).toEqual({ user: 'daniel' })

    for (const maxAge of [0.29, 1.0005, 59.9999]) {
      const fractional = event()
      await updateSession(fractional, { ...config, maxAge, cookie: { maxAge: 60 } }, { user: 'daniel' })
      expect((await getSession(event(sessionCookie(fractional)), { ...config, maxAge, cookie: { maxAge: 60 } })).data).toEqual({ user: 'daniel' })
    }
  })

  it('keeps a session for `maxAge` seconds after its last write, in the cookie and in the seal', async () => {
    vi.useFakeTimers()
    try {
      const lasting = { ...config, maxAge: 3600 }
      const first = event()
      await updateSession(first, lasting, { user: 'daniel' })
      expect(first.res.headers.getSetCookie()[0]).toContain('Max-Age=3600')

      vi.advanceTimersByTime(3_599_000)
      const second = event(sessionCookie(first))
      expect((await updateSession(second, lasting, { visits: 1 })).data).toEqual({ user: 'daniel', visits: 1 })

      vi.advanceTimersByTime(3_599_000)
      expect((await getSession(event(sessionCookie(second)), lasting)).data).toEqual({ user: 'daniel', visits: 1 })
      // 60s of clock skew is tolerated
      vi.advanceTimersByTime(62_000)
      expect((await getSession(event(sessionCookie(second)), lasting)).data).toEqual({})
    } finally {
      vi.useRealTimers()
    }
  })

  it('treats `maxAge: 0` as a non-expiring session without a `Max-Age` attribute', async () => {
    vi.useFakeTimers()
    try {
      const first = event()
      await updateSession(first, { ...config, maxAge: 0 }, { user: 'daniel' })
      expect(first.res.headers.getSetCookie()[0]).not.toContain('Max-Age=')
      vi.advanceTimersByTime(1000 * 60 * 60 * 24 * 365)
      expect((await getSession(event(sessionCookie(first)), { ...config, maxAge: 0 })).data).toEqual({ user: 'daniel' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards explicit `cookie.maxAge` and `cookie.expires` options to `Set-Cookie`', async () => {
    const future = new Date('2099-01-01T00:00:00Z')
    const withFuture = event()
    await updateSession(withFuture, { ...config, cookie: { expires: future } }, { user: 'daniel' })
    expect(withFuture.res.headers.getSetCookie()[0]).toContain(`Expires=${future.toUTCString()}`)

    const withZero = event()
    await updateSession(withZero, { ...config, cookie: { maxAge: 0 } }, { user: 'daniel' })
    expect(withZero.res.headers.getSetCookie()[0]).toContain('Max-Age=0')

    const withBoth = event()
    await updateSession(withBoth, { ...config, maxAge: 3600, cookie: { maxAge: 60 } }, { user: 'daniel' })
    expect(withBoth.res.headers.getSetCookie()[0]).toContain('Max-Age=60;')

    const past = new Date('2020-01-01T00:00:00Z')
    const withPast = event()
    await updateSession(withPast, { ...config, maxAge: 60, cookie: { expires: past } }, { user: 'daniel' })
    expect(withPast.res.headers.getSetCookie()[0]).toContain(`Expires=${past.toUTCString()}`)
  })
})

describe('data handling', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('keeps a change made to `data` while an update is being sealed', async () => {
    const e = event()
    const session = await useSession(e, config)
    await session.update({ user: 'daniel' })

    const { release, started } = holdSeals(index => index === 0)
    const saving = session.update({ seen: true })
    await vi.waitFor(() => expect(started()).toBe(1))
    session.data.cart = ['sku']
    session.data.user = 'sam'
    release()
    await saving
    await session.update({})
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ user: 'sam', seen: true, cart: ['sku'] })
  })

  it('does not expire a session whose `maxAge` is not set to a number', async () => {
    vi.useFakeTimers()
    try {
      const e = event()
      await updateSession(e, { ...config, maxAge: Number.NaN }, { user: 'daniel' })
      expect(e.res.headers.getSetCookie()[0]).not.toContain('Max-Age')
      vi.advanceTimersByTime(1000 * 60 * 60 * 24 * 365)
      expect((await getSession(event(sessionCookie(e)), { ...config, maxAge: Number.NaN })).data).toEqual({ user: 'daniel' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells Buffer passwords that are not UTF-8 apart', async () => {
    const first = event()
    await updateSession(first, { password: Buffer.alloc(32, 0xFE) }, { user: 'daniel' })
    expect((await getSession(event(sessionCookie(first)), { password: Buffer.alloc(32, 0xFE) })).data).toEqual({ user: 'daniel' })
    expect((await getSession(event(sessionCookie(first)), { password: Buffer.alloc(32, 0xFF) })).data).toEqual({})
  })

  it.each<[string, (data: SessionData) => unknown]>([
    ['a number', data => (data.visits as number)++],
    ['`false`', (data) => { data.visits = 2; return false }],
  ])('saves what an updater changed when it returns %s', async (_, update) => {
    const e = event()
    await updateSession(e, config, { visits: 1 })
    await updateSession(e, config, update as SessionUpdate)
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ visits: 2 })
  })

  it('saves what an updater changes on `session.data` itself in assignment order and rolls back on failure', async () => {
    const e = event()
    const session = await useSession(e, config)
    await session.update({ visits: 1, draft: true })
    await session.update((data) => {
      session.data.visits = 2
      data.visits = 3
      delete session.data.draft
      return { user: 'daniel' }
    })
    expect(session.data).toEqual({ visits: 3, user: 'daniel' })
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ visits: 3, user: 'daniel' })

    await expect(session.update(() => {
      session.data.bad = new Date()
      return undefined
    })).rejects.toMatchObject({ status: 500 })
    expect(session.data).toEqual({ visits: 3, user: 'daniel' })

    const ref = session.data
    await session.update(() => {
      ref.visits = 4
      return undefined
    })
    expect(ref.visits).toBe(4)
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ visits: 4, user: 'daniel' })

    await session.update(data => Object.assign(data, { visits: 5 }))
    expect(session.data).toEqual({ visits: 5, user: 'daniel' })
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ visits: 5, user: 'daniel' })

    await session.update((data) => {
      delete data.user
      return data
    })
    expect(session.data).toEqual({ visits: 5 })
    expect((await getSession(event(sessionCookie(e)), config)).data).toEqual({ visits: 5 })
  })

  it.each<[string, () => unknown]>([
    ['a promise', () => Promise.resolve({ user: 'daniel' })],
    ['a thenable', () => ({ user: 'daniel', then () {} })],
  ])('rejects an updater that returns %s', async (_, update) => {
    const session = await useSession(event(), config)
    await expect(session.update(update as never)).rejects.toThrow('must be a plain object')
    expect(session.data).toEqual({})
  })

  it('accepts a class instance and plain objects with a non-function `then` property as an update', async () => {
    class Q { [k: string]: unknown }
    const q = new Q(); q.user = 'daniel'
    expect((await updateSession(event(), config, q)).data).toEqual({ user: 'daniel' })
    expect((await updateSession(event(), config, { then: '/dashboard' })).data).toEqual({ then: '/dashboard' })
  })
})

describe('the password type', () => {
  it('is a string or bytes, owned by `nuxt/server`', () => {
    expectTypeOf<SessionPassword>().toEqualTypeOf<string | Uint8Array>()
    expectTypeOf<SessionConfig['password']>().toEqualTypeOf<SessionPassword | undefined>()
  })
})

describe('the cookie size limit', () => {
  it('refuses to write a session whose serialized cookie attributes push it over 4096 bytes', async () => {
    // sealed ticket fits under 4096 chars, but name + attributes push the serialized Set-Cookie over 4096 bytes
    const e = event()
    await expect(updateSession(e, config, { blob: 'x'.repeat(2880) })).rejects.toMatchObject({
      status: 500,
      unhandled: true,
      message: expect.stringMatching(/is \d+ bytes, over the 4096 byte limit/),
    })
  })
})

describe('`createAsyncCache`', () => {
  it('evicts the least-recently-used entry and does not cache rejections', async () => {
    const cache = createAsyncCache<string>(2)
    let callsA = 0
    let callsB = 0
    let callsC = 0
    expect(await cache('a', () => Promise.resolve(`a${++callsA}`))).toBe('a1')
    expect(await cache('b', () => Promise.resolve(`b${++callsB}`))).toBe('b1')
    // refresh `a` so `b` becomes least-recently-used
    expect(await cache('a', () => Promise.resolve(`a${++callsA}`))).toBe('a1')
    // inserting `c` evicts `b`; cache now holds [`a`, `c`] with `a` as LRU
    expect(await cache('c', () => Promise.resolve(`c${++callsC}`))).toBe('c1')

    // async rejection does not evict existing entries (including LRU `a`) and is not cached
    await expect(cache('async-bad', () => Promise.reject(new Error('async boom')))).rejects.toThrow('async boom')
    await expect(cache('async-bad', () => Promise.reject(new Error('still down')))).rejects.toThrow('still down')
    expect(await cache('a', () => Promise.resolve(`a${++callsA}`))).toBe('a1')
    expect(await cache('c', () => Promise.resolve(`c${++callsC}`))).toBe('c1')
    expect(callsA).toBe(1)
    expect(callsC).toBe(1)

    // `b` really was evicted when `c` was inserted, and `async-bad` can succeed on retry
    expect(await cache('b', () => Promise.resolve(`b${++callsB}`))).toBe('b2')
    expect(await cache('async-bad', () => Promise.resolve('recovered'))).toBe('recovered')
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

  it('reads a session written by Nuxt 4.7', async () => {
    // the 4.7 payload, sealed by `iron-webcrypto` v1 with the secret 4.7 derives from this `appSecret`
    runtimeConfig.appSecret = '0123456789abcdef'.repeat(4)
    const sealed = 'Fe26.2**49b40b9542f17f3ffb5728c639970fdd175eff69893c1a6f1b95f446738b80c1*2aUcK-kzjrd1f46IaoFedQ*ZanJ76rMarOcfqFxie1v5d-_JKW0xZCHLDQC7hUaRKsQdSdXGWfjJkngmBJquF1GJs7EnA1Qt-rmU2TsImRR-Bv4w812k2TsUrhfoHJ808s**a43b8a7a92dc7d648f093ef122262f91b4c99162a4de9bd5bd6a64e8b0342221*gBG7b0rb9n8BMQVCiJ9NCi-OEB-hTZJHa2N2GIE_4fM'
    expect(await getSession(event(`nuxt-session=${sealed}`))).toEqual({
      id: '11111111-2222-4333-8444-555555555555',
      data: { user: 'daniel' },
    })
  })

  it('derives a different secret for each cookie name', async () => {
    runtimeConfig.appSecret = 'a'.repeat(32)
    // seal a legacy Fe26.2 token (which carries no AAD) with the secret derived for `a`,
    // proving `b` uses a distinct derived secret rather than relying only on Fe26.3 context binding
    const secretA = await deriveSecret('nuxt-session:a')
    const legacy = await legacyIronSeal({ nuxt: 1, id: globalThis.crypto.randomUUID(), data: { user: 'daniel' } }, secretA, legacyDefaults)
    expect((await getSession(event(`a=${legacy}`), { name: 'a' })).data).toEqual({ user: 'daniel' })
    expect((await getSession(event(`b=${legacy}`), { name: 'b' })).data).toEqual({})
  })

  it('rejects a request when `appSecret` is unset, rather than starting a session', async () => {
    runtimeConfig.appSecret = ''
    const e = event()
    await expect(getSession(e)).rejects.toMatchObject({ status: 500, message: expect.stringContaining('NUXT_APP_SECRET') })
    expect(e.res.headers.getSetCookie()).toEqual([])
  })

  it('has the code that used the session in the stack of an error', async () => {
    runtimeConfig.appSecret = ''
    const readInHandler = async () => { await getSession(event()) }
    const error = await readInHandler().catch((error: Error) => error)
    expect((error as Error).stack).toContain('readInHandler')
  })

  it('rejects a request carrying a cookie when `appSecret` is unset, and retries cleanly once configured', async () => {
    runtimeConfig.appSecret = 'a'.repeat(32)
    const first = event()
    await updateSession(first, {}, { user: 'daniel' })

    runtimeConfig.appSecret = ''
    const incoming = event(sessionCookie(first))
    await expect(getSession(incoming)).rejects.toMatchObject({ status: 500 })

    // the failed load must not be cached on the event
    runtimeConfig.appSecret = 'a'.repeat(32)
    await expect(getSession(incoming)).resolves.toMatchObject({ data: { user: 'daniel' } })
  })
})
