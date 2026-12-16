import type { ComputedRef, Ref } from 'vue'
import { computed, getCurrentInstance, onBeforeUnmount, ref, toRaw, watch } from 'vue'
import { debounce } from 'perfect-debounce'
import type { ActiveHeadEntry, SerializableHead } from '@unhead/vue'
import { joinURL } from 'ufo'

import type { NuxtIslandResponse } from '../types'
import { useNuxtApp } from '../nuxt'
import { createError } from '../composables/error'
import { prerenderRoutes, useRequestFetch } from '../composables/ssr'
import { injectHead } from '../composables/head'
import { ISLAND_NAME_RE, getIslandHash, serializeIslandProps } from '../island-hash'
import { renderDiagnostics } from '../diagnostics/render'

import { remoteComponentIslands } from '#build/nuxt.config.mjs'
import { $fetch } from '#build/fetch'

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
   * Makes instances with the same island key share one fetch, and so one response,
   * during a server render.
   */
  shareServerFetch?: boolean
  /**
   * Guards the fetch of a remote island against a hostile server: redirects are refused,
   * the response is bounded in time, its prerender hints are ignored and this reads its body,
   * bounding its size and filtering its head.
   *
   * @remarks The head is kept whole when the island sets `dangerouslyLoadClientComponents`.
   */
  readRemoteResponse?: (response: Response, name: string, trustHead: boolean) => Promise<NuxtIslandResponse | undefined>
}

export interface IslandFetch {
  uid: Ref<string>
  error: Ref<unknown>
  islandKey: ComputedRef<string>
  fetchComponent: (force?: boolean) => Promise<void>
  load: (hydrate?: () => unknown) => Promise<void>
}

const PROMISES_KEY = '_islandPromises'
const SHARED_PREFIX = 'shared:'
const REMOTE_TIMEOUT_MS = 10_000
// Island hashes have no `_`, so the suffix cannot collide with another key.
const TRUSTED_KEY_SUFFIX = '_trusted'

let id = 1
const getId = import.meta.client ? () => (id++).toString() : crypto.randomUUID.bind(crypto)

