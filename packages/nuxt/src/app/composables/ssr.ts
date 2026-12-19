import { computed, customRef, getCurrentInstance, ref } from 'vue'
import type { TypedFetch } from '../types/fetch'
import type { NuxtRequestEvent } from '@nuxt/schema'
import type { $Fetch as OFetch } from 'ofetch'
import { $fetch } from '#build/fetch'

import type { NuxtApp } from '../nuxt'
import { useNuxtApp } from '../nuxt'
import { toArray } from '../utils'
import { appDiagnostics } from '../diagnostics/core'
import { useHead } from './head'

/** The request event in the shape the configured `server.builder` provides (`H3Event` under `@nuxt/nitro-server`). */
export type { NuxtRequestEvent } from '@nuxt/schema'

/** @since 3.0.0 */
export function useRequestEvent (nuxtApp?: NuxtApp): NuxtRequestEvent | undefined {
  if (import.meta.client) { return }
  nuxtApp ||= useNuxtApp()
  return nuxtApp.ssrContext?.event
}

/**
 * Returns the Content Security Policy nonce generated for the current SSR request,
 * or reads it from `<meta property="csp-nonce">` on the client.
 * Returns `undefined` when CSP nonces are disabled, on prerendered pages, or on cached routes.
 * @since 5.0.0
 */
export function useCspNonce (nuxtApp?: NuxtApp): string | undefined {
  if (import.meta.client) {
    const meta = typeof document !== 'undefined'
      ? document.querySelector<HTMLMetaElement>('meta[property="csp-nonce"]')
      : null
    return meta?.nonce || meta?.getAttribute('nonce') || undefined
  }
  nuxtApp ||= useNuxtApp()
  return nuxtApp.ssrContext?.['~cspNonce']
}

/**
 * @since 3.0.0
 * @deprecated Use useRequestEvent().req.headers
 */
export function useRequestHeaders<K extends string = string> (include: K[]): { [key in Lowercase<K>]?: string }
export function useRequestHeaders (): Readonly<Record<string, string>>
export function useRequestHeaders (include?: any[]): Readonly<Record<string, string>> {
  if (import.meta.client) { return {} }
  const event = useRequestEvent()
  if (!event) { return {} }
  if (!include) { return Object.fromEntries(event.req.headers.entries()) }
  const headers = Object.create(null)
  for (const _key of include) {
    const key = _key.toLowerCase()
    const header = event.req.headers.get(key)
    if (header) {
      headers[key] = header
    }
  }
  return headers
}

/** @since 3.9.0 */
export function useRequestHeader (header: string): string | null | undefined {
  if (import.meta.client) { return undefined }
  const event = useRequestEvent()
  return event ? event.req.headers.get(header) : undefined
}

// hop-by-hop headers, and headers describing the page request's body or the response it accepts
const UNFORWARDED_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'connection',
  'content-length',
  'content-md5',
  'content-type',
  'expect',
  'host',
  'if-match',
  'if-modified-since',
  'if-none-match',
  'if-range',
  'if-unmodified-since',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'range',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

// the builder's `fetch` takes the parent request as an internal third argument, so the request it
// dispatches inherits its `runtime`, `waitUntil` and `ip` as well as the context it is given
type InProcessFetch = (request: unknown, options: unknown, parent: { req: Request, context: Record<string, unknown> }) => Promise<Response>

const requestFetchers = new WeakMap<NuxtRequestEvent, TypedFetch>()

function createRequestFetch (event: NuxtRequestEvent): TypedFetch {
  const base = $fetch as unknown as OFetch
  // the wrapper is installed as the underlying `fetch` rather than as an `onRequest` hook or
  // default headers, so that neither user-provided hooks nor absolute URLs can bypass the check
  return base.create({}, {
    fetch (request, options) {
      if (typeof request === 'string' && request[0] === '/') {
        const headers = new Headers(options?.headers)
        for (const [name, value] of event.req.headers) {
          if (!UNFORWARDED_HEADERS.has(name) && !headers.has(name)) {
            headers.set(name, value)
          }
        }
        options = { ...options, headers }
      }
      const renderingError = (event.context as { nuxt?: { '~rendering-error'?: boolean } }).nuxt?.['~rendering-error']
      return (base.native as unknown as InProcessFetch)(request, options, {
        req: event.req,
        context: { ...event.context, nuxt: renderingError ? { '~rendering-error': true } : undefined },
      })
    },
  }) as unknown as TypedFetch
}

