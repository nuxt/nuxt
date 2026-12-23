/**
 * Minimal server-compatible types for the parts of `nuxt/app` types that a server builder
 * needs.
 */
import type { SerializableHead } from '@unhead/vue'
import type { UseHeadInput, VueHeadClient } from '@unhead/vue/types'
import type { SSRHeadPayload } from '@unhead/vue/server'
import type { SSRContext, createRenderer } from 'vue-bundle-renderer/runtime'
import type { NuxtHookRegistry, NuxtRequestEvent, RuntimeConfig } from '@nuxt/schema'
import type { VNode } from 'vue'

export type { NuxtLinkOptions } from '@nuxt/schema'
export type { Serialize } from './types/serialize.js'
export type { AnyFetchPath, AnyHTTPMethod, DynamicParam, Endpoint, HTTPMethod, TypedFetchErrorBody, TypedFetchMethods, TypedFetchRequestBody, TypedFetchRequestHeaders, TypedFetchRequestQuery, TypedFetchRequires, TypedFetchResponseBody, TypedFetchResponseHeaders, ValidFetchInput, WildcardParam } from 'fetchdts'

type HookResult = Promise<void> | void

/** A log recorded during server rendering and replayed in the browser by `dev:ssr-logs`. */
export interface DevServerLog {
  level: number
  type: string
  tag: string
  args: any[]
  date: Date
  message?: string
  additional?: string | string[]
  [key: string]: unknown
}

export interface NuxtAppLiterals {
  [key: string]: string
}

export interface PluginMeta {
  name?: string
  enforce?: 'pre' | 'default' | 'post'
  /**
   * Await for other named plugins to finish before running this plugin.
   */
  dependsOn?: NuxtAppLiterals['pluginName'][]
  /**
   * This allows more granular control over plugin order and should only be used by advanced users.
   * It overrides the value of `enforce` and is used to sort plugins.
   */
  order?: number
}

type AppRenderedContext = { ssrContext: NuxtSSRContext | undefined, renderResult: null | Awaited<ReturnType<ReturnType<typeof createRenderer>['renderToString']>> }

/**
 * The runtime app hooks fired from the server runtime. The full
 * `RuntimeNuxtHooks` interface in `./nuxt.ts` extends this with the
 * client-side hooks, whose signatures need the DOM lib.
 */
export interface NuxtServerRuntimeHooks {
  'app:error': (err: any) => HookResult
  'app:rendered': (ctx: AppRenderedContext) => HookResult
}

/**
 * The part of the runtime Nuxt app addressable from the server runtime
 * (`ssrContext.nuxt`). The full `NuxtApp` in `./nuxt.ts` is assignable to
 * this shape; `hooks` is deliberately narrowed to the members the server
 * runtime calls, as hook registries over different hook maps are
 * not mutually assignable.
 */
export interface NuxtServerApp {
  hooks: Pick<NuxtHookRegistry<NuxtServerRuntimeHooks>, 'hook' | 'callHook'>
  payload: NuxtPayload
  ssrContext?: NuxtSSRContext
  [key: string]: unknown
  /** @internal */
  _cookieWriters?: Set<() => void>
}

/**
 * Type-only declaration of the `NuxtError` class in `./error.ts`, which
 * remains the canonical exported value (and the `NuxtError` type exported
 * from `nuxt/app` / `#app` and from `nuxt/server`).
 *
 * The members are declared here rather than inherited from h3's `HTTPError`,
 * but must stay structurally compatible with it: that is what h3 and Nitro read
 * off errors thrown during SSR.
 */
export interface NuxtError<DataT = unknown> extends Error {
  readonly __nuxt_error: true
  readonly fatal: boolean
  /** HTTP status code in range [100...599] */
  readonly status: number
  /** HTTP status text (reason phrase) */
  readonly statusText: string | undefined
  /** Additional HTTP headers to be sent with the error response. */
  readonly headers: Headers | undefined
  /** Additional data attached to the error JSON body under `data`. */
  readonly data: DataT | undefined
  /** Additional top-level properties to attach to the error JSON body. */
  readonly body: Record<string, unknown> | undefined
  /** Whether the error was not handled by the application. */
  readonly unhandled: boolean | undefined
  readonly cause: unknown
  /** @deprecated use `status` */
  readonly statusCode: number
  /** @deprecated use `statusText` */
  readonly statusMessage: string | undefined
  toJSON (): NuxtErrorJSON
}

