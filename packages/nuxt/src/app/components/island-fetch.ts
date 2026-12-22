import type { ComputedRef, Ref } from 'vue'
import { computed, getCurrentInstance, onBeforeUnmount, ref, toRaw, watch } from 'vue'
import type { ActiveHeadEntry, SerializableHead } from '@unhead/vue'
import { joinURL, parseQuery, stringifyQuery, withQuery } from 'ufo'

import type { NuxtIslandResponse } from '../types'
import { baseURL } from '#internal/nuxt/paths'
import { useNuxtApp } from '../nuxt'
import { createError } from '../composables/error'
import { prerenderRoutes, useRequestFetch } from '#build/island-ssr'
import { injectHead } from '../composables/head'
import { ISLAND_NAME_RE, getIslandHash, serializeIslandProps } from '../island-hash'
import { normalizeRemoteSource } from './island-shared'
import { renderDiagnostics } from '../diagnostics/render'

import { remoteComponentIslands } from '#build/nuxt.config.mjs'

export interface IslandFetchProps {
  name: string
  lazy?: boolean
  props?: Record<string, any>
  context?: Record<string, any>
  source?: string
  dangerouslyLoadClientComponents?: boolean
}

export interface IslandFetchOptions {
  props: IslandFetchProps
  /** Initial island uid, generated when empty. */
  uid?: string
  emit: (event: 'error', error: unknown) => void
  toPayload: (result: NuxtIslandResponse) => {
    revive: Partial<NuxtIslandResponse>
    data: Partial<NuxtIslandResponse>
  }
  apply: (result: NuxtIslandResponse) => void | Promise<void>
  /**
   * Makes instances with the same island key share one fetch, and so one response, during a server render.
   */
  shareServerFetch?: boolean
  /**
   * Guards the fetch of a remote island against a hostile server.
   * Redirects are refused, the response is bounded in time and its prerender hints are ignored.
   * This reads its body, bounding its size and filtering its head.
   *
   * @remarks The head is kept whole when the island sets `dangerouslyLoadClientComponents`.
   */
  readRemoteResponse?: (response: Response, name: string, trustHead: boolean, signal?: AbortSignal, source?: string) => Promise<NuxtIslandResponse | undefined>
}

export interface IslandFetch {
  uid: Ref<string>
  error: Ref<unknown>
  islandKey: ComputedRef<string>
  fetchComponent: (force?: boolean) => Promise<void>
  load: (hydrate?: () => unknown) => Promise<void>
}

const PROMISES_KEY = '_islandPromises'
const SSR_HEAD_KEYS = '_islandHeadKeys'
const SHARED_PREFIX = 'shared:'
const REMOTE_TIMEOUT_MS = 10_000
// Island hashes have no `_`, so the suffix cannot collide with another key.
const TRUSTED_KEY_SUFFIX = '_trusted'

let id = 1
const getId = import.meta.client ? () => (id++).toString() : crypto.randomUUID.bind(crypto)

// Vue runs a computed again on almost every read during SSR, where an island's props never change.
const derive = <T>(getter: () => T): ComputedRef<T> => import.meta.server ? { value: getter() } as ComputedRef<T> : computed(getter)

interface IslandFetchResponse<T> extends Response { _data?: T }

interface ClientFetchOptions {
  query?: Record<string, any>
  baseURL?: string
  signal?: AbortSignal
  redirect?: RequestRedirect
  responseType?: 'json' | 'stream'
  retry?: number
  ignoreResponseError?: boolean
}

const clientFetch = {
  async raw <T> (url: string, options: ClientFetchOptions): Promise<IslandFetchResponse<T>> {
    const target = options.baseURL === '' ? url : joinURL(baseURL(), url)
    const response = (await fetch(withQuery(target, options.query ?? {}), {
      headers: { accept: 'application/json' },
      signal: options.signal,
      redirect: options.redirect,
    })) as IslandFetchResponse<T>
    if (options.responseType !== 'stream') {
      response._data = await response.json().catch(() => undefined) as T | undefined
    }
    return response
  },
}

