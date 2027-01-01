import type { CookieSerializeOptions } from '../app/types/cookie'
import { serialize } from 'cookie-es'
import type { RequestEvent } from 'nuxt/schema'

import { createError } from '../app/error'
import { hasCacheDirective } from '../runtime/server/renderer/headers'
import { getCookie, setCookie } from './index'
import { seal, unseal } from './iron'
import { deriveSecret } from './secret'

/**
 * The part of the event the session helpers use.
 *
 * @since 4.6.0
 */
export type SessionEvent = Pick<RequestEvent, 'req' | 'res'>

/** @since 4.6.0 */
export type SessionData = Record<string, unknown>

/** @since 4.6.0 */
export interface Session<T extends SessionData = SessionData> {
  /** Generated when the session is created; stable across updates. */
  id: string
  data: T
}

/**
 * 32 characters or more, or 32 bytes or more.
 *
 * @since 4.6.0
 */
export type SessionPassword = string | Uint8Array

/** @since 4.6.0 */
export interface SessionConfig {
  /**
   * The secret to seal with. Defaults to one derived from `appSecret` for the
   * cookie name.
   */
  password?: SessionPassword
  /** Cookie name. Defaults to `nuxt-session`. */
  name?: string
  /** Lifetime in seconds of both the cookie and the sealed value. */
  maxAge?: number
  /** Merged over `httpOnly`, `secure`, `sameSite: 'lax'` and `path: '/'`. */
  cookie?: CookieSerializeOptions
}

/**
 * A session with the operations that write it back, as {@link useSession} returns it.
 *
 * @since 4.6.0
 */
export interface SessionManager<T extends SessionData = SessionData> {
  readonly id: string
  readonly data: T
  update: (update: SessionUpdate<T>) => Promise<SessionManager<T>>
  clear: () => Promise<SessionManager<T>>
}

/** @since 4.6.0 */
export type SessionUpdate<T extends SessionData = SessionData> = Partial<T> | ((data: T) => Partial<T> | undefined)

const DEFAULT_NAME = 'nuxt-session'

/** Browsers reject a cookie whose serialised form exceeds this. */
const MAX_COOKIE_BYTES = 4096

interface SessionEntry {
  loading: Promise<Session<any>>
  session?: Session<any>
}

/**
 * Where an event holds its sessions, which the event a page renders with takes over. On Nitro,
 * pages are in a bundle that has its own copy of this module.
 *
 * A request holds an object here that identifies it, which a proxy of the request has as well.
 */
const SESSIONS = Symbol.for('nuxt:sessions')

interface EventSessions {
  request: object
  entries: Map<string, SessionEntry>
  /** The event had sessions for another request, whose cookies this one can lack. */
  replaced: boolean
  /** The names of the sessions that were cleared, whose cookies are not read again. */
  cleared: Set<string>
}

/** Tags a sealed payload as a Nuxt session, so values sealed by other libraries with the same password are rejected. */
const PAYLOAD_VERSION = 1

interface SealedSession<T extends SessionData> extends Session<T> {
  nuxt: typeof PAYLOAD_VERSION
}

/**
 * The session for the request, with the operations that write it back.
 *
 * @example
 * ```ts
 * // server/api/visits.ts
 * import { defineHandler, useSession } from 'nuxt/server'
 *
 * export default defineHandler(async (event) => {
 *   const session = await useSession<{ visits: number }>(event)
 *   await session.update(data => ({ visits: (data.visits ?? 0) + 1 }))
 *   return { visits: session.data.visits }
 * })
 * ```
 *
 * @remarks The sealed cookie format may change in a minor release; existing sessions are read in the old format and resealed in the new one on their next write.
 *
 * @since 4.6.0
 */
export async function useSession<T extends SessionData = SessionData> (event: SessionEvent, config: SessionConfig = {}): Promise<SessionManager<T>> {
  const req = event.req
  const sessions = sessionsOf(event)
  const initial = await getSession<T>(event, config)
  // keeps the request, which a cached route replaces on the event while middleware waits for it
  const own = { req, get res () { return event.res }, [SESSIONS]: sessions }
  const name = config.name ?? DEFAULT_NAME
  const current = () => (sessions.entries.get(name)?.session ?? initial) as Session<T>

  const manager: SessionManager<T> = {
    get id () {
      return current().id
    },
    get data () {
      return current().data
    },
    async update (update) {
      await updateSession<T>(own, config, update)
      return manager
    },
    async clear () {
      await clearSession(own, config)
      return manager
    },
  }

  return manager
}

/**
 * The session for the request: unsealed from its cookie, or created empty and
 * sealed into the response when there is no cookie or it cannot be unsealed.
 * Unsealed once per request.
 *
 * @since 4.6.0
 */
export function getSession<T extends SessionData = SessionData> (event: SessionEvent, config: SessionConfig = {}): Promise<Session<T>> {
  const name = config.name ?? DEFAULT_NAME
  const sessions = sessionsOf(event)
  let entry = sessions.entries.get(name)
  if (!entry) {
    const loading = loadSession<T>(event, config, sessions)
    entry = { loading }
    sessions.entries.set(name, entry)
    loading.then((session) => { entry!.session = session }, () => {
      if (sessions.entries.get(name) === entry) {
        sessions.entries.delete(name)
      }
    })
  }
  return entry.loading as Promise<Session<T>>
}

