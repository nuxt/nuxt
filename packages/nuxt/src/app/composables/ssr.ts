import { setResponseStatus as _setResponseStatus, getRequestHeaders, getResponseHeader, removeResponseHeader, setResponseHeader } from '@nuxt/nitro-server/h3'
import { computed, customRef, getCurrentInstance, ref } from 'vue'
import type { TypedFetch } from '../types/fetch'
import type { NuxtRequestEvent, RequestEvent } from '@nuxt/schema'
import type { $Fetch as OFetch } from 'ofetch'
import { $fetch as _$fetch } from '#build/fetch'

import type { NuxtApp } from '../nuxt'
import { useNuxtApp } from '../nuxt'
import { toArray } from '../utils'
import { appDiagnostics } from '../diagnostics/core'
import { useHead } from './head'

const $fetch = _$fetch as TypedFetch

/** The request event in the shape the configured `server.builder` provides (`H3Event` under `@nuxt/nitro-server`). */
export type { NuxtRequestEvent } from '@nuxt/schema'

/** @since 3.0.0 */
export function useRequestEvent (nuxtApp?: NuxtApp): NuxtRequestEvent | undefined {
  if (import.meta.client) { return }
  nuxtApp ||= useNuxtApp()
  return nuxtApp.ssrContext?.event
}

/**
 * `event` as a web-standard request event (as `@nuxt/vite-server` provides), or `undefined` for an h3 event.
 * @internal
 */
export function asWebRequestEvent (event: NuxtRequestEvent): RequestEvent | undefined {
  return 'node' in event ? undefined : event as unknown as RequestEvent
}

/** @since 3.0.0 */
export function useRequestHeaders<K extends string = string> (include: K[]): { [key in Lowercase<K>]?: string }
export function useRequestHeaders (): Readonly<Record<string, string>>
export function useRequestHeaders (include?: any[]): Readonly<Record<string, string | undefined>> {
  if (import.meta.client) { return {} }
  const event = useRequestEvent()
  const _headers = event ? readRequestHeaders(event) : {}
  if (!include || !event) { return _headers }
  const headers = Object.create(null)
  for (const _key of include) {
    const key = _key.toLowerCase()
    const header = _headers[key]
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
  return event ? readRequestHeaders(event)[header.toLowerCase()] : undefined
}

function readRequestHeaders (event: NuxtRequestEvent): Record<string, string | undefined> {
  const webEvent = asWebRequestEvent(event)
  return webEvent ? Object.fromEntries(webEvent.req.headers) : getRequestHeaders(event)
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

function forwardRequestHeaders (event: NuxtRequestEvent, request: unknown, options?: RequestInit): RequestInit {
  const isLocal = typeof request === 'string' && request[0] === '/'
  const headers = new Headers(options?.headers)
  // a web-standard request event (`@nuxt/vite-server`) carries its headers on `req`
  for (const [name, value] of event.headers || (event as unknown as { req: Request }).req.headers) {
    if ((!UNFORWARDED_HEADERS.has(name) || (name === 'host' && isLocal)) && !headers.has(name)) {
      headers.set(name, value)
    }
  }
  const context = (options as { context?: unknown } | undefined)?.context || event.context
  return { ...options, headers, context } as RequestInit
}

/**
 * Fetch `request` in-process with the headers and context of `event`.
 * @internal
 */
export function fetchWithRequestHeaders (event: NuxtRequestEvent, request: string): Promise<Response> {
  return ($fetch as unknown as OFetch).native(request, forwardRequestHeaders(event, request))
}

// the builder's `fetch` takes the parent request as an internal third argument, so the request it
// dispatches inherits its `runtime`, `waitUntil` and `ip` as well as the context it is given
type InProcessFetch = (request: unknown, options: unknown, parent: { req: Request, context: Record<string, unknown> }) => Promise<Response>

const requestFetchers = new WeakMap<NuxtRequestEvent, TypedFetch>()

function createRequestFetch (event: NuxtRequestEvent): TypedFetch {
  const base = $fetch as unknown as OFetch
  return base.create({}, {
    fetch: (request, options) => {
      const init = forwardRequestHeaders(event, request, options)
      const context = (init as { context?: Record<string, unknown> }).context
      const renderingError = (event.context as { nuxt?: { '~rendering-error'?: boolean } }).nuxt?.['~rendering-error']
      return (base.native as unknown as InProcessFetch)(request, init, {
        req: (event as unknown as { req: Request }).req,
        context: { ...context, nuxt: renderingError ? { '~rendering-error': true } : undefined },
      })
    },
  }) as unknown as TypedFetch
}

/** @since 3.2.0 */
export function useRequestFetch (): TypedFetch {
  if (import.meta.client) {
    return $fetch
  }
  const event = useRequestEvent()
  if (!event) {
    return $fetch
  }
  let fetcher = requestFetchers.get(event)
  if (!fetcher) {
    fetcher = createRequestFetch(event)
    requestFetchers.set(event, fetcher)
  }
  return fetcher
}

/** @since 3.0.0 */
export function setResponseStatus (event: NuxtRequestEvent, code?: number, message?: string): void
/** @deprecated Pass `event` as first option. */
export function setResponseStatus (code: number, message?: string): void
export function setResponseStatus (arg1: NuxtRequestEvent | number | undefined, arg2?: number | string, arg3?: string): void {
  if (import.meta.client) { return }
  if (arg1 && typeof arg1 !== 'number') {
    return writeResponseStatus(arg1, arg2 as number | undefined, arg3)
  }
  const event = useRequestEvent()
  if (event) {
    return writeResponseStatus(event, arg1, arg2 as string | undefined)
  }
}

function writeResponseStatus (event: NuxtRequestEvent, code?: number, message?: string): void {
  const webEvent = asWebRequestEvent(event)
  if (!webEvent) {
    return _setResponseStatus(event, code, message)
  }
  webEvent.res.status = code
  webEvent.res.statusText = message
}

/** @since 3.14.0 */
export function useResponseHeader (header: string): import('vue').WritableComputedRef<string | number | string[] | undefined> | import('vue').Ref<string | number | string[] | undefined> {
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
  const webEvent = asWebRequestEvent(event)

  if (webEvent) {
    const headers = webEvent.res.headers
    return customRef((track, trigger) => ({
      get () {
        track()
        return headers.get(header) ?? undefined
      },
      set (newValue) {
        headers.delete(header)
        if (newValue) {
          for (const value of toArray(newValue)) {
            headers.append(header, String(value))
          }
        }
        trigger()
      },
    }))
  }

  return customRef((track, trigger) => ({
    get () {
      track()
      return getResponseHeader(event, header)
    },
    set (newValue) {
      if (!newValue) {
        removeResponseHeader(event, header)
      } else {
        setResponseHeader(event, header, newValue)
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
