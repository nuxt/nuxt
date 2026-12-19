import type { CreateServerHeadOptions, SerializableHead } from 'unhead/types'
import type { CompiledCSPPolicy } from '@nuxt/schema'

/**
 * Build-time configuration for the SSR renderer, provided by the configured
 * `server.builder`, which replaces this module in its server bundle. Values are
 * inlined so a build folds away the branches it does not use; anything only known
 * at runtime is passed to `createNuxtRenderer()` instead.
 *
 * The defaults below describe a build with every optional feature disabled.
 */

/** Whether `ssr: false` is set for the whole app. */
export const NUXT_NO_SSR: boolean = false
/** Status codes whose error pages (`404.html` and so on) are server-rendered at build time. */
export const NUXT_PRERENDER_ERROR_PAGES: number[] = []
/** Prerendered routes written out as an empty SPA shell. */
export const NUXT_PRERENDER_NO_SSR_ROUTES: string[] = []
/** The `SOURCE_DATE_EPOCH` of the build in milliseconds, which replaces the current time in prerendered payloads. */
export const NUXT_SOURCE_DATE_EPOCH: number | undefined = undefined
/** Whether to send `103 Early Hints`. */
export const NUXT_EARLY_HINTS: boolean = false
/** Whether every route is served without scripts. */
export const NUXT_NO_SCRIPTS: boolean = false
/** Whether any route rule serves its route without scripts. */
export const NUXT_HAS_NO_SCRIPTS_ROUTES: boolean = false
/** Whether scripts will be stripped in production only (dev-only diagnostics). */
export const NUXT_NO_SCRIPTS_PROD: boolean = false
/** Whether CSS is inlined into the document. */
export const NUXT_INLINE_STYLES: boolean = false
/** Whether cross-document view transitions are enabled. */
export const NUXT_VIEW_TRANSITIONS: boolean = false
/** Whether the speculation rules tag for `noScripts` routes is emitted. */
export const NUXT_SPECULATION_RULES: boolean = true
/** `href_matches` patterns for routes served without scripts. */
export const NUXT_NO_SCRIPTS_PATTERNS: string[] = []
/** `href_matches` patterns for every page route. */
export const NUXT_PAGE_PATTERNS: string[] = []
/** Whether unmatched page paths 404 before the app is loaded. */
export const NUXT_EARLY_404: boolean = false
/** Matcher compiled from every page route, present when {@link NUXT_EARLY_404} is set. */
export const NUXT_PAGE_MATCHER: ((method: string, path: string) => unknown) | undefined = undefined
/** Matcher resolving a path to the page sources preloaded by client-only responses. */
export const NUXT_SPA_PAGE_MATCHER: ((method: string, path: string) => { data: string[] } | undefined) | undefined = undefined
/** Whether the renderer renders the error page itself, rather than the server runtime doing it. */
export const NUXT_INLINE_ERROR_RENDERING: boolean = false
/** Whether `error.data` reaches the error page stringified. */
export const PARSE_ERROR_DATA: boolean = true
/** Whether payloads are extracted into `_payload.json` when prerendering. */
export const NUXT_PAYLOAD_EXTRACTION: boolean = false
/** Whether the full payload is inlined into the document. */
export const NUXT_PAYLOAD_INLINE: boolean = true
/** Whether payloads are extracted at runtime for cached routes. */
export const NUXT_RUNTIME_PAYLOAD_EXTRACTION: boolean = false
/** Whether SSR streaming is enabled. */
export const NUXT_SSR_STREAMING: boolean = false
/** User agents that are served a buffered response even when streaming is enabled. */
export const NUXT_SSR_STREAMING_BOT_RE: RegExp = /^$/
/** Whether prefetch hints are rendered inert and activated by the client once the app is ready. */
export const NUXT_DEFER_PREFETCH_HINTS: boolean = true
/** Whether built-in Content Security Policy support is enabled. */
export const NUXT_CSP: boolean = false
/** Whether per-request CSP nonces are active for any route. */
export const NUXT_CSP_NONCE: boolean = false
/** Whether runtime CSP content hashing is required (nonces disabled or cached routes present). */
export const NUXT_CSP_RUNTIME_HASH: boolean = false
/** Whether build-time Subresource Integrity hashes are attached to rendered client assets. */
export const NUXT_CSP_SRI: boolean = false
/** Whether prerendered pages emit `<meta http-equiv="Content-Security-Policy">`. */
export const NUXT_CSP_SSG_META: boolean = false
/** Whether any route rule configures a per-route CSP override. */
export const NUXT_CSP_HAS_ROUTE_RULES: boolean = false
/** Build-time compiled global CSP policy. */
export const NUXT_CSP_CONFIG: CompiledCSPPolicy | undefined = undefined
/** Compiled matcher returning ordered CSP route-rule IDs for a request path. */
export const NUXT_CSP_ROUTE_MATCHER: ((path: string) => number[]) | undefined = undefined
/** Build-time compiled per-route CSP policies keyed by matched rule-ID sequence. */
export const NUXT_CSP_ROUTE_POLICIES: Record<string, CompiledCSPPolicy | null> | undefined = undefined

/** Head entries configured in `app.head`. */
export const appHead: SerializableHead = {}
export const appRootTag: string = 'div'
export const appRootAttrs: Record<string, string | false> = { id: '__nuxt' }
export const appTeleportTag: string = 'div'
export const appTeleportAttrs: Record<string, string | false> = { id: 'teleports' }
export const appSpaLoaderTag: string = 'div'
export const appSpaLoaderAttrs: Record<string, string> = { id: '__nuxt-loader' }
export const spaLoadingTemplateOutside: boolean = false
/** Markup rendered inside the app root while a client-only app boots. */
export const spaTemplate: string = ''
export const appId: string = 'nuxt-app'
export const multiApp: boolean = false
/** Whether island rendering is compiled into the build. */
export const componentIslands: boolean = false
/** Whether the app actually renders islands (server components or server pages). */
export const componentIslandsActive: boolean = false
/** Whether islands use legacy `<Teleport>` relocation during SSR. */
export const islandTeleports: boolean = false
/** Whether SSR page renders can execute local islands in process without bypassing route rules or middleware. */
export const islandInProcess: boolean = false
/** Whether Nuxt-owned `diagnostics_channel` tracing is enabled. */
export const tracingChannelNuxt: boolean = false

/** Options `unhead` is created with for each request. */
export const unheadOptions: CreateServerHeadOptions = {}
/** Options applied when rendering head tags. */
export const renderSSRHeadOptions: { omitLineBreaks?: boolean } = {}
/** File name of the streaming bootstrap chunk, when SSR streaming is enabled. */
export const iifeChunkFileName: string | undefined = undefined
/** Head entries hoisted out of the app component, which an SPA shell renders after `appHead`. */
export const appComponentHead: SerializableHead[] = []
