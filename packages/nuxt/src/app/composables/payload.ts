import { hasProtocol, joinURL } from 'ufo'
import { parse, unflatten } from 'devalue'
import { onServerPrefetch, reactive } from 'vue'
import { isInComponentSetup, tryUseNuxtApp, useNuxtApp, useRuntimeConfig } from '../nuxt'
import type { NuxtPayload } from '../nuxt'
import { onServerPrefetch as markServerPrefetch } from './server-prefetch'

import { useRoute } from './router'
import { getAppManifest, getRouteRules } from './manifest'
import { stateDiagnostics } from '../diagnostics/state'

import { appId, appManifest, multiApp, payloadExtraction } from '#build/nuxt.config.mjs'
import { baseURL } from '#internal/nuxt/paths'

interface LoadPayloadOptions {
  fresh?: boolean
  hash?: string
  signal?: AbortSignal
  /** Request the payload at high priority, because the user has shown intent to navigate. */
  promoted?: boolean
}

/** @since 3.0.0 */
export async function loadPayload (url: string, opts: LoadPayloadOptions = {}): Promise<Record<string, any> | null> {
  const payload = await _loadPayload(url, opts)
  return payload && isOutdatedPayload(payload) ? null : payload
}

/** @internal */
export function isOutdatedPayload (payload: Record<string, any>): boolean {
  const buildId = useRuntimeConfig().app.buildId
  return !!payload.buildId && !!buildId && payload.buildId !== buildId
}

/** @internal */
export async function _loadPayload (url: string, opts: LoadPayloadOptions = {}): Promise<Record<string, any> | null> {
  if (import.meta.server || !payloadExtraction) { return null }
  const rules = getRouteRules({ path: _getRoutePath(url) })
  if (await _shouldLoadPayload(url, rules)) {
    const payloadURL = await _getPayloadURL(url, opts, rules)
    // cached (`isr`/`swr`/`cache`) payloads are mutable within a deploy, so they defer to
    // normal HTTP cache semantics and are not keyed on the build id
    const cache: RequestCache = rules.payload ? 'default' : 'force-cache'
    const payload = opts.fresh
      ? await _importPayload(payloadURL, cache, opts.signal, opts.promoted, true)
      : await _sharedImportPayload(payloadURL, cache, opts.signal, opts.promoted)
    // an HTTP cache may still hold a payload from a previous build
    if (payload && cache === 'default' && !opts.fresh && isOutdatedPayload(payload)) {
      const revalidated = await _importPayload(payloadURL, 'no-cache', opts.signal, opts.promoted, true)
      return revalidated || (opts.signal?.aborted ? null : payload)
    }
    return payload || null
  }
  return null
}

interface PayloadAttempt { payload: Record<string, any> | null, aborted: boolean }

const inFlightPayloads = new Map<string, Promise<PayloadAttempt>>()

/**
 * Concurrent identical `GET`s are not coalesced by the browser, and `force-cache` cannot help
 * until the first response is stored, so a navigation joins a speculative fetch instead.
 */
function _sharedImportPayload (payloadURL: string, cache: RequestCache, signal?: AbortSignal, promoted?: boolean): Promise<Record<string, any> | null> {
  const running = inFlightPayloads.get(payloadURL)
  if (running) {
    return running.then((attempt) => {
      // an abort belongs to the caller that asked for it; anyone still interested fetches again
      if (attempt.aborted && !signal?.aborted) {
        return _sharedImportPayload(payloadURL, cache, signal, promoted)
      }
      return attempt.payload
    })
  }

  const attempt = _importPayload(payloadURL, cache, signal, promoted, true)
    .then(payload => ({ payload, aborted: !payload && !!signal?.aborted }))
  attempt.finally(() => {
    if (inFlightPayloads.get(payloadURL) === attempt) {
      inFlightPayloads.delete(payloadURL)
    }
  })
  inFlightPayloads.set(payloadURL, attempt)
  return attempt.then(result => result.payload)
}
let linkRelType: 'preload' | 'prefetch' | undefined
function detectLinkRelType (): 'preload' | 'prefetch' {
  if (import.meta.server) { return 'preload' }
  if (linkRelType) { return linkRelType }
  const relList = document.createElement('link').relList
  linkRelType = relList && relList.supports && relList.supports('prefetch') ? 'prefetch' : 'preload'
  return linkRelType
}
/** @since 3.0.0 */
export function preloadPayload (url: string, opts: LoadPayloadOptions = {}): Promise<void> {
  const nuxtApp = useNuxtApp()
  const promise = shouldLoadPayload(url).then(async (shouldPreload) => {
    if (!shouldPreload) {
      return
    }
    const payloadURL = await _getPayloadURL(url, opts)
    const rel = detectLinkRelType()

    if (import.meta.server) {
      const { preloadPayloadLink } = await import('../internal/preload-payload-link')
      nuxtApp.runWithContext(() => preloadPayloadLink(payloadURL, rel))
    } else {
      const existing = preloadedPayloads.get(payloadURL)
      if (existing) { return existing }
      const linkEl = document.createElement('link')
      linkEl.rel = rel
      linkEl.setAttribute('as', 'fetch')
      linkEl.crossOrigin = 'anonymous'
      linkEl.href = payloadURL
      document.head.appendChild(linkEl)
      const preloaded = new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          linkEl.removeEventListener('load', onLoad)
          linkEl.removeEventListener('error', onError)
          preloadedPayloads.delete(payloadURL)
          linkEl.remove()
        }
        const onLoad = () => { cleanup(); resolve() }
        const onError = () => { cleanup(); reject() }
        linkEl.addEventListener('load', onLoad)
        linkEl.addEventListener('error', onError)
      })
      preloadedPayloads.set(payloadURL, preloaded)
      return preloaded
    }
  })
  if (import.meta.server) {
    onServerPrefetch(() => promise)
  } else {
    markServerPrefetch()
  }
  return promise
}

