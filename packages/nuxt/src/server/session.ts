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
   * Lifetime in whole seconds, counted from the last time the session was written. Applies to
   * both the cookie and the data sealed in it. `0` or omitting it produces a non-expiring session.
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
  /** The initial write of an empty session started by `getSession`. */
  initialSave?: Promise<void>
  /** The number of explicit `updateSession` writes started. */
  writes: number
  /** The write the response cookie comes from. */
  written: number
}

const requestSessions = new WeakMap<object, Map<string, SessionEntry>>()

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
  await getSession<T>(event, config)
  // read on each access, as `clearSession` replaces the session
  const current = () => getEntry(event, config).session as Session<T>

  const manager: SessionManager<T> = {
    get id () {
      return current().id
    },
    get data () {
      return current().data
    },
    async update (update) {
      await updateSession<T>(event, config, update)
      return manager
    },
    async clear () {
      await clearSession(event, config)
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
  const name = sessionName(config)
  const entry = getEntry(event, config)
  const session = await entry.loading
  if (sessionsOf(event).get(name) !== entry) {
    return (sessionsOf(event).get(name)?.session ?? session) as Session<T>
  }
  if (entry.unsaved) {
    entry.initialSave ??= saveInitialSession(event, config, entry, session).finally(() => {
      entry.initialSave = undefined
    })
    await entry.initialSave
  }
  return session
}

/**
 * Merge data into the session and write it to the response.
 *
 * @since 4.6.0
 */
export async function updateSession<T extends SessionData = SessionData> (event: SessionEvent, config: SessionConfig = {}, update?: SessionUpdate<T>): Promise<Session<T>> {
  const name = sessionName(config)
  const entry = getEntry(event, config)
  const session: Session<T> = await entry.loading
  if (sessionsOf(event).get(name) !== entry) {
    return session
  }
  const patch = typeof update === 'function' ? update(session.data) : update
  const applied: Array<[PropertyKey, boolean, unknown, unknown]> = []
  if (patch) {
    const data = session.data as Record<PropertyKey, unknown>
    for (const key of Reflect.ownKeys(patch)) {
      if (!Object.prototype.propertyIsEnumerable.call(patch, key)) {
        continue
      }
      const value = (patch as Record<PropertyKey, unknown>)[key]
      applied.push([key, Object.hasOwn(data, key), data[key], value])
      data[key] = value
    }
  }
  try {
    await saveSession(event, config, entry, session)
  } catch (error) {
    if (applied.length > 0) {
      const data = session.data as Record<PropertyKey, unknown>
      for (const [key, had, previous, value] of applied) {
        if (Object.is(data[key], value)) {
          if (had) {
            data[key] = previous
          } else {
            delete data[key]
          }
        }
      }
    }
    throw error
  }
  return session
}

/**
 * Discard the session and expire its cookie. An update still in progress is discarded too.
 *
 * @since 4.6.0
 */
export function clearSession (event: SessionEvent, config: SessionConfig = {}): Promise<void> {
  const name = sessionName(config)
  const session = createSession()
  sessionsOf(event).set(name, { loading: Promise.resolve(session), session, unsaved: false, writes: 0, written: 0 })
  varyOnCookie(event)
  setSessionCookie(event, name, serialize(name, '', { ...cookieOptions(config), maxAge: 0, expires: undefined }))
  return Promise.resolve()
}

function sessionsOf (event: SessionEvent): Map<string, SessionEntry> {
  let sessions = requestSessions.get(event)
  if (!sessions) {
    sessions = new Map()
    requestSessions.set(event, sessions)
  }
  return sessions
}

/** The entry of the session, which starts to load when it is first asked for. */
function getEntry (event: SessionEvent, config: SessionConfig): SessionEntry {
  const name = sessionName(config)
  const sessions = sessionsOf(event)
  const existing = sessions.get(name)
  if (existing) {
    return existing
  }
  const entry = { unsaved: false, writes: 0, written: 0 } as SessionEntry
  entry.loading = readSession(event, config).then((stored) => {
    entry.unsaved = !stored
    return entry.session = stored ?? createSession()
  })
  entry.loading.catch(() => {
    if (sessions.get(name) === entry) {
      sessions.delete(name)
    }
  })
  sessions.set(name, entry)
  return entry
}

function createSession (id: string = globalThis.crypto.randomUUID(), data?: SessionData): Session {
  // without a prototype, a `__proto__` key merged into the data is a key like any other
  return { id, data: Object.assign(Object.create(null), data) }
}

/** The session the request's cookie carries, if it is valid. */
async function readSession (event: SessionEvent, config: SessionConfig): Promise<Session | undefined> {
  varyOnCookie(event)
  const sealed = getCookie(event, sessionName(config))
  if (!sealed || sealed.length > MAX_COOKIE_BYTES) {
    return
  }
  const password = await resolvePassword(config)
  const payload = await unseal(sealed, password, sealContext(config)) as SealedSession<SessionData> | undefined
  if (payload?.nuxt === PAYLOAD_VERSION && typeof payload.id === 'string' && payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data)) {
    return createSession(payload.id, payload.data)
  }
}

