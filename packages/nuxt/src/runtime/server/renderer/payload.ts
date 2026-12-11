import devalue from '@nuxt/devalue'
import { stringify, uneval } from 'devalue'
import { isReactive, isShallow, reactive, shallowReactive, toRaw } from 'vue'
import type { Script } from '@unhead/vue'

import type { NuxtPayload, NuxtSSRContext } from '#app/types'
import { buildId } from '#internal/nuxt/paths'
import { rendererDiagnostics } from './diagnostics'
import type { CachedResponse, RendererEvent, RendererRouteRules } from './runtime'

import { NUXT_JSON_PAYLOADS, NUXT_NO_SSR, appId, multiApp } from 'nuxt/internal/renderer-config'

export function renderPayloadResponse (ssrContext: NuxtSSRContext, event: RendererEvent): CachedResponse {
  return {
    body: NUXT_JSON_PAYLOADS
      ? encodeForwardSlashes(stringify(sortContainers(splitPayload(ssrContext).payload), ssrContext['~payloadReducers']))
      : `export default ${devalue(splitPayload(ssrContext).payload)}`,
    statusCode: event.res.status,
    statusMessage: event.res.statusText,
    headers: {
      'content-type': NUXT_JSON_PAYLOADS ? 'application/json;charset=utf-8' : 'text/javascript;charset=utf-8',
      'x-powered-by': 'Nuxt',
    },
  }
}

export function renderPayloadJsonScript (opts: { ssrContext: NuxtSSRContext, data?: any, src?: string }): Script[] {
  const contents = opts.data ? encodeForwardSlashes(stringify(sortContainers(omitEmptyContainers(opts.data)), opts.ssrContext['~payloadReducers'])) : ''
  if (import.meta.dev) {
    warnOnLargePayload(opts.ssrContext, opts.data, contents.length)
  }
  const payload: Script = {
    'type': 'application/json',
    'innerHTML': contents,
    'data-nuxt-data': appId,
    'data-ssr': !(NUXT_NO_SSR || opts.ssrContext.noSSR),
  }
  if (!multiApp) {
    payload.id = '__NUXT_DATA__'
  }
  if (opts.src) {
    payload['data-src'] = opts.src
  }
  const config = uneval(opts.ssrContext.config)
  return [
    payload,
    {
      innerHTML: multiApp
        ? `window.__NUXT__=window.__NUXT__||{};window.__NUXT__[${JSON.stringify(appId)}]={config:${config}}`
        : `window.__NUXT__={};window.__NUXT__.config=${config}`,
    },
  ]
}

const PAYLOAD_CONTAINERS = ['data', 'state', 'once', '_errors'] as const

/** The client creates these containers itself, so empty ones are left out of the document. */
function omitEmptyContainers (data: Record<string, unknown>): Record<string, unknown> {
  let result = data
  for (const key of PAYLOAD_CONTAINERS) {
    const value = data[key]
    if (value && typeof value === 'object' && (value instanceof Set ? value.size === 0 : Object.keys(value).length === 0)) {
      if (result === data) { result = { ...data } }
      delete result[key]
    }
  }
  return result
}

/** Keys are added in the order async work settles, so they are sorted to keep the output stable. */
function sortContainers (data: Record<string, unknown>): Record<string, unknown> {
  const result = { ...data }
  for (const key of PAYLOAD_CONTAINERS) {
    const value = data[key]
    if (value instanceof Set) {
      result[key] = new Set([...value].sort())
    } else if (value && typeof value === 'object') {
      result[key] = withSortedKeys(value)
    }
  }
  return result
}

function withSortedKeys (container: object): object {
  const raw = toRaw(container) as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(raw).sort()) {
    sorted[key] = raw[key]
  }
  if (!isReactive(container)) { return sorted }
  return isShallow(container) ? shallowReactive(sorted) : reactive(sorted)
}

/**
 * Encode forward slashes as unicode escape sequences to prevent
 * Google from treating them as internal links and trying to crawl them.
 * @see https://github.com/nuxt/nuxt/issues/24175
 */
