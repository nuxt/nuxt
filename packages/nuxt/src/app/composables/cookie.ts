import type { Ref, WatchHandle } from 'vue'
import { customRef, getCurrentScope, onScopeDispose, ref, toRaw, unref, watch } from 'vue'
import { parse, parseSetCookie, serialize } from 'cookie-es'
import type { CookieSerializeOptions } from '../types/cookie'
import type { NuxtRequestEvent } from '@nuxt/schema'
import type { NuxtApp } from '../nuxt'
import { tryUseNuxtApp, useNuxtApp } from '../nuxt'
import { useRequestEvent } from './ssr'
import { stateDiagnostics } from '../diagnostics/state'

import { cookieStore } from '#build/nuxt.config.mjs'

type _CookieOptions = Omit<CookieSerializeOptions, 'encode'>

export interface CookieOptions<T = any> extends _CookieOptions {
  /** Store the value as JSON instead of as a string. */
  serializer?: 'json'
  decode?: (value: string | null | undefined) => T
  /** Encode a cookie value to a string. With `useCookie`, it must return the same output for the same value. */
  encode?: (value: T) => string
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
  /** Return the value to use when the cookie is not set. It is not cloned, so return a new object on each call. */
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
   * Note: the expiration is not refreshed automatically: you must
   * assign to `cookie.value` to trigger the refresh.
   *
   * Ignored when `readonly` is set.
   *
   * @default false
   */
  refresh?: boolean
}