/** JSON body serialized from a {@link NuxtError} when it is sent as an HTTP response. */
export type NuxtErrorJSON = {
  status: number
  statusText?: string
  message: string
  unhandled?: boolean
  data?: unknown
} & Record<string, unknown>

/**
 * Serialized form of an error's `cause` chain, attached to the error page
 * error in development. Error causes are serialized to their name, message,
 * stack and nested cause; primitive causes are passed through as-is, and any
 * other values are omitted.
 */
export type SerializedErrorCause = string | number | boolean | null | {
  name: string
  message: string
  stack?: string
  cause?: SerializedErrorCause
}

export interface NuxtPayload {
  path?: string
  serverRendered?: boolean
  prerenderedAt?: number
  data: Record<string, any>
  state: Record<string, any>
  once: Set<string>
  config?: Pick<RuntimeConfig, 'public' | 'app'>
  error?: NuxtError | undefined
  _errors: Record<string, NuxtError | undefined>
  /**
   * Forwarded `<link rel="preload">` / `<link rel="modulepreload">` hints from the destination route, populated when `experimental.prefetchPreloadTags` is enabled.
   * @internal
   */
  prefetchLinks?: Array<Record<string, string | boolean>>
  /**
   * The build that rendered an extracted `_payload.json`.
   * @internal
   */
  buildId?: string
  /**
   * Marker nonces of each islands v2 island in the HTML, by island key.
   * Hydration trusts no other nonces.
   * This stays in the inline payload, the only part always from the render of the HTML.
   *
   * @remarks `0` marks an island whose HTML holds no marker
   * @internal
   */
  islandNonces?: Record<string, { nonce: string, nonces?: string[] } | 0>
  [key: string]: unknown
}

export interface NuxtSSRContext extends SSRContext {
  url: string
  event: NuxtRequestEvent
  runtimeConfig: RuntimeConfig
  noSSR: boolean
  /** whether we are rendering an SSR error */
  error?: boolean
  nuxt: NuxtServerApp
  payload: Partial<NuxtPayload>
  head: VueHeadClient<UseHeadInput, SSRHeadPayload>
  /** This is used solely to render runtime config with SPA renderer. */
  config?: Pick<RuntimeConfig, 'public' | 'app'>
  teleports?: Record<string, string>
  islandContext?: NuxtIslandContext
  /** @internal */
  ['~renderResponse']?: Response
  /** @internal */
  ['~headersSent']?: boolean
  /** The pending async setup of the pages and layouts a streamed response holds its head for. @internal */
  ['~renderCheckpoints']?: Set<Promise<void>>
  /** The app markup as rendered chunks, wrapped in the app root tags. @internal */
  ['~htmlChunks']?: string[]
  /** @internal */
  ['~payloadReducers']: Record<string, (data: any) => any>
  /** Report an error that is kept out of the response to the server runtime. @internal */
  ['~captureError']?: (error: unknown) => void
  /** @internal */
  ['~sharedPrerenderCache']?: {
    get<T = unknown> (key: string): Promise<T> | undefined
    set<T> (key: string, value: Promise<T>): Promise<void>
  }
  /** @internal */
  ['~preloadManifest']?: boolean
  /** @internal */
  ['~lazyHydratedModules']?: Set<string>
  /** @internal */
  ['~neverHydratedModules']?: Set<string>
  /** Per-request CSP nonce generated for an uncached SSR render. @internal */
  ['~cspNonce']?: string
  /** @internal */
  ['~islandClientRuntime']?: boolean
  /** @internal */
  ['~renderIsland']?: (input: NuxtIslandRequestInput) => Promise<NuxtIslandResponse | { raw: Response }>
  /**
   * State of the islands v2 render in progress, set by the island handler.
   *
   * @internal
   */
  islands?: IslandRenderState
}