async function loadSession<T extends SessionData> (event: SessionEvent, config: SessionConfig, sessions: EventSessions): Promise<Session<T>> {
  try {
    varyOnCookie(event)
  } catch {
    // the response has already started, which does not stop the session from being read
  }
  const name = config.name ?? DEFAULT_NAME
  const sealed = !sessions.cleared.has(name) && getCookie(event, name)
  const unsealed = sealed ? await unsealSession<T>(sealed, config) : undefined
  if (unsealed) {
    return unsealed
  }
  const session: Session<T> = { id: globalThis.crypto.randomUUID(), data: Object.create(null) }
  // saving an empty session would replace the one of a visitor whose cookie is left out
  if (!sessions.replaced) {
    await sealSession(event, config, session)
  }
  return session
}

/**
 * Merge data into the session and reseal it.
 *
 * @since 4.6.0
 */
export async function updateSession<T extends SessionData = SessionData> (event: SessionEvent, config: SessionConfig = {}, update?: SessionUpdate<T>): Promise<Session<T>> {
  const session = await getSession<T>(event, config)
  const patch = typeof update === 'function' ? update(session.data) : update
  if (patch) {
    Object.assign(session.data, patch)
  }
  await sealSession(event, config, session)
  sessionsOf(event).cleared.delete(config.name ?? DEFAULT_NAME)
  return session
}

/**
 * Discard the session and expire its cookie.
 *
 * @since 4.6.0
 */
export function clearSession (event: SessionEvent, config: SessionConfig = {}): Promise<void> {
  const name = config.name ?? DEFAULT_NAME
  const session: Session = { id: globalThis.crypto.randomUUID(), data: Object.create(null) }
  const { entries, cleared } = sessionsOf(event)
  cleared.add(name)
  entries.set(name, { loading: Promise.resolve(session), session })
  varyOnCookie(event)
  setSessionCookie(event, name, '', { ...cookieOptions(config), maxAge: 0 })
  return Promise.resolve()
}

function sessionsOf (event: SessionEvent & { [SESSIONS]?: EventSessions }): EventSessions {
  const request = (event.req as { [SESSIONS]?: object })[SESSIONS] ??= {}
  const sessions = event[SESSIONS]
  // a cached route has a request of its own, so it does not get the sessions of middleware
  return sessions?.request === request ? sessions : event[SESSIONS] = { request, entries: new Map(), replaced: !!sessions, cleared: sessions?.cleared ?? new Set() }
}

async function unsealSession<T extends SessionData> (sealed: string, config: SessionConfig): Promise<Session<T> | undefined> {
  const password = await resolvePassword(config)
  const unsealed = await unseal(sealed, password, {
    ttl: config.maxAge ? config.maxAge * 1000 : 0,
  }).catch(() => undefined) as SealedSession<T> | undefined
  if (unsealed?.nuxt === PAYLOAD_VERSION && typeof unsealed.id === 'string' && unsealed.data) {
    return { id: unsealed.id, data: unsealed.data }
  }
}

async function sealSession (event: SessionEvent, config: SessionConfig, session: Session<any>): Promise<void> {
  const name = config.name ?? DEFAULT_NAME
  const payload: SealedSession<any> = { nuxt: PAYLOAD_VERSION, id: session.id, data: session.data }
  const sealed = await seal(payload, await resolvePassword(config), {
    ttl: config.maxAge ? config.maxAge * 1000 : 0,
  })

  const options = cookieOptions(config)
  const size = serialize(name, sealed, options).length
  if (size > MAX_COOKIE_BYTES) {
    throw createError({
      status: 500,
      message: `Session cookie \`${name}\` is ${size} bytes, over the ${MAX_COOKIE_BYTES} byte limit browsers accept. Store less in the session, or keep the data server-side and reference it by id.`,
    })
  }

  setSessionCookie(event, name, sealed, options)
}

/** Response headers that survive error responses (such as h3 v2's `errHeaders`) alongside `event.res.headers`. */
function responseHeaders (event: SessionEvent): Headers[] {
  const { headers } = event.res
  const errHeaders = (event.res as { errHeaders?: unknown }).errHeaders
  return errHeaders instanceof Headers && errHeaders !== headers ? [headers, errHeaders] : [headers]
}

/** Keep a shared cache from serving a response that depends on the session to someone else. */
function varyOnCookie (event: SessionEvent): void {
  const cacheControl = event.res.headers.get('cache-control')
  for (const headers of responseHeaders(event)) {
    if (!/(?:^|,)\s*(?:\*|cookie)\s*(?:,|$)/i.test(headers.get('vary') || '')) {
      headers.append('vary', 'cookie')
    }
    if (!headers.has('cache-control')) {
      // `errHeaders` can lack what the app has set on `headers`
      headers.set('cache-control', hasCacheDirective(cacheControl, 'no-store') ? cacheControl! : 'private')
    }
  }
}

/** One `Set-Cookie` per session name, however often it is written in a request. */
function setSessionCookie (event: SessionEvent, name: string, value: string, options: CookieSerializeOptions): void {
  const prefix = `${name}=`
  const others = event.res.headers.getSetCookie().filter(cookie => !cookie.startsWith(prefix))
  event.res.headers.delete('set-cookie')
  for (const cookie of others) {
    event.res.headers.append('set-cookie', cookie)
  }
  setCookie(event, name, value, options)
}

function resolvePassword (config: SessionConfig): Promise<SessionPassword> {
  return config.password === undefined
    ? deriveSecret(`nuxt-session:${config.name ?? DEFAULT_NAME}`)
    : Promise.resolve(config.password)
}

function cookieOptions (config: SessionConfig): CookieSerializeOptions {
  return {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    ...(config.maxAge ? { maxAge: config.maxAge } : {}),
    ...config.cookie,
  }
}