export function useIslandFetch (options: IslandFetchOptions): IslandFetch {
  const { props, emit } = options
  const nuxtApp = useNuxtApp()
  const instance = getCurrentInstance()!
  const head = injectHead()
  const islandFetch = import.meta.server ? useRequestFetch() : $fetch
  const uid = ref<string>(options.uid || getId())
  const error = ref<unknown>(null)
  const serializedProps = computed(() => serializeIslandProps(props.props))
  const hashId = computed(() => getIslandHash({ name: props.name, props: serializedProps.value, context: props.context, source: props.source }))
  // A trusted remote response keeps its whole head and its chunks, so an untrusted instance
  // must not share it, through the payload or a shared server fetch.
  const islandKey = computed(() => `${props.name}_${hashId.value}${isGuarded() && props.dangerouslyLoadClientComponents ? TRUSTED_KEY_SUFFIX : ''}`)

  let activeHead: ActiveHeadEntry<SerializableHead> | undefined
  onBeforeUnmount(() => { activeHead?.dispose() })

  function setPayload (key: string, result: NuxtIslandResponse) {
    const { revive, data } = options.toPayload(result)
    nuxtApp.payload.data[key] = {
      __nuxt_island: {
        key,
        ...(import.meta.server && import.meta.prerender)
          ? {}
          : { params: { ...props.context, props: props.props ? serializedProps.value : undefined } },
        // A remote island's key includes its `source`, so this app cannot serve that key.
        ...remoteComponentIslands && props.source ? { remote: true } : {},
        result: revive,
      },
      ...data,
    }
  }

  async function _fetchComponent (force: boolean): Promise<NuxtIslandResponse> {
    const name = props.name
    if (typeof name !== 'string' || !ISLAND_NAME_RE.test(name)) {
      throw createError({ status: 400, statusText: 'Invalid island component name' })
    }

    const key = islandKey.value

    let entry = nuxtApp.payload.data[key]
    // A prefetch the payload reviver left here is reused while in flight, unless it fails.
    // Any other is dropped, so that the reviver gives up on a key it no longer holds.
    if (entry instanceof Promise) {
      if (force || !(entry as { fetching?: boolean }).fetching) {
        delete nuxtApp.payload.data[key]
        entry = undefined
      } else {
        entry = await entry.catch(() => undefined)
      }
    }
    if (!force && entry?.html) { return entry }

    // The serving app computes the hash without `source`, which it does not know;
    // only the payload key includes it.
    const requestKey = props.source ? `${name}_${getIslandHash({ name, props: serializedProps.value, context: props.context })}` : key
    const url = remoteComponentIslands && props.source ? joinURL(props.source, `/__nuxt_island/${requestKey}.json`) : `/__nuxt_island/${requestKey}.json`
    const guarded = isGuarded()
    if (import.meta.server && import.meta.prerender && !guarded) {
      nuxtApp.runWithContext(() => prerenderRoutes(url))
    }
    // $fetch handles `app.baseURL` for relative URLs
    const r = await islandFetch.raw<NuxtIslandResponse>(url, {
      // custom island sources should not be resolved against `app.baseURL` (#23093)
      ...(props.source ? { baseURL: '' } : {}),
      query: {
        ...props.context,
        props: props.props ? serializedProps.value : undefined,
      },
      // A guarded body is read as a stream, so that reading it can stop at the size cap.
      ...remoteComponentIslands && guarded ? { redirect: 'manual', timeout: REMOTE_TIMEOUT_MS, retry: 0, responseType: 'stream' } as const : { responseType: 'json' } as const,
      ignoreResponseError: true,
    })
    // The build constant drops this branch from builds without remote islands,
    // where the caller passes no reader either.
    if (remoteComponentIslands && guarded) {
      r._data = await options.readRemoteResponse!(r, props.name, !!props.dangerouslyLoadClientComponents)
    } else if (import.meta.server && import.meta.prerender) {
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
      const result = r._data!
      setPayload(key, result)
      return result
    } catch (e: any) {
      if (r.status !== 200) {
        throw renderDiagnostics.NUXT_E4012({ name: props.name, status: r.status, detail: e.message, cause: e })
      }
      throw e
    }
  }

  async function guard (fn: () => unknown): Promise<void> {
    try {
      await fn()
    } catch (e) {
      error.value = e
      emit('error', e)
    }
  }

  function fetchComponent (force = false): Promise<void> {
    const promises = nuxtApp[PROMISES_KEY] ||= {}
    // A shared server fetch stays cached for the whole render,
    // as the payload keeps no HTML to reuse.
    const shared = import.meta.server && !!options.shareServerFetch
    const id = shared ? `${SHARED_PREFIX}${islandKey.value}` : uid.value
    if (shared && force) { delete promises[id] }
    const pending: Promise<NuxtIslandResponse> = promises[id] ||= _fetchComponent(force).finally(() => {
      if (!shared) { delete promises[id] }
    })
    return guard(async () => {
      const res = await pending
      error.value = null
      await options.apply(res)
      if (res.head) {
        if (activeHead) {
          activeHead.patch(res.head)
        } else {
          activeHead = head.push(res.head, remoteHeadOptions())
        }
      }
    })
  }

  if (import.meta.hot) {
    import.meta.hot.on(`nuxt-server-component:${props.name}`, () => {
      fetchComponent(true)
    })
  }

  if (import.meta.client) {
    watch(props, debounce(() => fetchComponent(), 100), { deep: true })
  }

  // Restore head entries from SSR payload during hydration
  if (import.meta.client && instance.vnode.el) {
    const headData = toRaw(nuxtApp.payload.data[islandKey.value])?.head
    if (headData) {
      activeHead = head.push(headData, remoteHeadOptions())
    }
  }

  function isGuarded (): boolean {
    return !!(options.readRemoteResponse && remoteComponentIslands && props.source)
  }

  // A low priority keeps the host's own tags when a filtered remote head duplicates them.
  function remoteHeadOptions () {
    return isGuarded() && !props.dangerouslyLoadClientComponents ? { tagPriority: 'low' } as const : undefined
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