function encodeForwardSlashes (str: string): string {
  return str.replaceAll('/', '\\u002F')
}

/**
 * Escape a string for safe interpolation inside a double-quoted JavaScript string literal.
 * Prevents XSS when user-controlled URLs are embedded in inline `<script>` tags.
 */
function escapeJsString (str: string): string {
  return str
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\n', '\\n')
    .replaceAll('\r', '\\r')
    .replaceAll('/', '\\u002F')
    .replaceAll('<', '\\u003C')
}

export function renderPayloadScript (opts: { ssrContext: NuxtSSRContext, routeOptions: RendererRouteRules, data?: any, src?: string }): Script[] {
  opts.data.config = opts.ssrContext.config
  const nuxtData = devalue(opts.data)
  if (opts.src) {
    // Escape the URL to prevent XSS when interpolated into a JS string literal
    const escapedSrc = escapeJsString(opts.src!)
    const singleAppPayload = `import p from "${escapedSrc}";window.__NUXT__={...p,...(${nuxtData})}`
    const multiAppPayload = `import p from "${escapedSrc}";window.__NUXT__=window.__NUXT__||{};window.__NUXT__[${JSON.stringify(appId)}]={...p,...(${nuxtData})}`
    return [
      {
        type: 'module',
        innerHTML: multiApp ? multiAppPayload : singleAppPayload,
      },
    ]
  }
  const singleAppPayload = `window.__NUXT__=${nuxtData}`
  const multiAppPayload = `window.__NUXT__=window.__NUXT__||{};window.__NUXT__[${JSON.stringify(appId)}]=${nuxtData}`
  return [
    {
      innerHTML: multiApp ? multiAppPayload : singleAppPayload,
    },
  ]
}

const PAYLOAD_SIZE_WARNING_BYTES = 100 * 1024
const PAYLOAD_WARNING_CACHE_SIZE = 100
const warnedPayloadURLs = new Set<string>()

function formatPayloadSize (bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} kB`
}

export function getPayloadKeySizes (data: NuxtPayload['data'] | undefined, reducers: NuxtSSRContext['~payloadReducers']): Array<[string, number]> {
  const sizes: Array<[string, number]> = []
  for (const key in data) {
    try {
      sizes.push([key, stringify(data[key], reducers).length])
    } catch {
      // ignore entries that cannot be stringified on their own
    }
  }
  return sizes.sort((a, b) => b[1] - a[1])
}

function warnOnLargePayload (ssrContext: NuxtSSRContext, data: Partial<NuxtPayload> | undefined, size: number) {
  if (size <= PAYLOAD_SIZE_WARNING_BYTES || warnedPayloadURLs.has(ssrContext.url)) {
    return
  }
  if (warnedPayloadURLs.size >= PAYLOAD_WARNING_CACHE_SIZE) {
    warnedPayloadURLs.delete(warnedPayloadURLs.values().next().value!)
  }
  warnedPayloadURLs.add(ssrContext.url)
  const keys = getPayloadKeySizes(data?.data, ssrContext['~payloadReducers'])
    .slice(0, 5)
    .map(([key, keySize]) => `\`${key}\` (${formatPayloadSize(keySize)})`)
    .join('\n  - ')
  rendererDiagnostics.NUXT_E8006({ path: ssrContext.url, size: formatPayloadSize(size), keys: keys || undefined })
}

interface SplitPayload {
  initial: Omit<NuxtPayload, 'data' | 'prefetchLinks'>
  payload: {
    data?: NuxtPayload['data']
    prerenderedAt?: NuxtPayload['prerenderedAt']
    prefetchLinks?: NuxtPayload['prefetchLinks']
    buildId?: NuxtPayload['buildId']
  }
}

export function splitPayload (ssrContext: NuxtSSRContext): SplitPayload {
  const { data, prerenderedAt, prefetchLinks, ...initial } = ssrContext.payload
  const payload: SplitPayload['payload'] = { data, prerenderedAt, buildId }
  if (prefetchLinks?.length) {
    payload.prefetchLinks = prefetchLinks
  }
  return {
    initial: { ...initial, prerenderedAt },
    payload,
  }
}
