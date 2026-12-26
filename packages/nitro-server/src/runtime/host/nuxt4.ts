/**
 * What the server runtime of this builder needs from the Nuxt version it is built for,
 * implemented for Nuxt 4. Resolved as `#internal/nuxt/host`.
 */
import type { RendererContext } from 'vue-bundle-renderer/runtime'
import type { LogObject } from 'consola'
import { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'srvx'
import { normalizeViteManifest } from 'vue-bundle-renderer'
import { withoutBase } from 'ufo'
import type { QueryObject } from 'ufo'
import { mergeHeaders } from 'nuxt/internal/renderer/headers'
import { getRequestState } from 'nuxt/internal/renderer/runtime'
import type { NuxtRendererOptions, RendererEvent } from 'nuxt/internal/renderer/runtime'
import { createRuntimeConfig as createCoreRuntimeConfig } from 'nuxt/internal/runtime-config'
import { createIslandRenderState, getIslandRenderStateResponse } from 'nuxt/internal/renderer/island-render-state'
import type { RuntimeConfigSchemaObject } from '@nuxt/schema/internal'
import type { IslandRenderState, NuxtPayload, NuxtSSRContext, SerializedErrorCause } from '#app/types'

import { withBaseURL } from '../utils/base'

export const NUXT_ERROR_SIGNATURE = '__nuxt_error'

export const docsVersion = '4.x'

type SSRError = NonNullable<NuxtPayload['error']> & { url: string }

/** The error a handler assembles for the error page to render. */
export type SSRErrorInput = {
  -readonly [K in 'status' | 'statusText' | 'message' | 'stack' | 'fatal']?: SSRError[K]
} & { url?: string, data?: unknown }

/** A response as the Nuxt 4 app queues it on `ssrContext['~renderResponse']`. */
export interface RenderedResponse {
  body?: unknown
  statusCode?: number
  statusMessage?: string
  headers?: Record<string, string>
}

export interface PageRenderer {
  fetch: (event: RendererEvent) => Promise<Response>
}

/** The query the renderer reads the error to render from, on `/__nuxt_error`. */
export function errorPageQuery (error: SSRErrorInput, cause?: SerializedErrorCause): QueryObject {
  const url = new URL(error.url || '/', 'http://localhost')
  return {
    ...error,
    url: withoutBase(url.pathname, withBaseURL('/')) + url.search + url.hash,
    data: encodeErrorData(error.data),
    ...(cause !== undefined && { cause: JSON.stringify(cause) }),
  }
}

function encodeErrorData (data: unknown): string | undefined {
  if (data === undefined || typeof data === 'string') { return data }
  try {
    return JSON.stringify(data)
  } catch {
    return undefined
  }
}

/** The response the app queued on `ssrContext['~renderResponse']`. */
export function toRenderResponse (options: NuxtRendererOptions, rendered: RenderedResponse | Response): Response {
  if (rendered instanceof Response) {
    return rendered
  }
  return options.createResponse((rendered.body ?? null) as BodyInit | null, {
    status: rendered.statusCode,
    statusText: rendered.statusMessage,
    headers: rendered.headers,
  })
}

export function returnRenderResponse (options: NuxtRendererOptions, event: RendererEvent, response: Response): Response {
  const headers = mergeHeaders(new Headers(event.res.headers), response.headers)
  return options.createResponse(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

export function rethrowWithResponseHeaders (event: RendererEvent, error: unknown): never {
  const state = event.context.nuxt ||= {}
  state['~response-headers'] = event.res.headers
  throw error
}

export function patchDevClientCss (event: RendererEvent, rendererContext: RendererContext): void {
  const css = getRequestState(event)?.['~devClientCss']
  if (!css?.length) { return }

  const current = rendererContext.manifest
  const entry = current?.['@vite/client']
  if (!entry) { return }

  rendererContext.updateManifest(normalizeViteManifest({ ...current, '@vite/client': { ...entry, css } }))
}

/**
 * The JSON error body sent with the legacy layer enabled, carrying the h3 v1 status keys a
 * Nuxt 4 app reads alongside the ones Nitro sets.
 */
export function toJSONErrorBody<T> (body: T): T {
  if (!body || typeof body !== 'object') {
    return body
  }
  const { status, statusText } = body as { status?: number, statusText?: string }
  return { ...body, statusCode: status, statusMessage: statusText }
}

/**
 * The route rules the renderer is given for a request. h3 removes a rule set to `false`,
 * and the Nuxt 4 renderer only opts out of rendering on an explicit `ssr: false`.
 */
export function withRouteRuleDefaults<T extends object> (rules: T): T & { ssr: boolean } {
  return { ssr: false, ...rules }
}

/**
 * Create `useRuntimeConfig` from the serialised runtime config. With `strictPaths`, only issues
 * with values at or below one of those paths stop the server, and the rest only warn.
 */
export const createRuntimeConfig: <T extends Record<string, any>>(config: T, schema: RuntimeConfigSchemaObject, strictPaths?: string[], skipEnvPaths?: string[], buildTimeValues?: Record<string, string>) => () => T = createCoreRuntimeConfig

/** Check the app config against its schemas, which Nuxt 4 does not support. */
export function checkAppConfig (_config: Record<string, unknown>, _schema: RuntimeConfigSchemaObject, _reported: Record<string, unknown>): void {}

/**
 * The request state of a request the base URL middleware dispatches again without the base URL.
 * It keeps the URL the request arrived with, which the app reads as its request URL.
 */
export function baseURLDispatchState (event: RendererEvent): RequestURLState {
  return { '~internal': true, '~requestURL': event.url.href }
}

interface RequestURLState {
  '~internal'?: boolean
  '~requestURL'?: string
}

/**
 * Render a page, keeping the headers of a render that fails for the error response.
 *
 * The app reads the request URL with the base URL included, while the renderer reads it
 * relative to the base.
 */
export function renderPage (renderer: PageRenderer, event: RendererEvent): Promise<Response> {
  const url = requestURL(event)
  if (url !== event.url.href) {
    event['~app'] = withRequestURL(event, new URL(url))
  }
  return renderer.fetch(event).catch(error => rethrowWithResponseHeaders(event, error))
}

/** The URL the request arrived with, in the canonical form h3 gives `event.url`. */
function requestURL (event: RendererEvent): string {
  const dispatched = (event.context as { nuxt?: RequestURLState }).nuxt?.['~requestURL']
  if (dispatched) {
    return dispatched
  }
  const url = event.req.url
  return url === event.url.href ? url : new H3Event({ url } as ServerRequest).url.href
}

function withRequestURL (event: RendererEvent, url: URL): NonNullable<RendererEvent['~app']> {
  const path = event.url.pathname + event.url.search
  return Object.create(event, {
    url: { value: url, writable: true, enumerable: true, configurable: true },
    path: { value: path, writable: true, configurable: true },
    // h3 creates the response on first read, on the object it is read from
    res: { value: event.res, enumerable: true, configurable: true },
  })
}

const VITE_NODE_ENTRY_RE = /[\\/]vite-node-entry\.(?:mjs|ts)(?:$|[?#])/

/** Whether the app has a payload reviver for `RegExp`, and so needs it written by a matching reducer. */
export const revivesRegExp: boolean = false

/** Whether a dev server log record belongs to the host runtime and should not be forwarded to the client. */
export function shouldIgnoreDevLog (caller: string | undefined, log: Pick<LogObject, 'type'>): boolean {
  // the vite-node entry logs its hmr summary, but consola re-reports throttled
  // records from the stack that flushes them, so match the record type as well
  return !!caller && VITE_NODE_ENTRY_RE.test(caller) && log.type === 'success'
}

export function attachIslandRenderState (ssrContext: NuxtSSRContext): IslandRenderState | undefined {
  const islands = createIslandRenderState()
  ssrContext.islands = islands
  return islands
}

interface LegacyIslandSlot {
  props: Array<unknown>
  scopeId?: string
  fallback?: string
}

interface LegacyIslandComponent {
  html: string
  props: unknown
  chunk: string
  slots?: Record<string, string>
  uid?: string
}

/** The slots and client components that `<Teleport>` islands record while they render. */
interface LegacyIslandContext {
  slots: Record<string, Omit<LegacyIslandSlot, 'fallback'>>
  components: Record<string, Omit<LegacyIslandComponent, 'html'>>
}

interface LegacyIslandResponse {
  slots?: Record<string, LegacyIslandSlot>
  components?: Record<string, LegacyIslandComponent>
}

/** The context of an island render. */
export function createIslandContext<T extends object> (context: T): T & LegacyIslandContext {
  return { ...context, slots: {}, components: {} }
}

/** The fields of an island response that depend on how the Nuxt version renders slots and client components. */
export function getIslandResponseFields (ssrContext: NuxtSSRContext, islands: IslandRenderState | undefined): ReturnType<typeof getIslandRenderStateResponse> & LegacyIslandResponse {
  const { slots = {}, components = {} } = (ssrContext.islandContext ?? {}) as Partial<LegacyIslandContext>
  return {
    components: getClientIslandResponse(ssrContext, components),
    slots: getSlotIslandResponse(ssrContext, slots),
    ...getIslandRenderStateResponse(islands),
  }
}

const SSR_ISLAND_TELEPORT_MARKER = /^uid=([^;]*);(slot|client)=(.*)$/
const SSR_CLIENT_SLOT_MARKER = /^island-slot=([^;]*);(.*)$/

function getSlotIslandResponse (ssrContext: NuxtSSRContext, slots: LegacyIslandContext['slots']): LegacyIslandResponse['slots'] {
  if (!Object.keys(slots).length) { return undefined }
  const response: LegacyIslandResponse['slots'] = {}
  for (const [name, slot] of Object.entries(slots)) {
    response[name] = {
      ...slot,
      fallback: ssrContext.teleports?.[`island-fallback=${name}`],
    }
  }
  return response
}

function getClientIslandResponse (ssrContext: NuxtSSRContext, components: LegacyIslandContext['components']): LegacyIslandResponse['components'] {
  if (!Object.keys(components).length) { return undefined }
  const teleports = ssrContext.teleports ?? {}

  const clientTeleports = new Map<string, string>()
  const slotTeleports = new Map<string, Record<string, string>>()
  for (const key in teleports) {
    const [, , kind, componentUid] = key.match(SSR_ISLAND_TELEPORT_MARKER) ?? []
    if (kind === 'client') {
      if (!clientTeleports.has(componentUid!)) { clientTeleports.set(componentUid!, teleports[key]!) }
      continue
    }
    const [, id, slot] = key.match(SSR_CLIENT_SLOT_MARKER) ?? []
    if (!slot) { continue }
    const slots = slotTeleports.get(id!) ?? {}
    slots[slot] = teleports[key]!
    slotTeleports.set(id!, slots)
  }

  const response: LegacyIslandResponse['components'] = {}
  for (const [clientUid, component] of Object.entries(components)) {
    response[clientUid] = {
      ...component,
      // when there's no teleport for the component UID, use the one keyed by island and component UID
      html: withoutTeleportAnchor(teleports[clientUid]) || withoutTeleportAnchor(clientTeleports.get(clientUid)),
      slots: slotTeleports.get(clientUid) ?? {},
    }
  }
  return response
}

/** Remove the teleport anchor to avoid hydration issues. */
function withoutTeleportAnchor (html: string | undefined): string {
  return html?.replaceAll('<!--teleport start anchor-->', '') || ''
}
