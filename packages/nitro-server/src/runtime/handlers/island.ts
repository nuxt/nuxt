import type { Link } from '@unhead/vue/types'
import { destr } from 'destr'
import { H3Event, HTTPError, getQuery } from 'nitro/h3'
import { getRequestDependencies } from 'vue-bundle-renderer/runtime'
import { getQuery as getURLQuery, withQuery } from 'ufo'
import { FastResponse } from 'srvx'
import type { ServerRequest } from 'srvx'
import { filterIslandProps, getIslandHash } from '#app/island-hash'
import { findUnsafeIslandPropKey } from '#app/island-props'
import { MAX_ISLAND_BODY_BYTES, MAX_ISLAND_DRAIN_BYTES, exceedsMaxBytes, exceedsMaxDepth } from '../utils/island-props'
import { mergeIslandHead } from '../utils/island-head'
import type { NuxtIslandContext, NuxtIslandRequestInput, NuxtIslandResponse } from '#app/types'
import { traceAsync } from '#app/internal/tracing'
import { runtimeCompiler, tracingChannelNuxt } from '#internal/nuxt.config.mjs'
import { serverDiagnostics } from '../diagnostics'
import { prerenderDiagnostics } from 'nuxt/internal/renderer/diagnostics'
import { createSSRContext } from 'nuxt/internal/renderer/app'
import { attachIslandRenderState, getIslandRenderStateResponse, patchDevClientCss, rethrowWithResponseHeaders, returnRenderResponse, toRenderResponse } from '#internal/nuxt/host'
import { renderInlineStyles } from 'nuxt/internal/renderer/inline-styles'
import { getClientIslandResponse, getServerComponentHTML, getSlotIslandResponse } from 'nuxt/internal/renderer/islands'
import { isStyleOfModule } from 'nuxt/internal/renderer/dev-css'
import { islandInProcess } from 'nuxt/internal/renderer-config'
import { urlHash } from 'nuxt/internal/renderer/url'
import { createEvent } from '../utils/base'
import { applyIslandPrerenderHints } from '../utils/prerender'
import { recordDevClientCss } from '../utils/renderer/dev-client-css'

import { isNullBodyStatus, rendererInstance } from '../utils/renderer/options'
import { prerenderRenderingURLs } from '../utils/cache'
import { useKV } from 'nitro/kv'
import type { Storage } from 'unstorage'

export const islandCache: Storage<NuxtIslandResponse> | null = import.meta.prerender ? useKV<NuxtIslandResponse>('internal:nuxt:prerender:island') : null
export const islandPropCache: Storage<string> | null = import.meta.prerender ? useKV<string>('internal:nuxt:prerender:island-props') : null