/**
 * Marker prefixes of one render, such as `i:c:NONCE`. Each render creates a random nonce.
 * A comment only counts as a marker when its prefix holds a nonce the client accepts.
 */
export interface MarkerSet {
  nonce: string
  component: string
  componentEnd: string
  teleport: string
  slot: string
  slotEnd: string
  slotCall: string
  slotCallEnd: string
}

export interface IslandRenderState {
  markers: MarkerSet
  /**
   * Nonces of the nested islands this render includes.
   */
  nested: Set<string>
  /**
   * Client path of each chunk the `v-load-client` components of this render load, by chunk ref.
   * A remote host imports them from there.
   */
  chunks: Record<string, string>
  /**
   * VNode of the island component itself.
   */
  root?: VNode
}

export interface NuxtIslandSlotResponse {
  props: Array<unknown>
  scopeId?: string
  fallback?: string
}

export interface NuxtIslandClientResponse {
  html: string
  props: unknown
  chunk: string
  slots?: Record<string, string>
  uid?: string
}

export interface NuxtIslandContext {
  id?: string
  name: string
  props?: Record<string, any>
  url: string
  slots: Record<string, Omit<NuxtIslandSlotResponse, 'fallback'>>
  components: Record<string, Omit<NuxtIslandClientResponse, 'html'>>
}

/** @internal */
export interface NuxtIslandRequestInput {
  name: string
  id?: string
  /** Props serialized exactly as `serializeIslandProps` outputs them. */
  serializedProps?: string
  context?: Record<string, any>
}

export interface NuxtIslandResponse {
  id?: string
  html: string
  /**
   * Nonce of the islands v2 markers in `html`.
   */
  nonce?: string
  /**
   * Nonces of nested islands whose markers `html` includes, besides `nonce`.
   */
  nonces?: string[]
  /**
   * Client path of each chunk the islands v2 `v-load-client` components load, by chunk ref.
   * Paths are relative to the app base URL. Only an app with `remoteIsland` enabled sends it.
   */
  chunks?: Record<string, string>
  head: SerializableHead
  props?: Record<string, Record<string, any>>
  components?: Record<string, NuxtIslandClientResponse>
  slots?: Record<string, NuxtIslandSlotResponse>
}

export interface NuxtRenderHTMLContext {
  htmlAttrs: string[]
  head: string[]
  bodyAttrs: string[]
  bodyPrepend: string[]
  body: string[]
  bodyAppend: string[]
}

/**
 * Context passed to the `render:document` hook, fired once the `render:html` hooks have run
 * for a document that is not streamed. Replace `html` to change the document.
 */
export interface NuxtRenderDocumentContext {
  html: string
}

/**
 * Context passed to the `render:html:chunk` hook, fired for each chunk
 * produced by Vue's renderer (after head-suspense pushes have been
 * injected) before it is enqueued. Mutate `chunk` to transform the bytes.
 */
export interface NuxtRenderChunkContext {
  chunk: Uint8Array
  index: number
}

/**
 * Context passed to the `render:html:close` hook, fired after the Vue
 * stream completes, before the closing tags. Mutate `bodyAppend` to
 * inject final scripts/markup.
 */
export interface NuxtRenderCloseContext {
  bodyAppend: string[]
}

/**
 * Context passed to the `render:route` hook, fired once per request
 * before rendering begins (streaming enabled or not).
 */
export interface NuxtRenderRouteContext {
  /**
   * Whether SSR streaming is possible for this route. `false` when a
   * buffered-only feature is in play (component islands, ISR/SWR cache,
   * `noScripts`, redirects) or SSR streaming is disabled. Read-only: the
   * renderer enforces this regardless of `prefersStream`.
   */
  readonly canStream: boolean
  /**
   * Whether streaming is preferred for this request. Pre-computed from the
   * route's `streaming` rule and bot detection. Mutate it to override the
   * decision at runtime (e.g. set `false` to disable streaming for
   * authenticated users). The renderer streams only when
   * `canStream && prefersStream`, so setting it `true` on a non-streamable
   * route is a no-op.
   */
  prefersStream: boolean
}
