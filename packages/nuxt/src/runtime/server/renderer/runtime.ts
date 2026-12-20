import type { CSPRouteRule, NuxtRequestEvent, RequestEvent } from '@nuxt/schema'
import type { DevErrorObserveOptions, DevErrorReport } from '../dev-error'
import type { NuxtIslandRequestInput, NuxtIslandResponse, NuxtSSRContext } from '#app/types'
import type { NuxtServerRendererHooks, ServerHookable } from '../../../server/hooks'

/**
 * The request event the renderer reads. A server runtime whose own event has another
 * shape passes a web-standard view of it and names its own event in `~app`.
 */
export interface RendererEvent extends RequestEvent {
  /** The runtime's own event, where it is not web-shaped. */
  '~app'?: NuxtRequestEvent
}

/** The event to pass to application code and to the render hooks. */
export function appEvent (event: RendererEvent): NuxtRequestEvent {
  return (event['~app'] ?? event) as NuxtRequestEvent
}

/** A response the renderer stored while prerendering, keyed by payload URL. */
export interface CachedResponse {
  body: string
  status: number
  statusText: string
  headers: Record<string, string>
}

/** The route rules the renderer reads, as resolved by the server runtime for a request. */
export interface RendererRouteRules {
  /**
   * Whether to server-render the route. A route is only server-rendered when this is
   * present and truthy: `h3` resolves a `false` rule by removing it, so a runtime that
   * matches rules with `h3` reports an opted-out route as one carrying no `ssr` rule.
   */
  ssr?: boolean
  streaming?: boolean
  noScripts?: boolean
  csp?: CSPRouteRule
  /** Internal CSP route-rule markers mapping stable rule IDs to positive specificity ranks. */
  ['~cspRules']?: Record<string, number>
  prerender?: boolean
  redirect?: unknown
  isr?: number | boolean | object
  cache?: false | {
    maxAge?: number
    varies?: readonly string[]
    allowCookies?: readonly string[]
    allowAuthorization?: boolean
    sendCacheControl?: boolean
  }
}

/** Hooks the renderer calls while rendering a route. */
export type RendererHooks = Pick<ServerHookable<NuxtServerRendererHooks>, 'callHook'>

/** Storage for the payloads rendered alongside a prerendered route. */
export interface PayloadCache {
  hasItem(key: string): Promise<boolean> | boolean
  getItem(key: string): Promise<CachedResponse | null | undefined> | CachedResponse | null | undefined
  setItem(key: string, value: CachedResponse): Promise<unknown> | unknown
}