const ISLAND_SUFFIX_RE = /\.json(?:\?.*)?$/
const ISLAND_PATH_PREFIX = '/__nuxt_island/'
const URL_DOT_SEGMENT_RE = /(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i
const URL_SEARCH_RE = /[?#][\s\S]*$/
const MAX_ISLAND_NESTING_DEPTH = 32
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

/** A response produced by the render itself (redirect, abort, ...), bound to the request that made it. */
interface RawIslandResponse { raw: Response }

type IslandRenderResult = NuxtIslandResponse | RawIslandResponse

/**
 * Renders in flight, keyed by island path, so that pages prerendered in parallel share a
 * single render of an island they both embed instead of racing to write its cache entry
 * (which fails the build with `EPERM` on Windows).
 */
const inFlightIslands: Map<string, Promise<IslandRenderResult>> | null = import.meta.prerender ? new Map() : null

async function handleIsland (event: H3Event): Promise<Response> {
  try {
    event.res.headers.set('content-type', 'application/json;charset=utf-8')
    event.res.headers.set('x-powered-by', 'Nuxt')

    if (!import.meta.prerender) {
      return toResponse(event, await renderIsland(event))
    }

    const islandPath = event.url.pathname
    const stack = prerenderRenderingURLs!.getStore()
    if (stack?.includes(islandPath)) {
      const chain = [...stack, islandPath].map(url => `\`${url}\``).join(' -> ')
      prerenderDiagnostics.NUXT_E8019({ url: islandPath, chain })
      return new FastResponse(null, { status: 508, statusText: 'Loop Detected' })
    }

    // Only a render holding no claim of its own may wait on another, or two nested island
    // renders could await each other's claim and hang the build.
    if (!stack?.some(url => url.startsWith(ISLAND_PATH_PREFIX))) {
      // a raw response cannot be shared, so fall through and render our own
      const shared = await inFlightIslands!.get(islandPath)
      if (shared && !('raw' in shared)) {
        return toResponse(event, shared)
      }
    }

    return toResponse(event, await prerenderIsland(event, islandPath))
  } catch (error) {
    if (import.meta.prerender) {
      applyIslandPrerenderHints(event)
    }
    rethrowWithResponseHeaders(event, error)
  }
}

const handler: ((event: H3Event) => Promise<Response>) & { fetch: (request: Request) => Promise<Response> } = Object.assign(
  (event: H3Event) => handleIsland(event),
  {
    fetch: (request: Request) => handleIsland(createEvent(request)),
  },
)

export default handler

function toResponse (event: H3Event, result: IslandRenderResult): Response {
  if (import.meta.prerender) {
    applyIslandPrerenderHints(event)
  }
  return 'raw' in result
    ? returnRenderResponse(rendererInstance.options, event, result.raw)
    : new FastResponse(isNullBodyStatus(event.res.status) ? null : JSON.stringify(result), event.res)
}

function prerenderIsland (event: H3Event, islandPath: string): Promise<IslandRenderResult> {
  const stack = prerenderRenderingURLs!.getStore()
  const promise: Promise<IslandRenderResult> = prerenderRenderingURLs!.run([...(stack || []), islandPath], async () => {
    const cached = await islandCache!.getItem(islandPath)
    if (cached) {
      return cached
    }

    const result = await renderIsland(event)
    if (!('raw' in result)) {
      await islandCache!.setItem(islandPath, result)
      // without the props entry, a later request for the bare path hashes empty props and is rejected
      await islandPropCache!.setItem(islandPath, islandPath + event.url.search + urlHash(event.url))
    }
    return result
  }).finally(() => {
    // a waiter that received a raw response can claim the path while we are still
    // registered, so only retire our own entry
    if (inFlightIslands!.get(islandPath) === promise) {
      inFlightIslands!.delete(islandPath)
    }
  })

  inFlightIslands!.set(islandPath, promise)

  return promise
}

async function renderIsland (event: H3Event): Promise<IslandRenderResult> {
  return renderIslandContext(event, await getIslandContext(event))
}

/**
 * Render an island for a page request without an HTTP round trip.
 */
export function renderIslandInProcess (event: H3Event, input: NuxtIslandRequestInput, stack: readonly string[] = []): Promise<IslandRenderResult> {
  const [islandContext, clientContext] = getInProcessIslandContext(input)
  const islandKey = `${islandContext.name}_${islandContext.id}`
  if (stack.includes(islandKey) || stack.length >= MAX_ISLAND_NESTING_DEPTH) {
    throw new HTTPError({ status: 508, statusText: 'Loop Detected' })
  }
  const isolated = createInProcessIslandEvent(event, islandContext, clientContext, input.serializedProps ?? '{}')
  return renderIslandContext(isolated, islandContext, [...stack, islandKey]).then((result) => {
    const { status = 200, statusText } = isolated.res
    if ('raw' in result) { return result }
    if (status < 200 || status > 299) {
      throw new HTTPError({ status, statusText })
    }
    if (isNullBodyStatus(status)) {
      throw new HTTPError({ status: 500, statusText: 'Island response has no content' })
    }
    return result
  })
}

// The query of the request a client sends for the island, so the island reads the same request either way.
function createInProcessIslandEvent (parent: H3Event, islandContext: NuxtIslandContext, clientContext: Record<string, any>, serializedProps: string): H3Event {
  const path = withQuery(`${ISLAND_PATH_PREFIX}${islandContext.name}_${islandContext.id}.json`, {
    ...clientContext,
    props: serializedProps && serializedProps !== '{}' ? serializedProps : undefined,
  })
  const headers = new Headers()
  for (const [name, value] of parent.req.headers) {
    if (!UNFORWARDED_HEADERS.has(name)) {
      headers.set(name, value)
    }
  }
  headers.set('accept', 'application/json')
  const req = new Request(parent.url.origin + path, { method: 'GET', headers }) as ServerRequest
  // What the server adapter attached to the page request, such as Cloudflare bindings.
  req.runtime = parent.req.runtime
  req.ip = parent.req.ip
  req.waitUntil = parent.req.waitUntil?.bind(parent.req)
  const { nuxt: _, ...parentContext } = parent.context
  return new H3Event(req, { ...parentContext }, parent.app)
}

function getInProcessIslandContext (input: NuxtIslandRequestInput): [NuxtIslandContext, Record<string, any>] {
  if (!VALID_COMPONENT_NAME_RE.test(input.name)) {
    throw new HTTPError({ status: 400, statusText: 'Invalid island component name' })
  }

  const serializedProps = input.serializedProps ?? '{}'
  if (exceedsMaxBytes(serializedProps)) {
    throw new HTTPError({ status: 413, statusText: 'Island request props too large' })
  }
  if (exceedsMaxDepth(serializedProps)) {
    throw new HTTPError({ status: 400, statusText: 'Island request props too deeply nested' })
  }

  const parsed = destr(serializedProps)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HTTPError({ status: 400, statusText: 'Invalid island request props' })
  }
  const props = filterIslandProps(parsed)
  if (runtimeCompiler && findUnsafeIslandPropKey(props)) {
    if (import.meta.dev) {
      serverDiagnostics.NUXT_E8005()
    }
    throw new HTTPError({ status: 400, statusText: 'Invalid island request props' })
  }

  const clientContext: Record<string, any> = {}
  if (input.context && typeof input.context === 'object') {
    for (const key in input.context) {
      if (key !== 'props') { clientContext[key] = input.context[key] }
    }
  }

  const renderURL = typeof clientContext.url === 'string' ? clientContext.url : '/'
  if (URL_DOT_SEGMENT_RE.test(renderURL.replace(URL_SEARCH_RE, ''))) {
    throw new HTTPError({ status: 400, statusText: 'Invalid island request url' })
  }

  return [{
    url: renderURL,
    id: input.id ?? getIslandHash({ name: input.name, props, context: clientContext }),
    name: input.name,
    props,
    slots: {},
    components: {},
  }, clientContext]
}

async function renderIslandContext (event: H3Event, islandContext: NuxtIslandContext, stack: readonly string[] = []): Promise<IslandRenderResult> {
  const ssrContext = {
    ...createSSRContext(rendererInstance.options, event),
    islandContext,
    noSSR: false,
    url: islandContext.url,
  }

  if (!import.meta.prerender && islandInProcess) {
    ssrContext['~renderIsland'] = input => renderIslandInProcess(event, input, stack)
  }

  // Render app
  const renderer = await rendererInstance.getSSRRenderer()

  const islands = attachIslandRenderState(ssrContext)

  const renderResult = await (tracingChannelNuxt
    ? traceAsync('nuxt.island', { event, ssrContext, islandContext }, () => renderer.renderToString(ssrContext))
    : renderer.renderToString(ssrContext)
  ).catch(async (err) => {
    if (ssrContext['~renderResponse'] && (err as Error)?.message === 'skipping render') {
      return {} as Awaited<ReturnType<typeof renderer.renderToString>>
    }
    await ssrContext.nuxt?.hooks.callHook('app:error', err)?.catch((hookError: unknown) => console.error('[nuxt] Error in `app:error` hook', hookError))
    throw err
  })

  // Fire `app:rendered` before checking `~renderResponse` (matches `renderer.ts`), so
  // anything hooking into it, like `useCookie`, will still work on redirect/reject.
  await ssrContext.nuxt?.hooks.callHook('app:rendered', { ssrContext, renderResult })

  if (ssrContext['~renderResponse']) {
    return { raw: toRenderResponse(rendererInstance.options, ssrContext['~renderResponse']) }
  }

  // Handle errors
  if (ssrContext.payload?.error) {
    throw ssrContext.payload.error
  }

  const inlinedStyles = await renderInlineStyles(ssrContext.modules ?? [])

  if (inlinedStyles.length) {
    ssrContext.head.push({ style: inlinedStyles })
  }

  if (import.meta.dev) {
    // refresh  per-request CSS from the builder's module graph post-render
    await recordDevClientCss(event)
    // ... and patch it into the manifest.
    patchDevClientCss(event, renderer.rendererContext)
    const { styles } = getRequestDependencies(ssrContext, renderer.rendererContext)

    const link: Link[] = []
    const modules = ssrContext.modules ?? []
    for (const resource of Object.values(styles)) {
      // Do not add links to resources that are inlined (vite v5+)
      if ('inline' in getURLQuery(resource.file)) {
        continue
      }
      // The dev CSS set covers the whole module graph, so restrict it to the styles of the
      // components this island rendered.
      if (isStyleOfModule(resource.file, modules)) {
        link.push({ rel: 'stylesheet', href: renderer.rendererContext.buildAssetsURL(resource.file), crossorigin: '' })
      }
    }
    if (link.length) {
      ssrContext.head.push({ link })
    }
  }

  // Undefined fields are dropped from the JSON.
  // Those are empty `components`, `slots` or `chunks`, and nonces without a render state.
  const islandResponse: NuxtIslandResponse = {
    id: islandContext.id,
    head: mergeIslandHead(ssrContext.head),
    html: getServerComponentHTML(renderResult.html),
    components: getClientIslandResponse(ssrContext),
    slots: getSlotIslandResponse(ssrContext),
    ...getIslandRenderStateResponse(islands),
  }

  await rendererInstance.hooks.callHook('render:island', islandResponse, { event, islandContext })

  return islandResponse
}

const VALID_COMPONENT_NAME_RE = /^[a-z][\w.-]*$/i

// Read a non-GET island body, refusing oversized or deeply nested input before the JSON
// parse and hash run on it.
async function readGuardedIslandBody (event: H3Event): Promise<NuxtIslandContext> {
  const contentLength = Number(event.req.headers.get('content-length'))
  if (contentLength > MAX_ISLAND_DRAIN_BYTES) {
    throw new HTTPError({ status: 413, statusText: 'Island request body too large' })
  }

  // Stream with a running byte count rather than buffering: a chunked request carries no
  // `content-length`, so the header check alone can't bound an unbounded body.
  let received = 0
  let raw = ''
  // A body declared over the cap is still drained, without buffering any of it, before the 413.
  let overflowed = contentLength > MAX_ISLAND_BODY_BYTES
  if (event.req.body) {
    const decoder = new TextDecoder()
    // Read through a reader rather than `for await`: async iteration of a `ReadableStream` is
    // a runtime extension, not part of the stream spec, so it is absent on some deploy targets.
    const reader = event.req.body.getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) { break }
        received += value.byteLength
        // A body without `content-length` is only drained up to the same cap as a declared one.
        if (received > MAX_ISLAND_DRAIN_BYTES) {
          await reader.cancel()
          throw new HTTPError({ status: 413, statusText: 'Island request body too large' })
        }
        if (overflowed || received > MAX_ISLAND_BODY_BYTES) {
          // Stop buffering (memory stays bounded) but keep draining so the request is fully
          // consumed: bailing out mid-upload resets the socket and poisons connection reuse
          // for the next request on the same keep-alive connection.
          overflowed = true
          continue
        }
        raw += decoder.decode(value, { stream: true })
      }
    } finally {
      reader.releaseLock()
    }
    raw += decoder.decode()
  }
  if (overflowed) {
    throw new HTTPError({ status: 413, statusText: 'Island request body too large' })
  }
  if (!raw) {
    return {} as NuxtIslandContext
  }
  if (exceedsMaxDepth(raw)) {
    throw new HTTPError({ status: 400, statusText: 'Island request body too deeply nested' })
  }

  return destr<NuxtIslandContext>(raw) || {} as NuxtIslandContext
}