export function useIslandFetch (options: IslandFetchOptions): IslandFetch {
  const { props, emit } = options
  const nuxtApp = useNuxtApp()
  const instance = getCurrentInstance()!
  const head = injectHead()
  const islandFetch = (import.meta.server ? useRequestFetch() : clientFetch) as typeof clientFetch
  const uid = ref<string>(options.uid || getId())
  const error = ref<unknown>(null)
  const serializedProps = derive(() => serializeIslandProps(props.props))
  // The context as the island handler reads it from the query, which holds only strings.
  // The handler refuses a request whose hash was computed from other values.
  const context = derive(() => parseQuery(stringifyQuery(props.context ?? {})))
  const hashId = derive(() => getIslandHash({ name: props.name, props: serializedProps.value, context: context.value, source: props.source }))
  // A trusted remote response keeps its whole head and its chunks.
  // An untrusted instance must not share it, through the payload or a shared server fetch.
  const islandKey = derive(() => `${props.name}_${hashId.value}${remoteComponentIslands && isGuarded() && props.dangerouslyLoadClientComponents ? TRUSTED_KEY_SUFFIX : ''}`)

  let activeHead: ActiveHeadEntry<SerializableHead> | undefined
  // The source whose whole head is applied, under the grant of `dangerouslyLoadClientComponents`.
  let activeHeadTrustedSource: string | undefined
  let activeHeadPriority: 'low' | undefined
  let unmounted = false
  onBeforeUnmount(() => {
    unmounted = true
    activeHead?.dispose()
  })

  // A whole remote head stays only while its grant and source do.
  function removeUngrantedHead () {
    if (activeHeadTrustedSource !== undefined && activeHeadTrustedSource !== trustedSource()) {
      activeHead?.dispose()
      activeHead = undefined
      activeHeadTrustedSource = undefined
    }
  }

  function setPayload (key: string, params: Record<string, any>, result: NuxtIslandResponse) {
    const { revive, data } = options.toPayload(result)
    nuxtApp.payload.data[key] = {
      __nuxt_island: {
        key,
        ...(import.meta.server && import.meta.prerender)
          ? {}
          : { params },
        // A remote island's key includes its `source`, so this app cannot serve that key.
        ...remoteComponentIslands && props.source ? { remote: true } : {},
        result: revive,
      },
      ...data,
    }
  }

  async function _fetchComponent (force: boolean, isLatest: () => boolean): Promise<NuxtIslandResponse> {
    const name = props.name
    if (typeof name !== 'string' || !ISLAND_NAME_RE.test(name)) {
      throw createError({ status: 400, statusText: 'Invalid island component name' })
    }

    const key = islandKey.value
    // Read before any wait, as the page may change its `context` object in place.
    const params = { ...context.value, props: props.props ? serializedProps.value : undefined }
    // The grant the key stands for, which the response is read under even if it changes meanwhile.
    const trustHead = !!props.dangerouslyLoadClientComponents

    let entry = nuxtApp.payload.data[key]
    // A prefetch the payload reviver left here is reused while in flight, unless it fails.
    // Any other is dropped, so the reviver gives up on a key it no longer holds.
    if (entry instanceof Promise) {
      if (force || !(entry as { fetching?: boolean }).fetching) {
        delete nuxtApp.payload.data[key]
        entry = undefined
      } else {
        entry = await entry.catch(() => undefined)
      }
    }
    if (!force && entry?.html) { return entry }
    // A response is stored only under the key of the props it was fetched for, and not once a forced refresh replaced its request.
    const store = (result: NuxtIslandResponse) => {
      if (islandKey.value === key && isLatest() && storesPayload(result)) { setPayload(key, params, result) }
    }

    // The serving app computes the hash without `source`, which it does not know.
    // Only the payload key includes it.
    const isRemote = !!(remoteComponentIslands && props.source)
    const normalizedSource = isRemote ? normalizeRemoteSource(props.source) : undefined
    if (isRemote && !normalizedSource) {
      throw createError({ status: 400, statusText: 'Invalid remote island source' })
    }
    const guarded = remoteComponentIslands && isGuarded()
    const renderIsland = import.meta.server && !isRemote && !guarded ? nuxtApp.ssrContext?.['~renderIsland'] : undefined
    if (renderIsland) {
      let result
      try {
        result = await renderIsland({
          name,
          id: hashId.value,
          serializedProps: serializedProps.value,
          context: context.value,
        })
      } catch (error: any) {
        const status = error?.status ?? error?.statusCode
        if (typeof status !== 'number') { throw error }
        throw createError({
          status,
          statusText: status >= 500 ? undefined : (error.statusText ?? error.statusMessage),
        })
      }
      if ('raw' in result) {
        if (!result.raw.ok) {
          throw createError({ status: result.raw.status, statusText: result.raw.statusText })
        }
        const data = await result.raw.json() as NuxtIslandResponse
        store(data)
        return data
      }
      store(result)
      return result
    }

    const requestKey = isRemote ? `${name}_${getIslandHash({ name, props: serializedProps.value, context: context.value })}` : key
    const path = `/__nuxt_island/${requestKey}.json`
    const url = isRemote ? `${normalizedSource}${path}` : path
    if (import.meta.server && import.meta.prerender && !guarded) {
      nuxtApp.runWithContext(() => prerenderRoutes(url))
    }
    const controller = remoteComponentIslands && guarded ? new AbortController() : undefined
    const timer = controller
      ? setTimeout(() => controller.abort(createError({ status: 504, statusText: `Remote island ${props.name} timed out` })), REMOTE_TIMEOUT_MS)
      : undefined
    let r
    try {
      // The fetch instance handles `app.baseURL` for relative URLs
      r = await islandFetch.raw<NuxtIslandResponse>(url, {
        // custom island sources should not be resolved against `app.baseURL` (#23093)
        ...(isRemote ? { baseURL: '' } : {}),
        query: params,
        // A guarded body is read as a stream, so reading it can stop at the size cap.
        ...remoteComponentIslands && guarded ? { redirect: 'manual', signal: controller!.signal, retry: 0, responseType: 'stream' } as const : { responseType: 'json' } as const,
        ignoreResponseError: true,
      })
      // The build constant drops this branch from builds without remote islands.
      // The caller passes no reader there either.
      if (remoteComponentIslands && guarded) {
        r._data = await options.readRemoteResponse!(r, props.name, trustHead, controller!.signal, normalizedSource)
      }
    } finally {
      if (timer !== undefined) { clearTimeout(timer) }
    }
    if (!(remoteComponentIslands && guarded) && import.meta.server && import.meta.prerender) {
      // the island render is a separate request, so its hints only reach the page that
      // embedded it over the wire, including when the render failed part-way
      const hints = r.headers.get('x-nuxt-prerender')
      if (hints) {
        nuxtApp.runWithContext(() => prerenderRoutes(hints.split(',').map(hint => decodeURIComponent(hint.trim()))))
      }
    }
    if (!r.ok) {
      throw createError({ status: r.status, statusText: r.statusText })
    }
    try {
      const result = r._data
      if (!result || typeof result !== 'object') {
        throw createError({ status: 502, statusText: `Island ${props.name} response is not valid JSON` })
      }
      store(result)
      return result
    } catch (e: any) {
      if (r.status !== 200) {
        throw renderDiagnostics.NUXT_E4012({ name: props.name, status: r.status, detail: e.message, cause: e })
      }
      throw e
    }
  }

  function storesPayload (result: NuxtIslandResponse): boolean {
    if (!import.meta.server || !result.nonce) { return true }
    const nonces = [result.nonce, ...result.nonces ?? []]
    // The client accepts more than two nonces without checking the HTML. See `holdsNonces`.
    if (nonces.length > 2 || nonces.some(nonce => result.html.includes(nonce))) { return true }
    if (result.components || result.slots || result.chunks) { return true }
    const head = result.head
    return !!head && typeof head === 'object' && Object.keys(head).length > 0
  }

  let fetchSeq = 0

  async function guard (fn: () => unknown, isCurrent?: () => boolean): Promise<void> {
    try {
      await fn()
    } catch (e) {
      if (isCurrent && !isCurrent()) { return }
      error.value = e
      emit('error', e)
    }
  }

  function fetchComponent (force = false): Promise<void> {
    removeUngrantedHead()
    const promises = nuxtApp[PROMISES_KEY] ||= {}
    // A shared server fetch stays cached for the whole render, as the payload keeps no HTML to reuse.
    const shared = import.meta.server && !!options.shareServerFetch
    const key = islandKey.value
    const id = shared ? `${SHARED_PREFIX}${key}` : `${uid.value}:${key}`
    if (force) { delete promises[id] }
    const seq = ++fetchSeq
    // A response for an unmounted island, or for props it no longer has, is dropped. The props watcher fetches again.
    const isCurrent = () => !unmounted && seq === fetchSeq && islandKey.value === key
    let pending: Promise<NuxtIslandResponse>
    if (promises[id]) {
      pending = promises[id]
    } else {
      pending = _fetchComponent(force, () => promises[id] === pending).finally(() => {
        if (!shared && promises[id] === pending) { delete promises[id] }
      })
      promises[id] = pending
    }
    return guard(async () => {
      const res = await pending
      if (!isCurrent()) { return }
      error.value = null
      try {
        await options.apply(res)
      } catch (error) {
        // The next load in the browser then asks the server again.
        // Another instance may have stored a newer response there, but instances share one on the server.
        const entry = nuxtApp.payload.data[key]
        if (import.meta.server || (entry?.html === res.html && entry?.nonce === res.nonce)) { delete nuxtApp.payload.data[key] }
        throw error
      }
      if (!isCurrent()) { return }
      if (res.head) {
        if (shared) {
          const pushed = (nuxtApp as Record<string, any>)[SSR_HEAD_KEYS] ||= new Set<string>()
          if (!pushed.has(key)) {
            pushed.add(key)
            activeHead = head.push(res.head, remoteHeadOptions())
          }
        } else if (activeHead && activeHeadPriority === remoteHeadOptions()?.tagPriority) {
          activeHead.patch(res.head)
        } else {
          // An entry keeps the priority it was pushed with, so a new one replaces it when that changes.
          activeHead?.dispose()
          activeHead = head.push(res.head, remoteHeadOptions())
        }
        activeHeadTrustedSource = trustedSource()
        activeHeadPriority = remoteHeadOptions()?.tagPriority
      }
    }, isCurrent)
  }

  if (import.meta.hot) {
    const hmrEvent = `nuxt-server-component:${props.name}`
    const onHmrUpdate = () => { fetchComponent(true) }
    import.meta.hot.on(hmrEvent, onHmrUpdate)
    onBeforeUnmount(() => { import.meta.hot?.off(hmrEvent, onHmrUpdate) })
  }

  let propsTimer: ReturnType<typeof setTimeout> | undefined
  onBeforeUnmount(() => { clearTimeout(propsTimer) })
  if (import.meta.client) {
    watch(props, () => {
      removeUngrantedHead()
      clearTimeout(propsTimer)
      propsTimer = setTimeout(() => fetchComponent(), 100)
    }, { deep: true })
  }

  // Restore head entries from SSR payload during hydration
  if (import.meta.client && instance.vnode.el) {
    const headData = toRaw(nuxtApp.payload.data[islandKey.value])?.head
    if (headData) {
      activeHead = head.push(headData, remoteHeadOptions())
      activeHeadTrustedSource = trustedSource()
      activeHeadPriority = remoteHeadOptions()?.tagPriority
    }
  }

  function isGuarded (): boolean {
    return !!(options.readRemoteResponse && remoteComponentIslands && props.source)
  }

  function trustedSource (): string | undefined {
    return remoteComponentIslands && isGuarded() && props.dangerouslyLoadClientComponents ? props.source : undefined
  }

  // A low priority keeps the host's own tags when a filtered remote head duplicates them.
  function remoteHeadOptions () {
    return remoteComponentIslands && isGuarded() && !props.dangerouslyLoadClientComponents ? { tagPriority: 'low' } as const : undefined
  }

  async function load (hydrate?: () => unknown): Promise<void> {
    if (import.meta.client && !instance.vnode.el && props.lazy) {
      fetchComponent()
    } else if (import.meta.server || !instance.vnode.el || !nuxtApp.payload.serverRendered) {
      await fetchComponent()
    } else if (hydrate) {
      await guard(hydrate)
    }
  }

  return { uid, error, islandKey, fetchComponent, load }
}