// --- Internal ---

const preloadedPayloads = new Map<string, Promise<void>>()
const filename = '_payload.json'
const payloadBuildIdParam = '_b'
async function _getPayloadURL (url: string, opts: LoadPayloadOptions = {}, rules = getRouteRules({ path: _getRoutePath(url) })) {
  const u = new URL(url, 'http://localhost')
  if (u.host !== 'localhost' || hasProtocol(u.pathname, { acceptRelative: true })) {
    throw stateDiagnostics.NUXT_E7001({ url })
  }
  const config = useRuntimeConfig()
  const cached = !!rules.payload
  const hash = opts.hash || (opts.fresh || import.meta.dev ? Date.now() : cached ? undefined : config.app.buildId)
  const cdnURL = config.app.cdnURL
  const baseOrCdnURL = cdnURL && await isPrerendered(url) ? cdnURL : baseURL()
  const payloadURL = joinURL(baseOrCdnURL, u.pathname, filename)

  if (!cached) {
    u.search = ''
  }
  if (hash) {
    u.searchParams.set(payloadBuildIdParam, String(hash))
  }

  return payloadURL + u.search
}

async function _importPayload (payloadURL: string, cache: RequestCache, signal?: AbortSignal, promoted?: boolean, checkBuild?: boolean) {
  if (import.meta.server || !payloadExtraction) { return null }
  const priority = promoted ? 'high' : undefined
  try {
    const res = await fetch(payloadURL, import.meta.dev ? { signal, priority } : { cache, signal, priority })
    if (!res.ok) {
      if (import.meta.dev) {
        stateDiagnostics.NUXT_E7002({ url: payloadURL })
      }
      return null
    }
    const text = await res.text()
    return await _parsePayloadFile(text, checkBuild)
  } catch (err) {
    if (!signal?.aborted) {
      stateDiagnostics.NUXT_E7002({ url: payloadURL, cause: err })
    }
  }
  return null
}

/** The contents of a `_payload.json`, whose build id is read before anything in the payload is revived. */
interface PayloadFile {
  buildId: string
  payload: any[]
}

/** The build id given to a payload with no envelope, which only older versions of Nuxt write. */
const UNKNOWN_BUILD_ID = 'unknown'

/** A payload from another build is returned as `{ buildId }`, as its types may have no reviver in this build. */
async function _parsePayloadFile (text: string, checkBuild?: boolean): Promise<Record<string, any>> {
  const file: PayloadFile | unknown[] = JSON.parse(text)
  if (Array.isArray(file)) {
    return { buildId: UNKNOWN_BUILD_ID }
  }
  const { buildId, payload } = file
  if (checkBuild && isOutdatedPayload({ buildId })) {
    return { buildId }
  }
  return { ...await unflatten(payload, useNuxtApp()._payloadRevivers), buildId }
}

function _shouldLoadPrerenderedPayload (rules: Record<string, any>) {
  if (rules.redirect) {
    return false
  }
  if (rules.prerender) {
    return true
  }
}

function _getRoutePath (url: string) {
  return new URL(url, 'http://localhost').pathname
}

/** @internal */
export function isCachedPayloadRoute (url: string): boolean {
  return !!getRouteRules({ path: _getRoutePath(url) }).payload
}

async function _isPrerenderedInManifest (url: string) {
  if (!appManifest) {
    return false
  }
  url = _getRoutePath(url)
  url = url === '/' ? url : url.replace(/\/$/, '')
  try {
    const manifest = await getAppManifest()
    return manifest.prerendered.includes(url)
  } catch {
    // handle errors fetching manifest
    return false
  }
}

/**
 * @internal
 */
export async function shouldLoadPayload (url: string = useRoute().path): Promise<boolean> {
  const shouldLoad = await _shouldLoadPayload(url, getRouteRules({ path: _getRoutePath(url) }))
  return shouldLoad
}