/** @since 3.2.0 */
export function useRequestFetch (): TypedFetch {
  if (import.meta.client) { return $fetch as TypedFetch }
  const event = useRequestEvent()
  if (!event) { return $fetch as TypedFetch }
  let fetcher = requestFetchers.get(event)
  if (!fetcher) {
    fetcher = createRequestFetch(event)
    requestFetchers.set(event, fetcher)
  }
  return fetcher
}

/** @since 3.0.0 */
export function setResponseStatus (event: NuxtRequestEvent, code?: number, message?: string): void {
  if (import.meta.client) { return }
  event.res.status = code
  event.res.statusText = message
}

/** @since 3.14.0 */
export function useResponseHeader (header: string): import('vue').WritableComputedRef<string | null | undefined> | import('vue').Ref<string | null | undefined> {
  if (import.meta.client) {
    if (import.meta.dev) {
      return computed({
        get: () => undefined,
        set: () => appDiagnostics.NUXT_E1010(),
      })
    }
    return ref()
  }

  const event = useRequestEvent()!

  return customRef((track, trigger) => ({
    get () {
      track()
      return event.res.headers.get(header)
    },
    set (newValue) {
      if (!newValue) {
        event.res.headers.delete(header)
      } else {
        event.res.headers.set(header, newValue)
      }
      trigger()
    },
  }))
}

/** @since 3.8.0 */
export function prerenderRoutes (path: string | string[]): void {
  if (!import.meta.server || !import.meta.prerender) { return }

  const context = useRequestEvent()?.context
  if (!context) { return }

  const nuxt = context.nuxt ||= {}
  nuxt.prerenderRoutes ||= []
  nuxt.prerenderRoutes.push(...toArray(path))
}

const PREHYDRATE_ATTR_KEY = 'data-prehydrate-id'

/**
 * `onPrehydrate` is a composable lifecycle hook that allows you to run a callback on the client immediately before
 * Nuxt hydrates the page. This is an advanced feature.
 *
 * The callback will be stringified and inlined in the HTML so it should not have any external
 * dependencies (such as auto-imports) or refer to variables defined outside the callback.
 *
 * The callback will run before Nuxt runtime initializes so it should not rely on the Nuxt or Vue context.
 * @since 3.12.0
 */
export function onPrehydrate (callback: (el: HTMLElement) => void): string | undefined
export function onPrehydrate (callback: string | ((el: HTMLElement) => void), key?: string): undefined | string {
  if (import.meta.client) { return }

  if (typeof callback !== 'string') {
    throw appDiagnostics.NUXT_E1006()
  }

  const vm = getCurrentInstance()
  if (import.meta.dev && !vm && key) {
    appDiagnostics.NUXT_E1013()
  }
  if (vm && key) {
    vm.attrs[PREHYDRATE_ATTR_KEY] ||= ''
    key = ':' + key + ':'
    if (!(vm.attrs[PREHYDRATE_ATTR_KEY] as string).includes(key)) {
      vm.attrs[PREHYDRATE_ATTR_KEY] += key
    }
  }
  const code = vm && key
    ? `document.querySelectorAll('[${PREHYDRATE_ATTR_KEY}*=${JSON.stringify(key)}]').forEach` + callback
    : (callback + '()')

  useHead({
    script: [{
      key: vm && key ? key : undefined,
      tagPosition: 'bodyClose',
      tagPriority: 'critical',
      innerHTML: code,
    }],
  })

  return vm && key ? vm.attrs[PREHYDRATE_ATTR_KEY] as string : undefined
}