function resolveExpires (expires?: Date | (() => Date | undefined)): Date | undefined {
  return typeof expires === 'function' ? expires() : expires
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface CookieRef<T> extends Ref<T> {}

function decodeURIComponentSafe (value: string) {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

interface CookieSerializer {
  decode: CookieDecoder<any>
  encode: CookieEncoder<any>
}

const stringCookieSerializer: CookieSerializer = {
  decode: val => val ? decodeURIComponentSafe(val) : val,
  encode: val => encodeURIComponent(val),
}

const jsonCookieSerializer: CookieSerializer = {
  decode: (val) => {
    if (!val) { return undefined }
    try {
      return JSON.parse(decodeURIComponentSafe(val))
    } catch {
      return undefined
    }
  },
  encode: val => encodeURIComponent(JSON.stringify(val)),
}

function resolveCodec (defaults: CookieMethodOptions, opts?: CookieMethodOptions): CookieSerializer {
  const base = (opts?.serializer ?? defaults.serializer) === 'json' ? jsonCookieSerializer : stringCookieSerializer
  const inherited = opts?.serializer ? undefined : defaults
  return {
    decode: opts?.decode ?? inherited?.decode ?? base.decode,
    encode: opts?.encode ?? inherited?.encode ?? base.encode,
  }
}

function mergeCookieOptions<T extends CookieMethodOptions> (defaults: T, opts?: T): T {
  if (opts?.serializer !== undefined) {
    const { decode: _decode, encode: _encode, ...restDefaults } = defaults
    return { ...restDefaults, ...opts } as T
  }
  return { ...defaults, ...opts }
}

const baseCookieOptions = {
  path: '/',
  ...stringCookieSerializer,
} satisfies CookieOptions<any>

// we use globalThis to avoid crashes in web workers
const store = import.meta.client && cookieStore ? globalThis.cookieStore : undefined

type CookieString = string | null | undefined
type CookieDecoder<T> = (value: string | null | undefined) => T
type CookieEncoder<T> = (value: T) => string

/**
 * Restricts a cookie value type `T` to `D`, the type the decoder in use returns, so that a
 * value cannot be typed as something it will not be read back as. Not restricted when `D` is `any` or `unknown`.
 */
type DecodedAs<T, D> = unknown extends D ? unknown : [string] extends [D] ? ([T] extends [D] ? unknown : D) : D
type EncodedAs<T, D> = unknown extends D ? unknown : [string] extends [D] ? ([T] extends [D] ? unknown : D) : D

type CookieReadValue<T, HasDefault extends boolean> = HasDefault extends true ? T : T | undefined
type CookieRefResult<T, IsReadonly extends boolean> = IsReadonly extends true ? Readonly<CookieRef<T>> : CookieRef<T>

type CookieMethodOptions<T = any> = Omit<CookieOptions<T>, 'expires'> & {
  expires?: Date | (() => Date | undefined)
}

type UseCookieOptionsWithDefault<T> = Omit<UseCookieOptions<any>, 'serializer' | 'decode' | 'encode' | 'default'> & {
  /** Encode a cookie value to a string. With `useCookie`, it must return the same output for the same value. */
  encode?: CookieEncoder<NoInfer<T>>
  /** Return the value to use when the cookie is not set. It is not cloned, so return a new object on each call. */
  default: () => T | Ref<T>
}

type CookieOptionsWithoutCustomDecode<T, D> = Omit<CookieMethodOptions<T>, 'decode'> & {
  decode?: CookieDecoder<NoInfer<D>>
}

type UseCookieOptionsWithoutCustomDecode<T, D> = Omit<UseCookieOptions<T>, 'decode'> & {
  decode?: CookieDecoder<NoInfer<D>>
}

type WithDecodeOrJSON<T> =
  | { decode: CookieDecoder<NoInfer<T>>, serializer?: 'json' }
  | { serializer: 'json' }

/** A `useCookie` composable whose value type defaults to `D`, as returned by `createUseCookie`. */
export interface UseCookie<D = CookieString, DefaultReadonly extends boolean = false, HasDefault extends boolean = false> {
  <T> (name: string, opts: UseCookieOptionsWithDefault<T> & WithDecodeOrJSON<T> & { readonly: true }): Readonly<CookieRef<T>>
  <T> (name: string, opts: UseCookieOptionsWithDefault<T> & WithDecodeOrJSON<T> & { readonly: false }): CookieRef<T>
  <T> (name: string, opts: UseCookieOptionsWithDefault<T> & WithDecodeOrJSON<T>): CookieRefResult<T, DefaultReadonly>
  <T> (name: string, opts: UseCookieOptions<T> & { decode: CookieDecoder<T>, default?: never, readonly: true }): Readonly<CookieRef<CookieReadValue<T, HasDefault>>>
  <T> (name: string, opts: UseCookieOptions<T> & { decode: CookieDecoder<T>, default?: never, readonly: false }): CookieRef<CookieReadValue<T, HasDefault>>
  <T> (name: string, opts: UseCookieOptions<T> & { decode: CookieDecoder<T>, default?: never }): CookieRefResult<CookieReadValue<T, HasDefault>, DefaultReadonly>
  <T = any> (name: string, opts: UseCookieOptions<T> & { serializer: 'json', default?: never, readonly: true }): Readonly<CookieRef<CookieReadValue<T, HasDefault>>>
  <T = any> (name: string, opts: UseCookieOptions<T> & { serializer: 'json', default?: never, readonly: false }): CookieRef<CookieReadValue<T, HasDefault>>
  <T = any> (name: string, opts: UseCookieOptions<T> & { serializer: 'json', default?: never }): CookieRefResult<CookieReadValue<T, HasDefault>, DefaultReadonly>

  <T extends DecodedAs<T, D> = D> (name: string, opts: UseCookieOptionsWithDefault<T> & { serializer?: never, readonly: true }): Readonly<CookieRef<T>>
  <T extends DecodedAs<T, D> = D> (name: string, opts: UseCookieOptionsWithDefault<T> & { serializer?: never, readonly: false }): CookieRef<T>
  <T extends DecodedAs<T, D> = D> (name: string, opts: UseCookieOptionsWithDefault<T> & { serializer?: never }): CookieRefResult<T, DefaultReadonly>
  <T extends DecodedAs<T, D> = D> (name: string, opts: UseCookieOptionsWithoutCustomDecode<T, D> & { serializer?: never, readonly: true }): Readonly<CookieRef<CookieReadValue<T, HasDefault>>>
  <T extends DecodedAs<T, D> = D> (name: string, opts: UseCookieOptionsWithoutCustomDecode<T, D> & { serializer?: never, readonly: false }): CookieRef<CookieReadValue<T, HasDefault>>
  <T extends DecodedAs<T, D> = D> (name: string, opts?: UseCookieOptionsWithoutCustomDecode<T, D>): CookieRefResult<CookieReadValue<T, HasDefault>, DefaultReadonly>
}

/** @since 3.0.0 */
export const useCookie: UseCookie = function useCookie (name: string, _opts?: UseCookieOptions): CookieRef<any> {
  if (import.meta.client) {
    const nuxtApp = tryUseNuxtApp()
    const scope = getCurrentScope()
    if (nuxtApp?._scope.active && (!scope || scope === nuxtApp._scope)) {
      return useAppCookie(nuxtApp, name, _opts)
    }
  }
  return createCookie(name, _opts).cookie
} as UseCookie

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

const serverImperativeWrites = /* @__PURE__ */ new WeakMap<NuxtApp, Record<string, number>>()
const broadcastTabId = import.meta.client ? /* @__PURE__ */ Math.random().toString(36).slice(2) : ''
let nextBroadcastSourceId = 0

function recordImperativeServerWrite (nuxtApp: NuxtApp, key: string) {
  let seqs = serverImperativeWrites.get(nuxtApp)
  if (!seqs) {
    seqs = {}
    serverImperativeWrites.set(nuxtApp, seqs)
  }
  seqs[key] = (seqs[key] ?? 0) + 1
}

function getImperativeServerWriteSeq (nuxtApp: NuxtApp, key: string) {
  return serverImperativeWrites.get(nuxtApp)?.[key] ?? 0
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
  const codec = resolveCodec(baseCookieOptions, _opts)
  const opts = { watch: true, refresh: false, ...baseCookieOptions, ..._opts, ...codec }
  opts.filter ??= key => key === name
  return opts
}

const UNENCODED = /* @__PURE__ */ Symbol('unencoded')
const ENCODE_ERROR = /* @__PURE__ */ Symbol('encode-error')
const RAW_VALUE = /* @__PURE__ */ Symbol('raw-value')

type EncodedValue = string | undefined | typeof ENCODE_ERROR

interface EncodedSnapshot {
  value: unknown
  encoded: EncodedValue | typeof UNENCODED
}

function encodeValue (encode: CookieEncoder<any>, value: unknown): string | undefined {
  return value === null || value === undefined ? undefined : encode(value)
}

function tryEncodeValue (encode: CookieEncoder<any>, value: unknown): EncodedValue {
  try {
    return encodeValue(encode, value)
  } catch {
    return ENCODE_ERROR
  }
}

function isPrimitive (value: unknown): boolean {
  return (typeof value !== 'object' && typeof value !== 'function') || value === null
}

function createSnapshot (value: unknown, encode: CookieEncoder<any>, encoded?: EncodedValue): EncodedSnapshot {
  if (encoded !== undefined) {
    return { value, encoded }
  }
  if (value === null || value === undefined) {
    return { value, encoded: undefined }
  }
  return {
    value,
    encoded: isPrimitive(value) ? UNENCODED : tryEncodeValue(encode, value),
  }
}

function resolveSnapshotEncoded (snapshot: EncodedSnapshot, encode: CookieEncoder<any>): EncodedValue {
  if (snapshot.encoded === UNENCODED) {
    snapshot.encoded = tryEncodeValue(encode, snapshot.value)
  }
  return snapshot.encoded
}

function isSnapshotEqual (snapshot: EncodedSnapshot, current: unknown, encode: CookieEncoder<any>): boolean {
  if (isPrimitive(current) && (
    Object.is(current, snapshot.value)
    || ((current === null || current === undefined) && (snapshot.value === null || snapshot.value === undefined))
  )) {
    return true
  }
  const previousEncoded = resolveSnapshotEncoded(snapshot, encode)
  const currentEncoded = tryEncodeValue(encode, current)
  if (previousEncoded === ENCODE_ERROR && currentEncoded === ENCODE_ERROR) {
    return Object.is(toRaw(current), toRaw(snapshot.value))
  }
  return previousEncoded !== ENCODE_ERROR && currentEncoded !== ENCODE_ERROR && previousEncoded === currentEncoded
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
    const raw = opts.filter!(name) ? readCookieJar()[name] : undefined
    const hasCookie = raw !== undefined
    const decoded = hasCookie ? opts.decode(raw) : undefined
    const delay = getDelay()
    const hasExpired = delay !== undefined && delay <= 0
    const value = hasExpired ? undefined : decoded ?? unref(opts.default?.())
    const shouldWrite = import.meta.client && !opts.readonly && (
      hasCookie
        ? hasExpired || decoded === undefined || decoded === null
        : hasExpired ? opts.default !== undefined : value !== undefined && value !== null
    )
    return { hasCookie, raw, decoded, delay, hasExpired, value, shouldWrite }
  }

  const { hasCookie, raw, decoded, delay, hasExpired, value: cookieValue, shouldWrite: shouldSetInitialClientCookie } = readInitialValue()
  const initialSnapshot = opts.readonly
    ? undefined
    : hasCookie && decoded === null
      ? { value: RAW_VALUE, encoded: raw }
      : createSnapshot(decoded, opts.encode)
  let sync: CreatedCookie<T>['sync'] = () => {}

  let assignedSinceWrite = false
  let assignedAfterImperative = false
  const serverKey = import.meta.server ? cookieKey(name, opts) : ''
  const initialImperativeSeq = import.meta.server ? getImperativeServerWriteSeq(nuxtApp, serverKey) : 0
  let lastImperativeSeq = initialImperativeSeq
  let serverTouchSnapshot: EncodedSnapshot | undefined

  const isExpiring = import.meta.client && !!(opts.expires || (delay && !hasExpired))

  // use a custom ref to expire the cookie on client side otherwise use a plain ref (or cookieServerRef on the server to track writes for the `refresh` option)
  const cookie = isExpiring
    ? cookieRef<T | undefined>(cookieValue, delay, getDelay, opts.watch && opts.watch !== 'shallow')
    : import.meta.server
      ? cookieServerRef<T | undefined>(name, cookieValue, opts, nuxtApp, (newValue, encoded) => {
          assignedSinceWrite = true
          const seq = getImperativeServerWriteSeq(nuxtApp, serverKey)
          if (seq > initialImperativeSeq) {
            assignedAfterImperative = true
          }
          lastImperativeSeq = seq
          if (!opts.readonly) {
            serverTouchSnapshot = createSnapshot(newValue, opts.encode, encoded)
          }
        })
      : ref<T | undefined>(cookieValue)

  if (import.meta.server && !opts.readonly) {
    if (!hasCookie && cookieValue !== undefined && cookieValue !== null) {
      const encoded = encodeValue(opts.encode, cookieValue)
      updateServerCookieJar(nuxtApp, name, encoded)
      serverTouchSnapshot = createSnapshot(cookieValue, opts.encode, encoded)
    } else if (hasCookie && !hasExpired && decoded !== undefined && decoded !== null) {
      serverTouchSnapshot = initialSnapshot
    } else {
      serverTouchSnapshot = createSnapshot(cookieValue, opts.encode)
    }
  }

  if (import.meta.dev && hasExpired) {
    reportExpiredCookie(name)
  }

  if (import.meta.client) {
    let skipRefresh = false
    let lastSnapshot = initialSnapshot
    let lastRaw = raw
    let lastRawValue: unknown = cookie.value
    const broadcastSource = `${broadcastTabId}:${++nextBroadcastSourceId}`
    const isDecodeOnly = () => opts.readonly || (opts.encode === stringCookieSerializer.encode && opts.decode !== stringCookieSerializer.decode)

    const isValueUnchanged = (nextValue: unknown, nextRaw: string | undefined, sameDecode = true) => {
      if (Object.is(nextValue, cookie.value)) { return true }
      if (!sameDecode) { return false }
      if (isDecodeOnly()) {
        return nextRaw !== undefined && nextRaw === lastRaw && Object.is(cookie.value, lastRawValue)
      }
      const nextEncoded = tryEncodeValue(opts.encode, nextValue)
      const currentEncoded = tryEncodeValue(opts.encode, cookie.value)
      return nextEncoded !== ENCODE_ERROR && nextEncoded === currentEncoded
    }

    const callback = (force = false) => {
      if (!force) {
        if (opts.readonly || isSnapshotEqual(lastSnapshot!, cookie.value, opts.encode)) { return }
      }
      writeCookie(name, cookie.value, opts, { source: broadcastSource })
      lastSnapshot = createSnapshot(cookie.value, opts.encode)
      if (isDecodeOnly()) {
        lastRaw = isExpiredWrite(opts) ? undefined : encodeValue(opts.encode, cookie.value)
        lastRawValue = cookie.value
      }
    }

    let cookieWatcher: WatchHandle | undefined
    let incomingRaw: string | undefined

    const handleChange = (value: T | undefined) => {
      const matchesFilter = opts.filter!(name)
      const nextRaw = matchesFilter ? incomingRaw : undefined
      incomingRaw = undefined
      if (!matchesFilter) { value = undefined }
      if (!isExpiring && isValueUnchanged(value, nextRaw)) { return }
      if (cookieWatcher && (isExpiring || !Object.is(value, cookie.value))) {
        skipRefresh = true
      }
      cookie.value = value
      lastRaw = nextRaw
      lastRawValue = cookie.value
      if (!opts.readonly) {
        lastSnapshot = createSnapshot(value, opts.encode)
      }
    }

    const unlisten = listen(name, handleChange, (raw) => {
      const decoded = opts.decode(raw)
      incomingRaw = raw ?? undefined
      return decoded
    }, broadcastSource)
    const hasScope = !!getCurrentScope()

    if (hasScope) {
      const app = tryUseNuxtApp()
      const writers = app && (app._cookieWriters ||= new Set())
      const write = () => callback()
      writers?.add(write)
      onScopeDispose(() => {
        unlisten()
        writers?.delete(write)
        cookieWatcher?.pause()
        callback()
      })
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
    } else if (!hasCookie && !opts.readonly) {
      lastSnapshot = createSnapshot(cookie.value, opts.encode)
    }

    sync = (nextOpts) => {
      const unsaved = !opts.readonly && !isSnapshotEqual(lastSnapshot!, cookie.value, opts.encode)
      // a nested change that the watcher will not write is kept instead of overwritten
      const keepLocal = unsaved && opts.watch !== true
      if (unsaved && !keepLocal) { callback() }
      const prevDecode = opts.decode
      const prevEncode = opts.encode
      opts = resolveCookieOptions(name, nextOpts)
      if (lastSnapshot && opts.encode !== prevEncode) {
        resolveSnapshotEncoded(lastSnapshot, prevEncode)
      }
      if (keepLocal || !opts.filter!(name) || !isWriteVisibleToDocument(opts)) { return }
      const next = readInitialValue()
      const nextValue = next.value
      // the setter is what restarts the expiration timer, so a cookie that has to be written back
      // goes through it even when the value has not changed
      if (!isValueUnchanged(nextValue, next.raw, prevDecode === opts.decode) || next.shouldWrite) {
        if (cookieWatcher && (isExpiring || !Object.is(nextValue, cookie.value))) {
          skipRefresh = true
        }
        cookie.value = nextValue
      }
      lastRaw = next.raw
      lastRawValue = cookie.value
      if (next.shouldWrite) {
        callback(true)
      } else if (!opts.readonly) {
        lastSnapshot = createSnapshot(!next.hasCookie ? cookie.value : next.decoded, opts.encode)
      }
    }
  } else if (import.meta.server) {
    const writeCookieValue = () => {
      if (opts.readonly) { return }
      const valueIsSame = isSnapshotEqual(initialSnapshot!, cookie.value, opts.encode)

      if (valueIsSame && !opts.refresh && !assignedAfterImperative) { return }

      nuxtApp._cookiesChanged ||= {}
      if (valueIsSame && opts.refresh && !assignedAfterImperative && !nuxtApp._cookiesChanged[serverKey]) {
        return
      }

      if (getImperativeServerWriteSeq(nuxtApp, serverKey) > lastImperativeSeq && isSnapshotEqual(serverTouchSnapshot!, cookie.value, opts.encode)) {
        return
      }

      const encoded = encodeValue(opts.encode, cookie.value)
      nuxtApp._cookies ||= {}
      if (serverKey in nuxtApp._cookies) {
        const previous = nuxtApp._cookies[serverKey]
        // do not append a second `set-cookie` header
        if (encoded === previous) { return }
        // warn in dev mode
        if (import.meta.dev) {
          stateDiagnostics.NUXT_E7006({ name, previous: String(previous), next: String(encoded) })
        }
      }
      writeCookie(name, cookie.value, opts, { nuxtApp })
      nuxtApp._cookies[serverKey] = encoded
    }

    let lastWriteSnapshot = initialSnapshot
    const writeFinalCookieValue = () => {
      if (!nuxtApp.ssrContext?.['~headersSent']) {
        writeCookieValue()
      } else if (import.meta.dev && !opts.readonly && (!isSnapshotEqual(lastWriteSnapshot!, cookie.value, opts.encode) || (opts.refresh && assignedSinceWrite))) {
        stateDiagnostics.NUXT_E7012({ name })
      }
      if (import.meta.dev && !opts.readonly) {
        lastWriteSnapshot = createSnapshot(cookie.value, opts.encode)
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

/**
 * Create a `useCookie` composable with default options, e.g. `createUseCookie({ serializer: 'json' })`.
 *
 * @since 5.0.0
 */
export function createUseCookie<D> (defaults: UseCookieOptionsWithDefault<D> & WithDecodeOrJSON<D> & { readonly: true }): UseCookie<D, true, true>
export function createUseCookie<D> (defaults: UseCookieOptions<D> & { decode: CookieDecoder<D>, default?: never, readonly: true }): UseCookie<D, true, false>
export function createUseCookie<D> (defaults: UseCookieOptionsWithDefault<D> & WithDecodeOrJSON<D>): UseCookie<D, false, true>
export function createUseCookie<D> (defaults: UseCookieOptions<D> & { decode: CookieDecoder<D>, default?: never }): UseCookie<D, false, false>
export function createUseCookie<D = any> (defaults: UseCookieOptions<D> & { serializer: 'json', default?: never, readonly: true }): UseCookie<D, true, false>
export function createUseCookie<D = any> (defaults: UseCookieOptions<D> & { serializer: 'json', default?: never }): UseCookie<D, false, false>
export function createUseCookie<D extends DecodedAs<D, CookieString> = CookieString> (defaults: UseCookieOptionsWithDefault<D> & { serializer?: never, readonly: true }): UseCookie<D, true, true>
export function createUseCookie<D extends DecodedAs<D, CookieString> = CookieString> (defaults: UseCookieOptionsWithoutCustomDecode<D, CookieString> & { readonly: true }): UseCookie<D, true, false>
export function createUseCookie<D extends DecodedAs<D, CookieString> = CookieString> (defaults: UseCookieOptionsWithDefault<D> & { serializer?: never }): UseCookie<D, false, true>
export function createUseCookie<D extends DecodedAs<D, CookieString> = CookieString> (defaults?: UseCookieOptionsWithoutCustomDecode<D, CookieString>): UseCookie<D, false, false>
export function createUseCookie<D = CookieString> (defaults: Record<string, any> = {}): UseCookie<D, any, any> {
  return ((name: string, opts?: UseCookieOptions) => useCookie(name, mergeCookieOptions(defaults, opts) as any)) as UseCookie<D, any, any>
}

/** @since 3.10.0 */
export function refreshCookie (name: string): void {
  if (import.meta.server) { return }
  broadcastCookie(name, { refresh: true })
}

function broadcastCookie (name: string, data: { value?: string, refresh?: boolean, source?: string }) {
  if (store || typeof BroadcastChannel === 'undefined') { return }

  try {
    const channel = new BroadcastChannel(`nuxt:cookies:${name}`)
    channel.postMessage(data)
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
const reportedExpiredCookies = /* @__PURE__ */ new Set<string>()
function reportExpiredCookie (name: string) {
  if (reportedExpiredCookies.has(name)) { return }
  reportedExpiredCookies.add(name)
  stateDiagnostics.NUXT_E7005({ name })
}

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
  const { serializer: _serializer, encode: _encode, decode: _decode, expires, ...rest } = opts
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
    return serializeOrThrow(name, '', { ...serializeOpts, expires: undefined, maxAge: -1 })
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
      return setResponseCookie(event, name, '', { ...serializeOpts, expires: undefined, maxAge: 0 })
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
function cookieServerRef<T> (name: string, value: T | undefined, opts: UseCookieOptions<any> & { encode: (value: any) => string }, nuxtApp: NuxtApp, onAssign: (value: unknown, encoded: string | undefined) => void) {
  const internalRef = ref(value)

  return customRef((track, trigger) => {
    return {
      get () {
        track()
        return internalRef.value
      },
      set (newValue) {
        let encoded: string | undefined
        if (!opts.readonly) {
          encoded = encodeValue(opts.encode, newValue)
          updateServerCookieJar(nuxtApp, name, encoded)
        }

        onAssign(newValue, encoded)
        nuxtApp._cookiesChanged ||= {}
        nuxtApp._cookiesChanged[cookieKey(name, opts)] = true
        internalRef.value = newValue
        trigger()
      },
    }
  })
}

export interface $Cookie<D = CookieString> {
  /** Read and decode a cookie. Returns `undefined` when it is not set. */
  get<T> (name: string, opts: CookieMethodOptions<T> & { decode: CookieDecoder<T> }): T | undefined
  get<T = any> (name: string, opts: CookieMethodOptions<T> & { serializer: 'json' }): T | undefined
  get<T extends DecodedAs<T, D> = D> (name: string, opts?: CookieOptionsWithoutCustomDecode<T, D>): T | undefined
  /** Read and decode all cookies visible to the current request (server) or document (client). */
  getAll<T> (opts: CookieMethodOptions<T> & { decode: CookieDecoder<T> }): Record<string, T | undefined>
  getAll<T = any> (opts: CookieMethodOptions<T> & { serializer: 'json' }): Record<string, T | undefined>
  getAll<T extends DecodedAs<T, D> = D> (opts?: CookieOptionsWithoutCustomDecode<T, D>): Record<string, T | undefined>
  has (name: string): boolean
  /** Encode and write a cookie. Setting `null` or `undefined` removes it. */
  set<T> (name: string, value: NoInfer<T> | null | undefined, opts: CookieMethodOptions<T> & { encode: CookieEncoder<T> }): void
  set<T = any> (name: string, value: NoInfer<T> | null | undefined, opts: CookieMethodOptions<T> & { serializer: 'json' }): void
  set<T extends EncodedAs<T, D> = D> (name: string, value: NoInfer<T> | null | undefined, opts?: CookieOptionsWithoutCustomDecode<T, D>): void
  /** Remove a cookie. Pass the same `path`/`domain` the cookie was set with. */
  remove (name: string, opts?: CookieMethodOptions): void
  /**
   * Call `callback` with the decoded value whenever the cookie changes, including in other tabs.
   * Returns a function that stops listening, which is also called when the current effect scope
   * is disposed. Does nothing on the server.
   */
  onChange<T> (name: string, callback: (value: T | undefined) => void, opts: CookieMethodOptions<T> & { decode: CookieDecoder<T> }): () => void
  onChange<T = any> (name: string, callback: (value: T | undefined) => void, opts: CookieMethodOptions<T> & { serializer: 'json' }): () => void
  onChange<T extends DecodedAs<T, D> = D> (name: string, callback: (value: T | undefined) => void, opts?: CookieOptionsWithoutCustomDecode<T, D>): () => void
  /** Create an instance that uses `defaults` for each call. */
  create<T> (defaults: CookieMethodOptions<T> & { decode: CookieDecoder<T> }): $Cookie<T>
  create<T = any> (defaults: CookieMethodOptions<T> & { serializer: 'json' }): $Cookie<T>
  create<T extends DecodedAs<T, D> = D> (defaults?: CookieOptionsWithoutCustomDecode<T, D>): $Cookie<T>
}

function readCookieJar (): Record<string, string | undefined> {
  return import.meta.client ? readClientCookieJar() : readServerCookieJar(useNuxtApp())
}

function listen (name: string, callback: (value: any) => void, decode: CookieDecoder<any>, source?: string) {
  const handleChange = (data: { value?: string | null, refresh?: boolean, source?: string }) => {
    if (source && data.source === source) { return }
    if (data.refresh) { invalidateClientCookieJar() }
    const raw = data.refresh ? readClientCookieJar()[name] : data.value
    callback(raw === undefined || raw === null ? undefined : decode(raw))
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
        handleChange({ value: undefined })
      }
    }
    store.addEventListener('change', changeHandler)
    return () => store.removeEventListener('change', changeHandler)
  }

  let channel: BroadcastChannel | undefined
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(`nuxt:cookies:${name}`)
    }
  } catch {
    // BroadcastChannel will fail in certain situations when cookies are disabled
    // or running in an iframe: see https://github.com/nuxt/nuxt/issues/26338
  }
  if (!channel) { return () => {} }
  channel.onmessage = ({ data }) => handleChange(data)
  return () => channel.close()
}

/**
 * Encode and write a cookie. A cookie ref passes the `source` of its broadcasts, so that its own
 * listener ignores them, or its `nuxtApp` on the server.
 */
function writeCookie (name: string, value: unknown, opts: CookieMethodOptions & { encode: CookieEncoder<any> }, ref?: { source?: string, nuxtApp?: NuxtApp }) {
  const encoded = encodeValue(opts.encode, value)
  const writeOpts = { path: baseCookieOptions.path, ...opts, expires: resolveExpires(opts.expires) }
  const expired = isExpiredWrite(writeOpts)

  if (import.meta.dev && encoded !== undefined && expired) {
    reportExpiredCookie(name)
  }

  if (import.meta.client) {
    writeClientCookie(name, encoded, writeOpts)
    broadcastCookie(name, { value: expired ? undefined : encoded, source: ref?.source })
  } else {
    const nuxtApp = ref?.nuxtApp ?? useNuxtApp()
    if (nuxtApp.ssrContext?.['~headersSent']) {
      if (import.meta.dev) {
        stateDiagnostics.NUXT_E7012({ name })
      }
      return
    }
    readServerCookieJar(nuxtApp)
    writeServerCookie(useRequestEvent(nuxtApp)!, name, encoded, writeOpts)
    if (!ref) {
      const key = cookieKey(name, writeOpts)
      recordImperativeServerWrite(nuxtApp, key)
      if (nuxtApp._cookies) {
        delete nuxtApp._cookies[key]
      }
    }
    updateServerCookieJar(nuxtApp, name, expired ? undefined : encoded)
  }
}

function createCookieUtil (defaults: CookieMethodOptions): $Cookie<any> {
  const decode = (raw: string | undefined, opts?: CookieMethodOptions) =>
    raw === undefined ? undefined : resolveCodec(defaults, opts).decode(raw)
  const write = (name: string, value: unknown, opts?: CookieMethodOptions) =>
    writeCookie(name, value, { ...defaults, ...opts, ...resolveCodec(defaults, opts) })

  return {
    get: (name: string, opts?: CookieMethodOptions) => decode(readCookieJar()[name], opts),
    getAll (opts?: CookieMethodOptions) {
      const jar = readCookieJar()
      const result: Record<string, any> = Object.create(null)
      for (const name in jar) {
        result[name] = decode(jar[name], opts)
      }
      return result
    },
    has: name => readCookieJar()[name] !== undefined,
    set: write,
    remove: (name, opts) => write(name, undefined, opts),
    onChange (name: string, callback: (value: any) => void, opts?: CookieMethodOptions) {
      if (!import.meta.client) { return () => {} }
      const stop = listen(name, callback, resolveCodec(defaults, opts).decode)
      if (getCurrentScope()) { onScopeDispose(stop) }
      return stop
    },
    create: (opts?: CookieMethodOptions) => createCookieUtil(mergeCookieOptions(defaults, opts)),
  }
}

/**
 * Read and write cookies imperatively, on both server and client.
 *
 * @since 5.0.0
 */
export const $cookie: $Cookie = /* @__PURE__ */ createCookieUtil(baseCookieOptions)
