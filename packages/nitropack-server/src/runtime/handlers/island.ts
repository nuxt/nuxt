import type { RenderResponse } from 'nitropack/types'
import type { Link } from '@unhead/vue/types'
import { destr } from 'destr'
import type { EventHandler, H3Event } from 'h3'
import { createError, createEvent, defineEventHandler, getQuery, getRequestHeader, getRequestWebStream, setResponseHeader, setResponseHeaders, setResponseStatus } from 'h3'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { getRequestDependencies } from 'vue-bundle-renderer/runtime'
import { getQuery as getURLQuery, withQuery } from 'ufo'
import { filterIslandProps, getIslandHash } from '#app/island-hash'
import { findUnsafeIslandPropKey } from '#app/island-props'
import { MAX_ISLAND_BODY_BYTES, MAX_ISLAND_DRAIN_BYTES, exceedsMaxBytes, exceedsMaxDepth } from '../utils/island-props'
import { mergeIslandHead } from '../utils/island-head'
import type { NuxtIslandContext, NuxtIslandRequestInput, NuxtIslandResponse } from '#app/types'
import { traceAsync } from '#app/internal/tracing'
import { runtimeCompiler, tracingChannelNuxt } from '#internal/nuxt.config.mjs'
import { serverDiagnostics } from '../diagnostics'
import { islandCache, islandPropCache, prerenderRenderingURLs } from '../utils/cache'
import { createSSRContext } from 'nuxt/internal/renderer/app'
import { renderInlineStyles } from 'nuxt/internal/renderer/inline-styles'
import { getClientIslandResponse, getServerComponentHTML, getSlotIslandResponse } from 'nuxt/internal/renderer/islands'
import { createIslandRenderState, getIslandRenderStateResponse } from 'nuxt/internal/renderer/island-render-state'
import { islandInProcess } from 'nuxt/internal/renderer-config'
import { isStyleOfModule } from 'nuxt/internal/renderer/dev-css'
import { toRequestEvent } from '../utils/event'
import { applyIslandPrerenderHints } from '../utils/prerender'
import { prerenderDiagnostics } from 'nuxt/internal/renderer/diagnostics'

import { rendererInstance } from '../utils/renderer/options'

const ISLAND_SUFFIX_RE = /\.json(?:\?.*)?$/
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
interface RawIslandResponse { raw: Partial<RenderResponse> }

type IslandRenderResult = NuxtIslandResponse | RawIslandResponse

/**
 * Renders in flight, keyed by island path, so that pages prerendered in parallel share a
 * single render of an island they both embed instead of racing to write its cache entry
 * (which fails the build with `EPERM` on Windows).
 */
const inFlightIslands: Map<string, Promise<IslandRenderResult>> | null = import.meta.prerender ? new Map() : null

const handler: EventHandler = defineEventHandler(async (event) => {
  setResponseHeaders(event, {
    'content-type': 'application/json;charset=utf-8',
    'x-powered-by': 'Nuxt',
  })

  if (!import.meta.prerender) {
    return toResponse(event, await renderIsland(event))
  }

  try {
    return await prerenderIslandRequest(event)
  } catch (error) {
    applyIslandPrerenderHints(event)
    throw error
  }
})

export default handler

async function prerenderIslandRequest (event: H3Event) {
  const islandPath = (event.path || '').replace(/\?.*$/, '')
  const stack = prerenderRenderingURLs!.getStore()
  if (stack?.includes(islandPath)) {
    const chain = [...stack, islandPath].map(url => `\`${url}\``).join(' -> ')
    prerenderDiagnostics.NUXT_E8019({ url: islandPath, chain })
    setResponseStatus(event, 508, 'Loop Detected')
    return null
  }

  // Only a render holding no claim of its own may wait on another, or two nested island
  // renders could await each other's claim and hang the build. The lookup and the claim
  // must stay in the same tick, or two renders started together both see an empty map.
  const inFlight = !stack?.some(url => url.startsWith(ISLAND_PATH_PREFIX)) && inFlightIslands!.get(islandPath)
  if (!inFlight) {
    return toResponse(event, await prerenderIsland(event, islandPath))
  }

  const shared = await inFlight.catch((error: any) => {
    // the error is mutated as it propagates, so rethrow a copy
    throw createError({ statusCode: error?.statusCode, statusMessage: error?.statusMessage, message: error?.message, cause: error })
  })
  // a raw response cannot be shared, so fall through and render our own
  if (shared && !('raw' in shared)) {
    return toResponse(event, shared)
  }

  return toResponse(event, await prerenderIsland(event, islandPath))
}