/** Capabilities the server runtime provides to the renderer for each build. */
export interface NuxtRendererOptions {
  /** Resolved runtime config, read once per request. The event is passed for a runtime that resolves it per request. */
  runtimeConfig: (event: RendererEvent) => NuxtSSRContext['runtimeConfig']
  /** URL of a file emitted into the build assets directory. */
  buildAssetsURL: (...path: string[]) => string
  /** URL of a file served from the public directory. */
  publicAssetsURL: (...path: string[]) => string
  /** Route rules matched for a request, with any base URL applied by the caller. */
  getRouteRules: (event: RendererEvent) => RendererRouteRules
  /**
   * Route rules matched for a path relative to the base URL, as `getRouteRules` reads them for a
   * request to that path. The event is the request being rendered.
   */
  matchRouteRules: (path: string, event: RendererEvent) => RendererRouteRules
  /** Hooks the surrounding server runtime exposes to modules. */
  hooks: () => RendererHooks
  /** Response constructor, so a runtime can provide a faster implementation than the platform's `Response`. */
  createResponse: (body: BodyInit | null, init?: ResponseInit) => Response
  /**
   * Response constructor for a rendered document given as ordered chunks, so a runtime can
   * encode them without concatenating. Without it the document is joined and passed to `createResponse`.
   */
  createDocumentResponse?: (chunks: string[], init?: ResponseInit) => Response
  /** Error carrying an HTTP status, thrown for requests the renderer refuses. */
  createError: (init: { status: number, statusText?: string, data?: unknown, headers?: Record<string, string> }) => Error
  /** Send `103 Early Hints`, when the runtime supports them. */
  writeEarlyHints?: (event: RendererEvent, hints: { link: string }) => void
  /** Render an island request, when the runtime serves islands. */
  renderIsland?: (event: RendererEvent) => Promise<Response> | Response
  /** Render an island for a page request without an HTTP round trip, when the runtime serves islands. */
  renderIslandInProcess?: (event: RendererEvent, input: NuxtIslandRequestInput) => Promise<NuxtIslandResponse | { raw: Response }>
  /** Dev-only: called once a route has rendered without an error. */
  onRenderSuccess?: (event: RendererEvent) => void
  /**
   * Report an error to the server runtime, so it logs it and fires whatever error hooks it owns.
   * Called once per error the renderer catches.
   */
  captureError?: (error: unknown, context: { event: RendererEvent, tags?: string[] }) => void | Promise<void>
  /**
   * Dev-only: publish an error to the builder's live error channel and print it, returning the
   * report to show as an overlay or as a page. Resolves to `undefined` for an expected error,
   * or when the builder has no channel open.
   */
  onDevError?: (error: unknown, event: RendererEvent, options?: DevErrorObserveOptions) => Promise<DevErrorReport | undefined>
  /**
   * Dev-only: render the badge added to the head of every page, which shows the live error channel's
   * errors and warnings. Its scripts carry `nonce`, the CSP nonce of the page, when it has one.
   */
  renderDevBadge?: (event: RendererEvent, nonce?: string) => Promise<string | undefined>
  /** Prerender-only capabilities, absent from a runtime build. */
  prerender?: {
    payloadCache: PayloadCache
    sharedDataCache?: NuxtSSRContext['~sharedPrerenderCache']
    /** Wrap a render so the runtime can track the URLs in flight. */
    wrapRender?: (event: RendererEvent, render: () => Promise<Response>) => Promise<Response>
  }
}

/** Per-request Nuxt state the renderer reads from the request event, populated by the server runtime. */
export interface NuxtRequestState {
  'noSSR'?: boolean
  /** Routes the render asked the server runtime to prerender as well, as raw paths. */
  'prerenderRoutes'?: string[]
  /** Set when the runtime re-enters the renderer to render an error page. */
  '~rendering-error'?: boolean
  /** Dev-only: CSS module URLs the builder has loaded for this request. */
  '~devClientCss'?: string[]
  /** Dev-only: reads the CSS module URLs the builder has loaded, before and after the app renders. */
  '~getDevClientCss'?: () => string[] | undefined | Promise<string[] | undefined>
  /** Dev-only: serialized cause of the error being rendered. */
  '~error-cause'?: unknown
  /** Headers the failed render had set, for the server runtime to send with its error response. */
  '~response-headers'?: Headers
  /** Per-request CSP nonce generated for an uncached SSR render. */
  '~cspNonce'?: string
  /** Last CSP header `[name, value]` written by Nuxt's renderer on this event. */
  '~cspHeaderWritten'?: [name: string, value: string]
  /** Full HTTP CSP header computed during prerender, including directives stripped from `<meta>`. */
  '~cspHeader'?: string
  /** Target CSP header name (`content-security-policy` or `content-security-policy-report-only`) during prerender. */
  '~cspHeaderName'?: string
  /** `Reporting-Endpoints` header value computed during prerender, when configured. */
  '~cspReportingEndpoints'?: string
}

export function getRequestState (event: RendererEvent): NuxtRequestState | undefined {
  return (event.context as { nuxt?: NuxtRequestState }).nuxt
}

/**
 * Ask the server runtime to prerender `paths` alongside the route being rendered. What the
 * runtime does with them is its own concern; a runtime that does not prerender ignores them.
 */
export function addPrerenderRoutes (event: RendererEvent, ...paths: string[]): void {
  const context = event.context as { nuxt?: NuxtRequestState }
  const state = context.nuxt ||= {}
  state.prerenderRoutes ||= []
  state.prerenderRoutes.push(...paths)
}
