import type { CookieSerializeOptions } from '../app/types/cookie'
import { serialize } from 'cookie-es'
import type { RequestEvent } from 'nuxt/schema'

import { createError } from '../app/error'
import { getCookie } from './index'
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
 * At least 32 bytes (UTF-8 encoded when a string).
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
  /**
   * Lifetime in non-negative whole seconds, counted from the last time the session was written.
   * Applies to both the cookie and the data sealed in it. `0` or omitting it produces a non-expiring session.
   */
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

/** In milliseconds. Longer than any real lifetime, and low enough to add to the current time. */
const MAX_LIFETIME = 2 ** 52

/** Tags a sealed payload as a Nuxt session, so values sealed by other libraries with the same password are rejected. */
const PAYLOAD_VERSION = 1

interface SealedSession<T extends SessionData> extends Session<T> {
  nuxt: typeof PAYLOAD_VERSION
}

/** The state of one session, by cookie name, for one request. */
interface SessionEntry {
  loading: Promise<Session<any>>
  /** Set once loaded. */
  session?: Session<any>
  /** Whether the session was created for the request and no cookie carries it yet. */
  unsaved: boolean
  /** The last write started, which the next one waits for. It never rejects. */
  writing: Promise<void>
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

/**
 * The session for the request, with the operations that write it back.
 *
 * @example
 * ```ts
 * // server/api/visits.ts
 * import { defineHandler, useSession } from 'nuxt/server'
 *
 * export default defineHandler(async (event) => {
 *   const session = await useSession<{ visits?: number }>(event)
 *   await session.update(data => ({ visits: (data.visits ?? 0) + 1 }))
 *   return { visits: session.data.visits }
 * })
 * ```
 *
 * @since 4.6.0
 */
export async function useSession<T extends SessionData = SessionData> (event: SessionEvent, config: SessionConfig = {}): Promise<SessionManager<T>> {
  const initial = await getSession<T>(event, config)
  const sessions = sessionsOf(event)
  // keeps the request, which a cached route replaces on the event while middleware waits for it
  const own = { req: event.req, get res () { return event.res }, [SESSIONS]: sessions }
  // read on each access, as `clearSession` replaces the session
  const current = () => (sessions.entries.get(sessionName(config))?.session ?? initial) as Session<T>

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
 * The session for the request: read from its cookie, or created empty and written to
 * the response when there is no cookie or it is not valid. Read once per request.
 *
 * @since 4.6.0
 */
export async function getSession<T extends SessionData = SessionData> (event: SessionEvent, config: SessionConfig = {}): Promise<Session<T>> {
  const entry = getEntry(event, config)
  await entry.loading
  // an update that has started saves the session too
  await entry.writing
  if (entry.unsaved) {
    await writeSession(event, config, entry)
  }
  return getEntry(event, config).loading as Promise<Session<T>>
}

/**
 * Merge data into the session and write it to the response.
 *
 * @since 4.6.0
 */
export async function updateSession<T extends SessionData = SessionData> (event: SessionEvent, config: SessionConfig = {}, update: SessionUpdate<T> = {}): Promise<Session<T>> {
  const entry = getEntry(event, config)
  await entry.loading
  await writeSession(event, config, entry, update as SessionUpdate)
  return getEntry(event, config).loading as Promise<Session<T>>
}

/** Write the session once the writes before it are done, unless it is cleared by then. Without an `update`, it is only written if it is unsaved. */
async function writeSession (event: SessionEvent, config: SessionConfig, entry: SessionEntry, update?: SessionUpdate): Promise<void> {
  const name = sessionName(config)
  const { entries } = sessionsOf(event)
  const isCurrent = () => entries.get(name) === entry
  const previous = entry.writing
  let done!: () => void
  entry.writing = new Promise((resolve) => { done = resolve })
  try {
    await previous
    if (!isCurrent() || (update === undefined && !entry.unsaved)) {
      return
    }
    const { id, data } = entry.session!
    // updated on a shallow copy, so top-level `data` stays as it was when the write fails
    const before = { ...data }
    const draft = createSession(id, data).data
    const patch: unknown = typeof update === 'function' ? update(draft) : update
    if (Array.isArray(patch) || typeof (patch as { then?: unknown } | undefined)?.then === 'function') {
      throw new TypeError(`Session \`${name}\` update must be a plain object.`)
    }
    // an updater may also have changed `session.data` itself
    applyChanges(before, data, draft)
    Object.assign(draft, typeof patch === 'object' ? patch : undefined)
    const unsealed = { ...data }
    const cookie = await buildSessionCookie(config, name, id, draft)
    if (isCurrent()) {
      // only what the update changed, as `data` can be edited while the cookie is sealed
      applyChanges(unsealed, draft, data)
      entry.unsaved = false
      setSessionCookie(event, name, cookie)
    }
  } finally {
    done()
  }
}

/** Make the top-level changes between `from` and `to` in `target` as well. */
function applyChanges (from: SessionData, to: SessionData, target: SessionData): void {
  for (const key of Object.keys({ ...from, ...to })) {
    if (!Object.hasOwn(to, key)) {
      delete target[key]
    } else if (!Object.hasOwn(from, key) || to[key] !== from[key]) {
      target[key] = to[key]
    }
  }
}

/**
 * Discard the session and expire its cookie. An update still in progress is discarded too.
 *
 * @since 4.6.0
 */
// eslint-disable-next-line require-await
export async function clearSession (event: SessionEvent, config: SessionConfig = {}): Promise<void> {
  const name = sessionName(config)
  const cookie = serialize(name, '', { ...cookieOptions(config), maxAge: 0, expires: undefined })
  const session = createSession()
  const { entries, cleared } = sessionsOf(event)
  cleared.add(name)
  entries.set(name, { loading: Promise.resolve(session), session, unsaved: false, writing: Promise.resolve() })
  varyOnCookie(event)
  setSessionCookie(event, name, cookie)
}

function sessionsOf (event: SessionEvent & { [SESSIONS]?: EventSessions }): EventSessions {
  const request = (event.req as { [SESSIONS]?: object })[SESSIONS] ??= {}
  const sessions = event[SESSIONS]
  // a cached route has a request of its own, so it does not get the sessions of middleware
  return sessions?.request === request ? sessions : event[SESSIONS] = { request, entries: new Map(), replaced: !!sessions, cleared: sessions?.cleared ?? new Set() }
}

/** The entry of the session, which starts to load when it is first asked for. */
function getEntry (event: SessionEvent, config: SessionConfig): SessionEntry {
  const name = sessionName(config)
  const { entries, replaced } = sessionsOf(event)
  const existing = entries.get(name)
  if (existing) {
    return existing
  }
  const entry = { unsaved: false, writing: Promise.resolve() } as SessionEntry
  const load = async () => {
    try {
      const stored = await readSession(event, config)
      // saving an empty session would replace the one of a visitor whose cookie is left out
      entry.unsaved = !stored && !replaced
      return entry.session = stored ?? createSession()
    } catch (error) {
      if (entries.get(name) === entry) {
        entries.delete(name)
      }
      throw error
    }
  }
  entry.loading = load()
  entries.set(name, entry)
  return entry
}

function createSession (id: string = globalThis.crypto.randomUUID(), data?: SessionData): Session {
  // without a prototype, a `__proto__` key merged into the data is a key like any other
  return { id, data: Object.assign(Object.create(null), data) }
}

/** The session the request's cookie carries, if it is valid. */
async function readSession (event: SessionEvent, config: SessionConfig): Promise<Session | undefined> {
  try {
    varyOnCookie(event)
  } catch {
    // the response has already started, which does not stop the session from being read
  }
  const name = sessionName(config)
  const sealed = !sessionsOf(event).cleared.has(name) && getCookie(event, name)
  if (!sealed || sealed.length > MAX_COOKIE_BYTES) {
    return
  }
  const password = await resolvePassword(config, name)
  const payload = await unseal(sealed, password, sealContext(name)) as SealedSession<SessionData> | undefined
  if (payload?.nuxt === PAYLOAD_VERSION && typeof payload.id === 'string' && payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    return createSession(payload.id, payload.data)
  }
}

async function buildSessionCookie (config: SessionConfig, name: string, id: string, data: SessionData): Promise<string> {
  const fail = (message: string, cause?: unknown) => createError({ status: 500, unhandled: true, message, cause })
  const tooLarge = (size: string) => `Session cookie \`${name}\` is ${size}over the ${MAX_COOKIE_BYTES} byte limit browsers accept. Store less in the session, or keep the data server-side and reference it by id.`

  const payload: SealedSession<SessionData> = { nuxt: PAYLOAD_VERSION, id, data }
  const sealed = await seal(payload, await resolvePassword(config, name), sealContext(name), sealLifetime(config)).catch((error) => {
    if (error?.code !== 'ENCODE') {
      throw error
    }
    // without a cause, the data was encoded and is too long
    throw fail(error.cause ? `Session \`${name}\` cannot be stored: ${describeUnserializable(data)}` : tooLarge(''), error)
  })

  const cookie = serialize(name, sealed, cookieOptions(config))
  if (cookie.length > MAX_COOKIE_BYTES) {
    throw fail(tooLarge(`${cookie.length} bytes, `))
  }
  return cookie
}

/** What to say about data that is not JSON, naming the first value at fault when it can be found. */
function describeUnserializable (data: unknown): string {
  const ancestors: unknown[] = []
  const find = (value: unknown, path: string): string | undefined => {
    if (value === null || ['string', 'boolean'].includes(typeof value) || Number.isFinite(value)) {
      return
    }
    const type = Object.prototype.toString.call(value).slice(8, -1)
    if (ancestors.includes(value) || !['Object', 'Array'].includes(type)) {
      return `\`${path}\` is ${ancestors.includes(value) ? 'a circular reference' : `of type \`${type}\``}`
    }
    ancestors.push(value)
    for (const [key, child] of Object.entries(value as object)) {
      const found = child !== undefined && find(child, `${path}.${key}`)
      if (found) { return found }
    }
    ancestors.pop()
  }
  let found: string | undefined
  try {
    found = find(data, 'session')
  } catch {
    // fall back to the generic message if inspecting the data throws
  }
  return found ? `${found} (session data must be JSON-serializable).` : 'its data must be JSON-serializable.'
}

/** Response headers that survive error responses (such as h3 v2's `errHeaders`) alongside `event.res.headers`. */
function responseHeaders (event: SessionEvent): Headers[] {
  const { headers } = event.res
  const errHeaders = (event.res as { errHeaders?: unknown }).errHeaders
  return errHeaders instanceof Headers && errHeaders !== headers ? [headers, errHeaders] : [headers]
}

/** One `Set-Cookie` per session name, however often it is written in a request. */
function setSessionCookie (event: SessionEvent, name: string, cookie: string): void {
  const prefix = `${name}=`
  for (const headers of responseHeaders(event)) {
    const others = headers.getSetCookie().filter(other => !other.startsWith(prefix))
    headers.delete('set-cookie')
    for (const value of [...others, cookie]) {
      headers.append('set-cookie', value)
    }
  }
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
      headers.set('cache-control', /\bno-store\b/i.test(cacheControl || '') ? cacheControl! : 'private')
    }
  }
}

function sessionName (config: SessionConfig): string {
  return config.name || DEFAULT_NAME
}

/** What a sealed session is bound to, so a cookie is not accepted under another session's name. */
function sealContext (name: string): string[] {
  return ['nuxt-session', name]
}

/** How long a sealed session is valid in milliseconds, or `0` for no expiry. A negative `maxAge` expires it at once. */
function sealLifetime ({ maxAge }: SessionConfig): number {
  return maxAge ? Math.min(Math.max(maxAge * 1000, 1), MAX_LIFETIME) : 0
}

function resolvePassword (config: SessionConfig, name: string): Promise<SessionPassword> {
  return config.password === undefined
    ? deriveSecret(`nuxt-session:${name}`)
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
