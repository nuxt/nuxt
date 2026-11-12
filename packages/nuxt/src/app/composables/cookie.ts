import type { Ref, WatchHandle } from 'vue'
import { customRef, getCurrentScope, onScopeDispose, ref, unref, watch } from 'vue'
import { parse, parseSetCookie, serialize } from 'cookie-es'
import type { CookieSerializeOptions } from '../types/cookie'
import type { NuxtRequestEvent } from '@nuxt/schema'
import { isEqual } from 'ohash'
import { klona } from 'klona'
import type { NuxtApp } from '../nuxt'
import { tryUseNuxtApp, useNuxtApp } from '../nuxt'
import { toArray } from '../utils'
import { useRequestEvent } from './ssr'
import { stateDiagnostics } from '../diagnostics/state'

import { cookieStore } from '#build/nuxt.config.mjs'

function parseCookieValue (value: string) {
  if (value === 'undefined') { return undefined }
  try {
    const parsed = JSON.parse(value)
    // avoid coercing number-like strings that lose precision or overflow (e.g. '4e71375682906041' -> Infinity)
    if (typeof parsed === 'number' && String(parsed) !== value) { return value }
    return parsed
  } catch { return value }
}

type _CookieOptions = Omit<CookieSerializeOptions, 'encode'>

export interface CookieOptions<T = any> extends _CookieOptions {
  decode?(value: string | null | undefined): T
  encode?(value: T): string
  default?: () => T | Ref<T>
  watch?: boolean | 'shallow'
  readonly?: boolean
  /** Whether this ref reads the named cookie from the jar. Defaults to an exact name match. */
  filter?(key: string): boolean

  /**
   * Refresh cookie expiration even when the value remains unchanged.
   *
   * By default, a cookie is only rewritten when its value changes.
   * When `refresh` is set to `true`, the cookie will be re-written
   * on every explicit assignment (e.g. `cookie.value = cookie.value`),
   * extending its expiration even if the value is the same.
   *
   * Note: the expiration is not refreshed automatically — you must
   * assign to `cookie.value` to trigger the refresh.
   *
   * Ignored when `readonly` is set.
   *
   * @default false
   */
  refresh?: boolean
}

/** Options accepted by `useCookie`. */
export interface UseCookieOptions<T = any> extends Omit<CookieOptions<T>, 'expires'> {
  /**
   * Expiration date for the cookie, or a getter that returns one.
   *
   * When a function is provided, it is evaluated on every cookie write
   * so the expiration can be refreshed when the value is re-set.
   * The getter should be pure (no side effects).
   */
  expires?: Date | (() => Date | undefined)
}