async function _shouldLoadPayload (url: string, rules: Record<string, any>): Promise<boolean> {
  if (rules.ssr === false) {
    return false
  }
  const res = _shouldLoadPrerenderedPayload(rules)
  if (res !== undefined) {
    return res
  }

  if (rules.payload) {
    return true
  }

  const prerendered = await _isPrerenderedInManifest(url)
  return prerendered
}

/** @since 3.0.0 */
export async function isPrerendered (url: string = useRoute().path): Promise<boolean> {
  const res = _shouldLoadPrerenderedPayload(getRouteRules({ path: _getRoutePath(url) }))
  if (res !== undefined) {
    return res
  }

  const prerendered = await _isPrerenderedInManifest(url)
  return prerendered
}

let payloadCache: NuxtPayload | null = null

/** @since 3.4.0 */
export async function getNuxtClientPayload (): Promise<NuxtPayload | Partial<NuxtPayload> | null> {
  if (import.meta.server) {
    return null
  }
  if (payloadCache) {
    return payloadCache
  }

  const el = multiApp ? document.querySelector(`[data-nuxt-data="${appId}"]`) as HTMLElement : document.getElementById('__NUXT_DATA__')
  if (!el) {
    return {} as Partial<NuxtPayload>
  }

  const inlineData = await parsePayload(el.textContent || '')

  // `prerenderedAt` is only set for build-time prerendered HTML - without it, the page
  // was rendered at runtime (`isr`/`swr`/`cache`) and the external payload must match
  // the HTML we were just served, so revalidate instead of trusting the browser cache
  const externalData = el.dataset.src ? await _importPayload(el.dataset.src, inlineData.prerenderedAt !== undefined ? 'force-cache' : 'no-cache') : undefined
  // Island nonces are only trusted from the inline payload, which always comes from the render of the HTML.
  const { islandNonces: _, ...external } = externalData ?? {}

  payloadCache = {
    ...inlineData,
    ...external,
    ...(multiApp ? window.__NUXT__?.[appId] : window.__NUXT__),
  }

  if (payloadCache!.config?.public) {
    payloadCache!.config.public = reactive(payloadCache!.config.public)
  }

  return payloadCache
}

/** Parse the payload inlined in a document. */
export async function parsePayload (payload: string): Promise<any> {
  return await parse(payload, useNuxtApp()._payloadRevivers)
}

/** The types devalue serialises itself, by the name it writes them under. */
const builtInTypes = import.meta.dev
  ? new Set([
      'ArrayBuffer',
      'BigInt',
      'BigInt64Array',
      'BigUint64Array',
      'DataView',
      'Date',
      'Float16Array',
      'Float32Array',
      'Float64Array',
      'Int16Array',
      'Int32Array',
      'Int8Array',
      'Map',
      'Object',
      'RegExp',
      'Set',
      'Temporal.Duration',
      'Temporal.Instant',
      'Temporal.PlainDate',
      'Temporal.PlainDateTime',
      'Temporal.PlainMonthDay',
      'Temporal.PlainTime',
      'Temporal.PlainYearMonth',
      'Temporal.ZonedDateTime',
      'URL',
      'URLSearchParams',
      'Uint16Array',
      'Uint32Array',
      'Uint8Array',
      'Uint8ClampedArray',
      'null',
    ])
  : undefined

const reportedTypes = import.meta.dev ? new Set<string>() : undefined

function warnOnBuiltInType (name: string) {
  if (builtInTypes!.has(name) && !reportedTypes!.has(name)) {
    reportedTypes!.add(name)
    stateDiagnostics.NUXT_E7013({ name })
  }
}

/**
 * This is an experimental function for configuring passing rich data from server -> client.
 *
 * `reduce` is only called with objects and functions. It returns the data to send to the client, or a falsy value to leave `data` to other reducers.
 *
 * The names of built-in types, such as `Date` or `Map`, are reserved.
 * @since 3.4.0
 */
export function definePayloadReducer (
  name: string,
  reduce: (data: any) => any,
): void {
  if (import.meta.server) {
    if (import.meta.dev) {
      warnOnBuiltInType(name)
    }
    useNuxtApp().ssrContext!['~payloadReducers'][name] = data =>
      (typeof data === 'object' ? data !== null : typeof data === 'function') && reduce(data)
  }
}

/**
 * This is an experimental function for configuring passing rich data from server -> client.
 *
 * The names of built-in types, such as `Date` or `Map`, are reserved.
 *
 * This function _must_ be called in a Nuxt plugin that is `unshift`ed to the beginning of the Nuxt plugins array.
 * @since 3.4.0
 */
export function definePayloadReviver (
  name: string,
  revive: (data: any) => any | undefined,
): void {
  if (import.meta.dev) {
    const nuxtApp = tryUseNuxtApp()
    if (nuxtApp && isInComponentSetup(nuxtApp)) {
      stateDiagnostics.NUXT_E7004()
    }
  }
  if (import.meta.client) {
    if (import.meta.dev) {
      warnOnBuiltInType(name)
    }
    useNuxtApp()._payloadRevivers[name] = revive
  }
}