async function getIslandContext (event: H3Event): Promise<NuxtIslandContext> {
  let url = event.url.pathname + event.url.search + urlHash(event.url)
  const islandPath = event.url.pathname
  if (import.meta.prerender && await islandPropCache!.hasItem(islandPath)) {
    // for prerender, the original request URL (with query) is rehydrated from cache
    // so that re-renders of the same island path use the original props
    url = await islandPropCache!.getItem(islandPath) as string
  }

  if (!url.startsWith(ISLAND_PATH_PREFIX)) {
    throw new HTTPError({ status: 400, statusText: 'Invalid island request path' })
  }

  const componentParts = url.substring(ISLAND_PATH_PREFIX.length).replace(ISLAND_SUFFIX_RE, '').split('_')
  const hashId = componentParts.length > 1 ? componentParts.pop() : undefined
  const componentName = componentParts.join('_')

  if (!componentName || !VALID_COMPONENT_NAME_RE.test(componentName)) {
    throw new HTTPError({ status: 400, statusText: 'Invalid island component name' })
  }

  const rawContext = event.req.method === 'GET' ? getQuery<NuxtIslandContext>(event) : await readGuardedIslandBody(event)
  const serializedProps = typeof rawContext?.props === 'string' ? rawContext.props : '{}'

  // Bound the props string before parsing/hashing (GET carries them in the query, not the
  // guarded body).
  if (exceedsMaxBytes(serializedProps)) {
    throw new HTTPError({ status: 413, statusText: 'Island request props too large' })
  }
  if (exceedsMaxDepth(serializedProps)) {
    throw new HTTPError({ status: 400, statusText: 'Island request props too deeply nested' })
  }

  // Reconstruct the `context` object as the client computed its hash over.
  // `<NuxtIsland>` sends `{ ...props.context, props: serializedProps }`
  const clientContext: Record<string, any> = {}
  if (rawContext && typeof rawContext === 'object') {
    for (const key in rawContext) {
      if (key !== 'props') {
        clientContext[key] = (rawContext as Record<string, any>)[key]
      }
    }
  }

  // Strip `data-v-*` scoped-style markers so the hashed and rendered prop sets match.
  const parsed = destr(serializedProps)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HTTPError({ status: 400, statusText: 'Invalid island request props' })
  }
  const parsedProps = filterIslandProps(parsed)

  // Bind the response to the URL: a request whose URL-resident `hashId` does not match
  // the actual (name, props, context) is rejected.
  const expectedHash = getIslandHash({ name: componentName, props: parsedProps, context: clientContext })
  if (!hashId || hashId !== expectedHash) {
    throw new HTTPError({ status: 400, statusText: 'Invalid island request hash' })
  }

  // A `template` prop is only executable with the runtime compiler bundled, so this reject
  // (which would otherwise trip on legitimate data keyed `template`) is scoped to it.
  if (runtimeCompiler && findUnsafeIslandPropKey(parsedProps)) {
    // The detail goes to the server console; echoing it would confirm to an unauthenticated
    // caller that the runtime compiler is bundled.
    if (import.meta.dev) {
      serverDiagnostics.NUXT_E8005()
    }
    throw new HTTPError({ status: 400, statusText: 'Invalid island request props' })
  }

  const renderURL = typeof rawContext?.url === 'string' ? rawContext.url : '/'
  if (URL_DOT_SEGMENT_RE.test(renderURL.replace(URL_SEARCH_RE, ''))) {
    throw new HTTPError({ status: 400, statusText: 'Invalid island request url' })
  }

  return {
    url: renderURL,
    id: hashId,
    name: componentName,
    props: parsedProps,
    slots: {},
    components: {},
  }
}