function resolveExpires (expires?: Date | (() => Date | undefined)): Date | undefined {
  return typeof expires === 'function' ? expires() : expires
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface CookieRef<T> extends Ref<T> {}

const CookieDefaults = {
  path: '/',
  watch: true,
  decode: val => val ? parseCookieValue(decodeURIComponent(val)) : val,
  encode: (val) => {
    // JSON-quote strings that would be coerced on decode (e.g. '42', 'true', 'null', 'undefined')
    if (typeof val !== 'string' || val === 'undefined') {
      return encodeURIComponent(JSON.stringify(val))
    }

    try {
      if (typeof JSON.parse(val) !== 'string') {
        return encodeURIComponent(JSON.stringify(val))
      }
    } catch {
      // ignore - value is not JSON, so encode as-is
    }
    return encodeURIComponent(val)
  },
  refresh: false,
} satisfies UseCookieOptions<any>

// we use globalThis to avoid crashes in web workers
const store = import.meta.client && cookieStore ? globalThis.cookieStore : undefined

/** @since 3.0.0 */
export function useCookie<T = string | null | undefined> (name: string, _opts?: UseCookieOptions<T> & { readonly?: false }): CookieRef<T>
export function useCookie<T = string | null | undefined> (name: string, _opts: UseCookieOptions<T> & { readonly: true }): Readonly<CookieRef<T>>
export function useCookie<T = string | null | undefined> (name: string, _opts?: UseCookieOptions<T>): CookieRef<T> {
  if (import.meta.client) {
    const nuxtApp = tryUseNuxtApp()
    const scope = getCurrentScope()
    if (nuxtApp?._scope.active && (!scope || scope === nuxtApp._scope)) {
      return useAppCookie(nuxtApp, name, _opts)
    }
  }
  return createCookie(name, _opts).cookie
}

/**
 * Cookie refs created outside a component share one ref per cookie for the lifetime of the app, so
 * that calls repeated on every navigation (for example in route middleware) do not add a listener
 * each time.
 */
function useAppCookie<T> (nuxtApp: NuxtApp, name: string, _opts?: UseCookieOptions<T>): CookieRef<T> {
  const refs = nuxtApp._cookieRefs ||= new Map()
  const key = sharedCookieKey(name, resolveCookieOptions(name, _opts))
  const shared = refs.get(key)
  if (shared) {
    shared.sync(_opts)
    return shared.cookie as CookieRef<T>
  }
  const created = nuxtApp._scope.run(() => {
    onScopeDispose(() => refs.delete(key))
    return createCookie(name, _opts)
  })!
  refs.set(key, created)
  return created.cookie
}

/**
 * Calls share a ref when they refer to the same cookie and agree on how the ref itself behaves.
 * Every other option is taken from the most recent call. Expects resolved options, since a default
 * such as `watch` decides which ref is created.
 */
function sharedCookieKey (name: string, opts: UseCookieOptions<any>) {
  return [
    cookieKey(name, opts),
    !!opts.readonly,
    opts.watch,
    !!opts.refresh,
    // an expiring ref runs its own timer and a plain ref does not, and the kind is fixed when the
    // ref is created, so it has to match what `createCookie` picks
    !!opts.expires || (opts.maxAge !== undefined && opts.maxAge > 0),
  ].join(';')
}

interface CreatedCookie<T> {
  cookie: CookieRef<T>
  sync: (opts?: UseCookieOptions<T>) => void
}

function resolveCookieOptions<T> (name: string, _opts?: UseCookieOptions<T>) {
  const opts = { ...CookieDefaults, ..._opts }
  opts.filter ??= key => key === name
  return opts
}

function createCookie<T> (name: string, _opts?: UseCookieOptions<T>): CreatedCookie<T> {
  let opts = resolveCookieOptions(name, _opts)

  const nuxtApp = import.meta.server ? useNuxtApp() : undefined!

  const getDelay = () => {
    if (opts.maxAge !== undefined) { return opts.maxAge * 1000 }
    if (!opts.expires) { return undefined }
    const expires = resolveExpires(opts.expires)
    return expires ? expires.getTime() - Date.now() : undefined
  }

  const readInitialValue = () => {
    const jar = import.meta.client ? readClientCookieJar() : readServerCookieJar(nuxtApp)
    const rawValue = opts.filter!(name) ? jar[name] : undefined
    const decoded = rawValue === undefined ? undefined : opts.decode(rawValue)
    const delay = getDelay()
    const hasExpired = delay !== undefined && delay <= 0
    const value = klona(hasExpired ? undefined : decoded ?? opts.default?.())
    const shouldWrite = import.meta.client && !opts.readonly && (
      rawValue !== undefined
        ? hasExpired || decoded === undefined || decoded === null
        : hasExpired ? opts.default !== undefined : unref(value) !== undefined && unref(value) !== null
    )
    return { rawValue, decoded, delay, hasExpired, value, shouldWrite }
  }

  const { rawValue, decoded, delay, hasExpired, value: cookieValue, shouldWrite: shouldSetInitialClientCookie } = readInitialValue()
  const cookies: Record<string, unknown> = { [name]: decoded }
  let sync: CreatedCookie<T>['sync'] = () => {}

  let assignedSinceWrite = false

  // use a custom ref to expire the cookie on client side otherwise use a plain ref (or cookieServerRef on the server to track writes for the `refresh` option)
  const cookie = import.meta.client && (opts.expires || (delay && !hasExpired))
    ? cookieRef<T | undefined>(cookieValue, delay, getDelay, opts.watch && opts.watch !== 'shallow')
    : import.meta.server
      ? cookieServerRef<T | undefined>(name, cookieValue, opts, nuxtApp, () => { assignedSinceWrite = true })
      : ref<T | undefined>(cookieValue)

  if (import.meta.server && !opts.readonly && rawValue === undefined) {
    const initialValue = cookie.value
    if (initialValue !== undefined && initialValue !== null) {
      updateServerCookieJar(nuxtApp, name, opts.encode(initialValue as T))
    }
  }

  if (import.meta.dev && hasExpired) {
    stateDiagnostics.NUXT_E7005({ name })
  }

  if (import.meta.client) {
    let skipRefresh = false
    let channel: null | BroadcastChannel = null
    try {
      if (!store && typeof BroadcastChannel !== 'undefined') {
        channel = new BroadcastChannel(`nuxt:cookies:${name}`)
      }
    } catch {
      // BroadcastChannel will fail in certain situations when cookies are disabled
      // or running in an iframe: see https://github.com/nuxt/nuxt/issues/26338
    }
    const callback = (force = false) => {
      if (!force) {
        if (opts.readonly || isEqual(cookie.value, cookies[name])) { return }
      }
      const encoded = cookie.value === null || cookie.value === undefined
        ? undefined
        : opts.encode(cookie.value as T)
      writeClientCookie(name, encoded, opts)

      cookies[name] = klona(cookie.value)
      channel?.postMessage({ value: encoded ?? cookie.value })
    }

    let cookieWatcher: WatchHandle | undefined

    const handleChange = (data: { value?: string | null, refresh?: boolean }) => {
      if (data.refresh) { invalidateClientCookieJar() }
      const raw = data.refresh ? (opts.filter!(name) ? readClientCookieJar()[name] : undefined) : data.value
      const value = raw === undefined && data.refresh ? undefined : opts.decode(raw)
      cookie.value = value
      cookies[name] = klona(value)
      skipRefresh = true
    }

    const hasScope = !!getCurrentScope()

    if (hasScope) {
      const app = tryUseNuxtApp()
      const writers = app && (app._cookieWriters ||= new Set())
      const write = () => callback()
      writers?.add(write)
      onScopeDispose(() => {
        writers?.delete(write)
        cookieWatcher?.pause()
        callback()
        channel?.close()
      })
    }

    if (store) {
      /* event is of type CookieChangeEvent */
      const changeHandler = (event: CookieChangeEvent) => {
        const changedCookie = event.changed.find(c => c.name === name)
        const removedCookie = event.deleted.find(c => c.name === name)

        if (changedCookie) {
          handleChange({ value: changedCookie.value })
        }

        if (removedCookie) {
          handleChange({ value: null })
        }
      }
      store.addEventListener('change', changeHandler)
      if (hasScope) {
        onScopeDispose(() => store.removeEventListener('change', changeHandler))
      }
    } else if (channel) {
      channel.onmessage = ({ data }) => handleChange(data)
    }

    if (opts.watch && !opts.readonly) {
      cookieWatcher = watch(cookie, () => {
        const force = opts.refresh && !skipRefresh
        skipRefresh = false
        callback(force)
      }, { deep: opts.watch !== 'shallow' })
    }

    if (shouldSetInitialClientCookie) {
      callback(shouldSetInitialClientCookie)
    } else if (rawValue === undefined) {
      cookies[name] = klona(cookie.value)
    }

    sync = (nextOpts) => {
      const unsaved = !opts.readonly && !isEqual(cookie.value, cookies[name])
      // a nested change that the watcher will not write is kept instead of overwritten
      const keepLocal = unsaved && opts.watch !== true
      if (unsaved && !keepLocal) { callback() }
      opts = resolveCookieOptions(name, nextOpts)
      if (keepLocal || !opts.filter!(name) || !isWriteVisibleToDocument(opts)) { return }
      const next = readInitialValue()
      const nextValue = unref(next.value)
      // the setter is what restarts the expiration timer, so a cookie that has to be written back
      // goes through it even when the value has not changed
      if (!isEqual(cookie.value, nextValue) || next.shouldWrite) {
        cookie.value = nextValue
        skipRefresh = true
      }
      if (next.shouldWrite) {
        callback(true)
      } else {
        cookies[name] = klona(next.rawValue === undefined ? cookie.value : next.decoded)
      }
    }
  } else if (import.meta.server) {
    const writeCookieValue = () => {
      const valueIsSame = isEqual(cookie.value, cookies[name])

      if (
        opts.readonly
        || (valueIsSame && !opts.refresh)
      ) { return }

      nuxtApp._cookiesChanged ||= {}
      if (valueIsSame && opts.refresh && !nuxtApp._cookiesChanged[name]) {
        return
      }

      nuxtApp._cookies ||= {}
      if (name in nuxtApp._cookies) {
        // do not append a second `set-cookie` header
        if (isEqual(cookie.value, nuxtApp._cookies[name])) { return }
        // warn in dev mode
        if (import.meta.dev) {
          stateDiagnostics.NUXT_E7006({ name, previous: opts.encode(nuxtApp._cookies[name] as any), next: opts.encode(cookie.value as any) })
        }
      }
      nuxtApp._cookies[name] = cookie.value
      const encoded = cookie.value === null || cookie.value === undefined
        ? undefined
        : opts.encode(cookie.value as T)
      writeServerCookie(useRequestEvent(nuxtApp)!, name, encoded, opts)
    }

    let valueAtLastWrite = cookies[name]
    const writeFinalCookieValue = () => {
      if (!nuxtApp.ssrContext?.['~headersSent']) {
        writeCookieValue()
      } else if (import.meta.dev && !opts.readonly && (!isEqual(cookie.value ?? null, valueAtLastWrite ?? null) || (opts.refresh && assignedSinceWrite))) {
        stateDiagnostics.NUXT_E7012({ name })
      }
      if (import.meta.dev) {
        valueAtLastWrite = klona(cookie.value)
      }
      assignedSinceWrite = false
    }
    const writers = nuxtApp._cookieWriters ||= new Set()
    writers.add(writeFinalCookieValue)
    const unhook = nuxtApp.hooks.hookOnce('app:rendered', writeFinalCookieValue)
    nuxtApp.hooks.hookOnce('app:error', () => {
      unhook() // don't write cookie subsequently when app:rendered is called
      return writeFinalCookieValue()
    })
  }

  return { cookie: cookie as CookieRef<T>, sync }
}
/** @since 3.10.0 */
export function refreshCookie (name: string): void {
  if (import.meta.server || store || typeof BroadcastChannel === 'undefined') { return }

  try {
    const channel = new BroadcastChannel(`nuxt:cookies:${name}`)
    channel.postMessage({ refresh: true })
    channel.close()
  } catch {
    // BroadcastChannel will fail in certain situations when cookies are disabled
    // or running in an iframe: see https://github.com/nuxt/nuxt/issues/26338
  }
}

/**
 * Cache of the raw (undecoded) cookie jar, populated only on the client.
 *
 * The cache is dropped on the next microtask to keep it accurate.
 */
let clientCookieJar: Record<string, string | undefined> | undefined

function invalidateClientCookieJar () {
  if (import.meta.client) {
    clientCookieJar = undefined
  }
}

function readClientCookieJar () {
  if (import.meta.client && !clientCookieJar) {
    clientCookieJar = parse(document.cookie, { decode: identity })
    queueMicrotask(invalidateClientCookieJar)
  }
  return clientCookieJar || {}
}

/**
 * Cookie attributes that mean the value we just wrote will not necessarily be
 * readable back from `document.cookie` on the current document, either because
 * the browser rejects the write or because it is scoped elsewhere.
 */
function isWriteVisibleToDocument (opts: UseCookieOptions) {
  // a partitioned cookie is readable from the partition that set it, so it is not excluded here
  if (opts.httpOnly) { return false }
  if (opts.domain && !isCurrentDomain(opts.domain)) { return false }
  if (opts.secure && location.protocol !== 'https:') { return false }
  if (opts.sameSite === 'none' && !opts.secure) { return false }
  return opts.path === undefined || isCurrentPath(opts.path)
}

// cookie domain matching, per RFC 6265 section 5.1.3
function isCurrentDomain (domain: string) {
  const cookieDomain = domain.replace(/^\./, '').toLowerCase()
  if (!cookieDomain) { return false }
  const hostname = location.hostname.toLowerCase()
  return hostname === cookieDomain || (!/^\d+(?:\.\d+){3}$/.test(hostname) && hostname.endsWith(`.${cookieDomain}`))
}

// cookie path matching, per RFC 6265 section 5.1.4
function isCurrentPath (path: string) {
  const { pathname } = location
  if (pathname === path) { return true }
  if (!pathname.startsWith(path)) { return false }
  return path.endsWith('/') || pathname[path.length] === '/'
}

/**
 * A write with a non-positive `maxAge` or a past `expires` date deletes the
 * cookie in the browser regardless of the value passed alongside it.
 */
function isExpiredWrite (opts: UseCookieOptions) {
  if (opts.maxAge !== undefined) { return opts.maxAge <= 0 }
  const expires = resolveExpires(opts.expires)
  return expires !== undefined && expires.getTime() <= Date.now()
}

function updateClientCookieJar (name: string, value: string | undefined, opts: UseCookieOptions) {
  if (!clientCookieJar) { return }

  if (opts.domain || !isWriteVisibleToDocument(opts)) {
    return invalidateClientCookieJar()
  }

  if (value === undefined || isExpiredWrite(opts)) {
    delete clientCookieJar[name]
  } else {
    clientCookieJar[name] = value
  }
}

/**
 * Cookie jar for the current request, seeded from the incoming `cookie` header.
 *
 * @see https://github.com/nuxt/nuxt/issues/22631
 */
function readServerCookieJar (nuxtApp: NuxtApp): Record<string, string | undefined> {
  const event = useRequestEvent(nuxtApp)!
  const jar = nuxtApp._cookieJar ??= parse(event.req.headers.get('cookie') || '', { decode: identity })

  // overlay cookies set on the event outside `useCookie`, e.g. with h3's `setCookie` in server middleware
  const setCookies = event.res.headers.getSetCookie()
  for (let i = nuxtApp._appliedSetCookies || 0; i < setCookies.length; i++) {
    const cookie = parseSetCookie(setCookies[i]!, { decode: false })
    if (!cookie) { continue }
    if ((cookie.maxAge !== undefined && cookie.maxAge <= 0) || (cookie.expires && cookie.expires.getTime() <= Date.now())) {
      delete jar[cookie.name]
    } else {
      jar[cookie.name] = cookie.value
    }
  }
  nuxtApp._appliedSetCookies = setCookies.length

  return jar
}

function updateServerCookieJar (nuxtApp: NuxtApp, name: string, value: string | undefined) {
  const jar = readServerCookieJar(nuxtApp)
  if (value === undefined) {
    delete jar[name]
  } else {
    jar[name] = value
  }
}

// value is expected to be already encoded via `opts.encode`; pass through as-is
const identity = (val: string) => val

function toSerializeOptions (opts: UseCookieOptions): CookieSerializeOptions {
  const { encode: _encode, decode: _decode, expires, ...rest } = opts
  return {
    ...rest,
    expires: resolveExpires(expires),
    encode: identity,
  }
}

function serializeOrThrow (name: string, value: string, opts: CookieSerializeOptions) {
  try {
    return serialize(name, value, opts)
  } catch (cause) {
    throw stateDiagnostics.NUXT_E7011({ name, reason: cause instanceof Error ? cause.message : String(cause), cause })
  }
}

function serializeCookie (name: string, value: string | undefined, opts: UseCookieOptions = {}) {
  const serializeOpts = toSerializeOptions(opts)
  if (value === undefined) {
    return serializeOrThrow(name, '', { ...serializeOpts, maxAge: -1 })
  }
  return serializeOrThrow(name, value, serializeOpts)
}

function writeClientCookie (name: string, value: string | undefined, opts: UseCookieOptions = {}) {
  if (import.meta.client) {
    document.cookie = serializeCookie(name, value, opts)
    updateClientCookieJar(name, value, opts)
  }
}

function writeServerCookie (event: NuxtRequestEvent, name: string, value: string | undefined, opts: UseCookieOptions = {}) {
  if (event) {
    const serializeOpts = toSerializeOptions(opts)
    // update if value is set
    if (value !== undefined) {
      return setResponseCookie(event, name, value, serializeOpts)
    }

    // delete if cookie exists in browser, or was set earlier in the response, and value is null/undefined
    if (parse(event.req.headers.get('cookie') || '')[name] !== undefined || responseSetsCookie(event, name)) {
      return setResponseCookie(event, name, '', { ...serializeOpts, maxAge: 0 })
    }

    // else ignore if cookie doesn't exist in browser and value is null/undefined
  }
}

function responseSetsCookie (event: NuxtRequestEvent, name: string) {
  for (const raw of event.res.headers.getSetCookie()) {
    if (parseSetCookie(raw, { decode: false })?.name === name) { return true }
  }
  return false
}

// cookies are distinct per name, domain and path, so only a cookie matching all three is replaced
function cookieKey (name: string, opts: { domain?: string, path?: string }) {
  return [name, (opts.domain || '').replace(/^\./, '').toLowerCase(), opts.path || '/'].join(';')
}

function setResponseCookie (event: NuxtRequestEvent, name: string, value: string, opts: CookieSerializeOptions) {
  const newCookie = serializeOrThrow(name, value, { path: '/', ...opts })
  const currentCookies = event.res.headers.getSetCookie()

  if (currentCookies.length === 0) {
    event.res.headers.set('set-cookie', newCookie)
    return
  }

  const namePrefix = `${name}=`
  if (!currentCookies.some(cookie => cookie.startsWith(namePrefix))) {
    event.res.headers.append('set-cookie', newCookie)
    return
  }

  const newCookieKey = cookieKey(name, opts)
  event.res.headers.delete('set-cookie')
  for (const cookie of currentCookies) {
    const parsed = parseSetCookie(cookie)
    const isReplaced = parsed ? cookieKey(parsed.name, parsed) === newCookieKey : cookie.startsWith(namePrefix)
    if (isReplaced) { continue }
    event.res.headers.append('set-cookie', cookie)
  }
  event.res.headers.append('set-cookie', newCookie)
}

/**
 * The maximum value allowed on a timeout delay.
 *
 * Reference: https://developer.mozilla.org/en-US/docs/Web/API/Window/setTimeout#maximum_delay_value
 */
const MAX_TIMEOUT_DELAY = 2_147_483_647

// custom ref that will update the value to undefined if the cookie expires
function cookieRef<T> (value: T | undefined, initialDelay: number | undefined, getDelay: () => number | undefined, shouldWatch: boolean) {
  let timeout: NodeJS.Timeout
  let unsubscribe: (() => void) | undefined
  let elapsed = 0
  let delay = initialDelay
  const internalRef = shouldWatch ? ref(value) : { value }
  if (getCurrentScope()) {
    onScopeDispose(() => {
      unsubscribe?.()
      clearTimeout(timeout)
    })
  }

  return customRef((track, trigger) => {
    if (shouldWatch) { unsubscribe = watch(internalRef, trigger) }

    function scheduleTimeout () {
      const currentDelay = delay
      if (currentDelay === undefined) { return }
      const timeRemaining = currentDelay - elapsed
      const timeoutLength = timeRemaining < MAX_TIMEOUT_DELAY ? timeRemaining : MAX_TIMEOUT_DELAY
      timeout = setTimeout(() => {
        elapsed += timeoutLength
        if (elapsed < currentDelay) { return scheduleTimeout() }

        internalRef.value = undefined
        trigger()
      }, timeoutLength)
    }

    function createExpirationTimeout () {
      elapsed = 0
      delay = getDelay()
      clearTimeout(timeout)
      scheduleTimeout()
    }

    return {
      get () {
        track()
        return internalRef.value
      },
      set (newValue) {
        createExpirationTimeout()

        internalRef.value = newValue
        trigger()
      },
    }
  })
}

/**
 * Custom ref that tracks explicit cookie writes on the server.
 *
 * This is required for the `refresh` option to ensure the cookie is
 * re-written on SSR even when the value remains unchanged.
 */
function cookieServerRef<T> (name: string, value: T | undefined, opts: UseCookieOptions<any> & { encode: (value: any) => string }, nuxtApp: NuxtApp, onAssign: () => void) {
  const internalRef = ref(value)

  return customRef((track, trigger) => {
    return {
      get () {
        track()
        return internalRef.value
      },
      set (newValue) {
        onAssign()
        nuxtApp._cookiesChanged ||= {}
        nuxtApp._cookiesChanged[name] = true

        if (!opts.readonly) {
          updateServerCookieJar(nuxtApp, name, newValue === null || newValue === undefined ? undefined : opts.encode(newValue))
        }

        internalRef.value = newValue
        trigger()
      },
    }
  })
}

/**
 * Context passed to `onRead` interceptors.
 *
 * `raw` and `value` are linked: setting `raw` (for example to strip a signature) means `value`
 * is decoded from the new `raw`, while setting `value` replaces the decoded result directly.
 */
export interface CookieReadContext<T = any> {
  name: string
  /** Raw, undecoded value read from the cookie jar. */
  raw: string | undefined
  /** Value decoded from `raw`, with `default` applied when it is `null` or `undefined`. */
  value: T | undefined
  options: CookieUtilOptions<T>
}

/**
 * Context passed to `onWrite` interceptors, for both `set` and `remove`.
 *
 * `value` and `raw` are linked: `raw` is `value` encoded with `options.encode` (or `undefined`
 * when `value` is `null` or `undefined`, which removes the cookie), unless `raw` is set
 * explicitly, for example to sign the encoded value. Setting `value` again discards that override.
 */
export interface CookieWriteContext<T = any> {
  name: string
  value: T | null | undefined
  raw: string | undefined
  options: CookieUtilOptions<T>
}

/** Options accepted by `$cookie` methods and `$cookie.create()`. */
export interface CookieUtilOptions<T = any> extends Omit<UseCookieOptions<T>, 'watch' | 'readonly' | 'filter' | 'refresh'> {
  /** Interceptor(s) run when a cookie is read. */
  onRead?: ((ctx: CookieReadContext<T>) => void) | Array<(ctx: CookieReadContext<T>) => void>
  /** Interceptor(s) run before a cookie is written or removed. */
  onWrite?: ((ctx: CookieWriteContext<T>) => void) | Array<(ctx: CookieWriteContext<T>) => void>
}

export interface $Cookie {
  /** Read and decode a cookie. */
  get<T = string | null | undefined> (name: string, opts: CookieUtilOptions<T> & { default: () => T | Ref<T> }): T
  get<T = string | null | undefined> (name: string, opts?: CookieUtilOptions<T>): T | undefined
  /** Read and decode all cookies visible to the current request (server) or document (client). */
  getAll (opts?: CookieUtilOptions): Record<string, unknown>
  /** Whether a cookie with this name exists. */
  has (name: string): boolean
  /** Encode and write a cookie. Setting `null` or `undefined` removes it. */
  set<T = string | null | undefined> (name: string, value: T, opts?: CookieUtilOptions<T>): void
  /** Remove a cookie. Pass the same `path`/`domain` the cookie was set with. */
  remove (name: string, opts?: CookieUtilOptions): void
  /** Create a new `$cookie` instance with merged defaults and interceptors. */
  create (defaults?: CookieUtilOptions): $Cookie
}

function mergeCookieUtilOptions<T> (defaults: CookieUtilOptions<T>, opts: CookieUtilOptions<T> = {}): CookieUtilOptions<T> {
  return {
    ...defaults,
    ...opts,
    onRead: [...toArray(defaults.onRead ?? []), ...toArray(opts.onRead ?? [])],
    onWrite: [...toArray(defaults.onWrite ?? []), ...toArray(opts.onWrite ?? [])],
  }
}

function createReadContext (name: string, initialRaw: string | undefined, options: CookieUtilOptions): CookieReadContext {
  let raw = initialRaw
  let value: unknown
  let hasValue = false
  const ctx: CookieReadContext = {
    name,
    options,
    get raw () { return raw },
    set raw (next) {
      raw = next
      hasValue = false
    },
    get value () {
      if (!hasValue) {
        const { decode = CookieDefaults.decode, default: getDefault } = ctx.options
        const decoded = raw === undefined ? undefined : decode(raw)
        value = decoded ?? (getDefault ? unref(getDefault()) : decoded)
        hasValue = true
      }
      return value
    },
    set value (next) {
      value = next
      hasValue = true
    },
  }
  return ctx
}

function createWriteContext (name: string, initialValue: unknown, options: CookieUtilOptions): CookieWriteContext {
  let value = initialValue
  let raw: string | undefined
  let hasRaw = false
  const ctx: CookieWriteContext = {
    name,
    options,
    get value () { return value },
    set value (next) {
      value = next
      hasRaw = false
    },
    get raw () {
      if (hasRaw) { return raw }
      return value === null || value === undefined ? undefined : (ctx.options.encode ?? CookieDefaults.encode)(value)
    },
    set raw (next) {
      raw = next
      hasRaw = true
    },
  }
  return ctx
}

function readCookieJar (): Record<string, string | undefined> {
  return import.meta.client ? readClientCookieJar() : readServerCookieJar(useNuxtApp())
}

function createCookieUtil (defaults: CookieUtilOptions): $Cookie {
  const read = (name: string, raw: string | undefined, opts?: CookieUtilOptions) => {
    const ctx = createReadContext(name, raw, mergeCookieUtilOptions(defaults, opts))
    for (const hook of toArray(ctx.options.onRead ?? [])) { hook(ctx) }
    return ctx.value
  }

  const write = (name: string, value: unknown, opts?: CookieUtilOptions) => {
    const ctx = createWriteContext(name, value, mergeCookieUtilOptions(defaults, opts))
    for (const hook of toArray(ctx.options.onWrite ?? [])) { hook(ctx) }

    const encoded = ctx.raw
    const { onRead: _onRead, onWrite: _onWrite, default: _default, ...options } = ctx.options
    const writeOpts = { path: CookieDefaults.path, ...options }

    if (import.meta.client) {
      writeClientCookie(ctx.name, encoded, writeOpts)
      // no-op with `cookieStore`, which dispatches a change event itself
      refreshCookie(ctx.name)
    } else {
      const nuxtApp = useNuxtApp()
      writeServerCookie(useRequestEvent(nuxtApp)!, ctx.name, encoded, writeOpts)
      updateServerCookieJar(nuxtApp, ctx.name, encoded)
    }
  }

  return {
    get: ((name: string, opts?: CookieUtilOptions) => read(name, readCookieJar()[name], opts)) as $Cookie['get'],
    getAll (opts) {
      const jar = readCookieJar()
      const result: Record<string, unknown> = {}
      for (const name in jar) {
        result[name] = read(name, jar[name], opts)
      }
      return result
    },
    has: name => readCookieJar()[name] !== undefined,
    set: (name, value, opts) => write(name, value, opts),
    remove: (name, opts) => write(name, undefined, opts),
    create: opts => createCookieUtil(mergeCookieUtilOptions(defaults, opts)),
  }
}

/**
 * Read and write cookies imperatively, on both server and client.
 *
 * @since 4.8.0
 */
export const $cookie: $Cookie = /* @__PURE__ */ createCookieUtil({})