/** Seal a newly created empty session unless an explicit `updateSession` or `clearSession` superseded it. */
async function saveInitialSession (event: SessionEvent, config: SessionConfig, entry: SessionEntry, session: Session<any>): Promise<void> {
  const name = sessionName(config)
  const cookie = await buildSessionCookie(config, name, session.id, Object.create(null))
  if (entry.written === 0 && sessionsOf(event).get(name) === entry) {
    entry.unsaved = false
    setSessionCookie(event, name, cookie)
  }
}

/** Seal the session into the response cookie, unless a newer write or `clearSession` got there first. */
async function saveSession (event: SessionEvent, config: SessionConfig, entry: SessionEntry, session: Session<any>): Promise<void> {
  const name = sessionName(config)
  const write = ++entry.writes
  // snapshot before awaiting so concurrent updates cannot mutate this write's payload
  const snapshot: SessionData = Object.assign(Object.create(null), session.data)
  const cookie = await buildSessionCookie(config, name, session.id, snapshot)

  if (write > entry.written && sessionsOf(event).get(name) === entry) {
    entry.written = write
    entry.unsaved = false
    setSessionCookie(event, name, cookie)
  }
}

async function buildSessionCookie (config: SessionConfig, name: string, id: string, data: SessionData): Promise<string> {
  const ttl = validateWriteConfig(config, name)
  const payload: SealedSession<SessionData> = { nuxt: PAYLOAD_VERSION, id, data }
  const sealed = await seal(payload, await resolvePassword(config), sealContext(config), ttl).catch((cause) => {
    if (cause?.code === 'ENCODE') {
      if (Object.hasOwn(cause, 'cause')) {
        let detail: string | undefined
        try {
          detail = describeUnserializable(data)
        } catch {
          // fall back to the generic message if inspecting the data itself throws
        }
        throw createError({
          status: 500,
          message: detail
            ? `Session \`${name}\` cannot be stored: ${detail} (session data must be JSON-serializable).`
            : `Session \`${name}\` cannot be stored: its data must be JSON-serializable, without values such as a \`Date\` or a class instance.`,
          cause,
        })
      }
      throw createError({
        status: 500,
        message: `Session cookie \`${name}\` is over the ${MAX_COOKIE_BYTES} byte limit browsers accept. Store less in the session, or keep the data server-side and reference it by id.`,
        cause,
      })
    }
    throw cause
  })

  const cookie = serialize(name, sealed, cookieOptions(config))
  if (cookie.length > MAX_COOKIE_BYTES) {
    throw createError({
      status: 500,
      message: `Session cookie \`${name}\` is ${cookie.length} bytes, over the ${MAX_COOKIE_BYTES} byte limit browsers accept. Store less in the session, or keep the data server-side and reference it by id.`,
    })
  }
  return cookie
}