function toResponse (event: H3Event, result: IslandRenderResult) {
  if (import.meta.prerender) {
    applyIslandPrerenderHints(event)
  }
  return 'raw' in result ? returnIslandResponse(event, result.raw) : result
}

function prerenderIsland (event: H3Event, islandPath: string): Promise<IslandRenderResult> {
  const stack = prerenderRenderingURLs!.getStore()
  const promise: Promise<IslandRenderResult> = prerenderRenderingURLs!.run([...(stack || []), islandPath], async () => {
    const cached = await islandCache!.getItem(islandPath) as NuxtIslandResponse | null
    if (cached) {
      return cached
    }

    const result = await renderIsland(event)
    if (!('raw' in result)) {
      await islandCache!.setItem(islandPath, result)
      // without the props entry, a later request for the bare path hashes empty props and is rejected
      await islandPropCache!.setItem(islandPath, event.path)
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
export async function renderIslandInProcess (event: H3Event, input: NuxtIslandRequestInput, stack: readonly string[] = []): Promise<NuxtIslandResponse | { raw: Response }> {
  const [islandContext, clientContext] = getInProcessIslandContext(input)
  const islandKey = `${islandContext.name}_${islandContext.id}`
  if (stack.includes(islandKey) || stack.length >= MAX_ISLAND_NESTING_DEPTH) {
    throw createError({ statusCode: 508, statusMessage: 'Loop Detected' })
  }
  const isolated = createInProcessIslandEvent(event, islandContext, clientContext, input.serializedProps ?? '{}')
  const result = await renderIslandContext(isolated, islandContext, [...stack, islandKey])
  if ('raw' in result) {
    const { body, statusCode, statusMessage, headers } = result.raw
    return { raw: new Response(body as BodyInit | null | undefined, { status: statusCode, statusText: statusMessage, headers }) }
  }
  const { statusCode, statusMessage } = isolated.node.res
  if (statusCode < 200 || statusCode > 299) {
    throw createError({ statusCode, statusMessage })
  }
  if (statusCode === 204 || statusCode === 205) {
    throw createError({ statusCode: 500, statusMessage: 'Island response has no content' })
  }
  return result
}

// The query of the request a client sends for the island, so the island reads the same request either way.
function createInProcessIslandEvent (parent: H3Event, islandContext: NuxtIslandContext, clientContext: Record<string, any>, serializedProps: string): H3Event {
  const path = withQuery(`${ISLAND_PATH_PREFIX}${islandContext.name}_${islandContext.id}.json`, {
    ...clientContext,
    props: serializedProps && serializedProps !== '{}' ? serializedProps : undefined,
  })
  const headers: Record<string, string | string[] | undefined> = { accept: 'application/json' }
  for (const [name, value] of Object.entries(parent.node.req.headers)) {
    if (!UNFORWARDED_HEADERS.has(name.toLowerCase())) {
      headers[name] = value
    }
  }
  const resHeaders = new Map<string, string | string[]>()
  const mockReq = {
    method: 'GET',
    url: path,
    headers,
    socket: parent.node.req.socket,
  } as unknown as IncomingMessage
  const mockRes = {
    statusCode: 200,
    statusMessage: '',
    getHeader: (name: string) => resHeaders.get(name.toLowerCase()),
    hasHeader: (name: string) => resHeaders.has(name.toLowerCase()),
    setHeader: (name: string, value: string | string[]) => { resHeaders.set(name.toLowerCase(), value) },
    removeHeader: (name: string) => { resHeaders.delete(name.toLowerCase()) },
    getHeaders: () => Object.fromEntries(resHeaders),
  } as unknown as ServerResponse
  const isolated = createEvent(mockReq, mockRes)
  const { nuxt: _, ...parentContext } = parent.context
  Object.assign(isolated.context, parentContext)
  return isolated
}

function getInProcessIslandContext (input: NuxtIslandRequestInput): [NuxtIslandContext, Record<string, any>] {
  if (!VALID_COMPONENT_NAME_RE.test(input.name)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid island component name' })
  }

  const serializedProps = input.serializedProps ?? '{}'
  if (exceedsMaxBytes(serializedProps)) {
    throw createError({ statusCode: 413, statusMessage: 'Island request props too large' })
  }
  if (exceedsMaxDepth(serializedProps)) {
    throw createError({ statusCode: 400, statusMessage: 'Island request props too deeply nested' })
  }

  const parsed = destr(serializedProps)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid island request props' })
  }
  const props = filterIslandProps(parsed)
  if (runtimeCompiler && findUnsafeIslandPropKey(props)) {
    if (import.meta.dev) {
      serverDiagnostics.NUXT_E8005()
    }
    throw createError({ statusCode: 400, statusMessage: 'Invalid island request props' })
  }

  const clientContext: Record<string, any> = {}
  if (input.context && typeof input.context === 'object') {
    for (const key in input.context) {
      if (key !== 'props') { clientContext[key] = input.context[key] }
    }
  }

  const renderURL = typeof clientContext.url === 'string' ? clientContext.url : '/'
  if (URL_DOT_SEGMENT_RE.test(renderURL.replace(URL_SEARCH_RE, ''))) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid island request url' })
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
    ...createSSRContext(rendererInstance.options, toRequestEvent(event)),
    islandContext,
    noSSR: false,
    url: islandContext.url,
  }

  if (!import.meta.prerender && islandInProcess) {
    ssrContext['~renderIsland'] = input => renderIslandInProcess(event, input, stack)
  }

  // Render app
  const renderer = await rendererInstance.getSSRRenderer()

  const islands = createIslandRenderState()
  ssrContext.islands = islands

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
    const response = ssrContext['~renderResponse']
    if (response.statusCode && response.statusCode >= 400) {
      throw createError({
        statusCode: response.statusCode,
        statusMessage: response.statusMessage,
      })
    }
    return { raw: response }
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

function returnIslandResponse (event: H3Event, response: Partial<RenderResponse>) {
  for (const header in response.headers || {}) {
    setResponseHeader(event, header, response.headers![header]!)
  }
  if (response.statusCode) {
    setResponseStatus(event, response.statusCode, response.statusMessage)
  }
  return response.body
}

const ISLAND_PATH_PREFIX = '/__nuxt_island/'
const VALID_COMPONENT_NAME_RE = /^[a-z][\w.-]*$/i

async function drainBody (event: H3Event) {
  const stream = getRequestWebStream(event)
  if (!stream) { return }
  const reader = stream.getReader()
  try {
    for (;;) {
      const { done } = await reader.read()
      if (done) { break }
    }
  } finally {
    reader.releaseLock()
  }
}

// Read a non-GET island body, refusing oversized or deeply nested input before the JSON
// parse and hash run on it.
async function readGuardedIslandBody (event: H3Event): Promise<NuxtIslandContext> {
  const contentLength = Number(getRequestHeader(event, 'content-length'))
  if (contentLength > MAX_ISLAND_BODY_BYTES) {
    if (contentLength <= MAX_ISLAND_DRAIN_BYTES) {
      await drainBody(event)
    }
    throw createError({ statusCode: 413, statusMessage: 'Island request body too large' })
  }

  // Stream with a running byte count rather than buffering: a chunked request carries no
  // `content-length`, so the header check alone can't bound an unbounded body.
  let received = 0
  let raw = ''
  let overflowed = false
  const stream = getRequestWebStream(event)
  if (stream) {
    const decoder = new TextDecoder()
    // Read through a reader rather than `for await`: async iteration of a `ReadableStream` is
    // a runtime extension, not part of the stream spec, so it is absent on some deploy targets.
    const reader = (stream as ReadableStream<Uint8Array>).getReader()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) { break }
        received += value.byteLength
        // A body without `content-length` is only drained up to the same cap as a declared one.
        if (received > MAX_ISLAND_DRAIN_BYTES) {
          if (event.web?.request?.body) {
            await reader.cancel()
          } else {
            // Cancelling the stream h3 creates for a Node request makes its listeners throw.
            event.node.req.removeAllListeners('data')
            event.node.req.pause()
            setResponseHeaders(event, { connection: 'close' })
          }
          throw createError({ statusCode: 413, statusMessage: 'Island request body too large' })
        }
        if (received > MAX_ISLAND_BODY_BYTES) {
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
    throw createError({ statusCode: 413, statusMessage: 'Island request body too large' })
  }
  if (!raw) {
    return {} as NuxtIslandContext
  }
  if (exceedsMaxDepth(raw)) {
    throw createError({ statusCode: 400, statusMessage: 'Island request body too deeply nested' })
  }

  return destr<NuxtIslandContext>(raw) || {} as NuxtIslandContext
}

async function getIslandContext (event: H3Event): Promise<NuxtIslandContext> {
  let url = event.path || ''
  const islandPath = url.replace(/\?.*$/, '')
  if (import.meta.prerender && event.path && await islandPropCache!.hasItem(islandPath)) {
    // for prerender, the original request URL (with query) is rehydrated from cache
    // so that re-renders of the same island path use the original props
    url = await islandPropCache!.getItem(islandPath) as string
  }

  if (!url.startsWith(ISLAND_PATH_PREFIX)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid island request path' })
  }

  const componentParts = url.substring(ISLAND_PATH_PREFIX.length).replace(ISLAND_SUFFIX_RE, '').split('_')
  const hashId = componentParts.length > 1 ? componentParts.pop() : undefined
  const componentName = componentParts.join('_')

  if (!componentName || !VALID_COMPONENT_NAME_RE.test(componentName)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid island component name' })
  }

  const rawContext = event.method === 'GET' ? getQuery<NuxtIslandContext>(event) : await readGuardedIslandBody(event)
  const serializedProps = typeof rawContext?.props === 'string' ? rawContext.props : '{}'

  // Bound the props string before parsing/hashing (GET carries them in the query, not the
  // guarded body).
  if (exceedsMaxBytes(serializedProps)) {
    throw createError({ statusCode: 413, statusMessage: 'Island request props too large' })
  }
  if (exceedsMaxDepth(serializedProps)) {
    throw createError({ statusCode: 400, statusMessage: 'Island request props too deeply nested' })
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
    throw createError({ statusCode: 400, statusMessage: 'Invalid island request props' })
  }
  const parsedProps = filterIslandProps(parsed)

  // Bind the response to the URL: a request whose URL-resident `hashId` does not match
  // the actual (name, props, context) is rejected.
  const expectedHash = getIslandHash({ name: componentName, props: parsedProps, context: clientContext })
  if (!hashId || hashId !== expectedHash) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid island request hash' })
  }

  // A `template` prop is only executable with the runtime compiler bundled, so this reject
  // (which would otherwise trip on legitimate data keyed `template`) is scoped to it.
  if (runtimeCompiler && findUnsafeIslandPropKey(parsedProps)) {
    // The detail goes to the server console; echoing it would confirm to an unauthenticated
    // caller that the runtime compiler is bundled.
    if (import.meta.dev) {
      serverDiagnostics.NUXT_E8005()
    }
    throw createError({ statusCode: 400, statusMessage: 'Invalid island request props' })
  }

  const renderURL = typeof rawContext?.url === 'string' ? rawContext.url : '/'
  // route rules resolve the dot segments of a path that vue-router matches as written
  if (URL_DOT_SEGMENT_RE.test(renderURL.replace(URL_SEARCH_RE, ''))) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid island request url' })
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