function validateWriteConfig (config: SessionConfig, name: string): number {
  let ttl = 0
  if (config.maxAge !== undefined) {
    if (typeof config.maxAge !== 'number' || !Number.isInteger(config.maxAge) || config.maxAge < 0) {
      throw new RangeError(`Session \`${name}\` \`maxAge\` must be a non-negative integer number of seconds.`)
    }
    ttl = config.maxAge * 1000
  }
  const expires = config.cookie?.expires
  if (expires instanceof Date && (Number.isNaN(expires.getTime()) || expires.getTime() <= Date.now())) {
    throw createError({
      status: 500,
      message: `Session \`${name}\` has a \`cookie.expires\` date in the past. Use \`maxAge\` instead of a fixed \`expires\` date.`,
    })
  }
  return ttl
}

const MAX_DIAGNOSTIC_DEPTH = 16

/** Point at the first value `iron-webcrypto`'s strict JSON codec refuses, for actionable error messages. */
function describeUnserializable (value: unknown, path = 'session', seen = new Set<object>(), depth = 0): string | undefined {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? undefined : `\`${path}\` is \`${value}\``
  }
  if (typeof value !== 'object') {
    return value === undefined ? `\`${path}\` is \`undefined\`` : `\`${path}\` is a \`${typeof value}\``
  }
  if (seen.has(value)) {
    return `\`${path}\` is a circular reference`
  }
  if (depth >= MAX_DIAGNOSTIC_DEPTH) {
    return
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) {
      return `\`${path}\` is an \`${value.constructor?.name || 'Array'}\` subclass`
    }
    if ('toJSON' in value) {
      return `\`${path}\` has a \`toJSON\` property`
    }
    if (Object.getOwnPropertySymbols(value).length > 0) {
      return `\`${path}\` has a symbol key`
    }
    seen.add(value)
    try {
      for (let i = 0; i < value.length; i++) {
        if (!Object.hasOwn(value, i)) {
          return `\`${path}\` is a sparse array`
        }
        const issue = describeUnserializable(value[i], `${path}[${i}]`, seen, depth + 1)
        if (issue) {
          return issue
        }
      }
      if (Object.getOwnPropertyNames(value).length !== value.length + 1) {
        return `\`${path}\` has extra properties`
      }
    } finally {
      seen.delete(value)
    }
    return
  }
  const proto = Object.getPrototypeOf(value)
  if (proto !== null && proto !== Object.prototype && Object.getPrototypeOf(proto) !== null) {
    return `\`${path}\` is a \`${(value as { constructor?: { name?: string } }).constructor?.name || 'class'}\` instance`
  }
  if ('toJSON' in value && typeof (value as { toJSON?: unknown }).toJSON === 'function') {
    return `\`${path}\` has a \`toJSON\` method`
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    return `\`${path}\` has a symbol key`
  }
  seen.add(value)
  try {
    for (const key of Object.getOwnPropertyNames(value)) {
      if (!Object.prototype.propertyIsEnumerable.call(value, key)) {
        return `\`${path}.${key}\` is not enumerable`
      }
      const entry = (value as Record<string, unknown>)[key]
      if (entry === undefined) {
        continue
      }
      const issue = describeUnserializable(entry, `${path}.${key}`, seen, depth + 1)
      if (issue) {
        return issue
      }
    }
  } finally {
    seen.delete(value)
  }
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
  for (const headers of responseHeaders(event)) {
    if (!/(?:^|[,\s])(?:\*|cookie)(?:[,\s]|$)/i.test(headers.get('vary') || '')) {
      headers.append('vary', 'cookie')
    }
  }
}

function sessionName (config: SessionConfig): string {
  return config.name || DEFAULT_NAME
}

/** What a sealed session is bound to, so a cookie is not accepted under another session's name. */
function sealContext (config: SessionConfig): string[] {
  return ['nuxt-session', sessionName(config)]
}

function resolvePassword (config: SessionConfig): Promise<SessionPassword> {
  return config.password === undefined
    ? deriveSecret(`nuxt-session:${sessionName(config)}`)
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
