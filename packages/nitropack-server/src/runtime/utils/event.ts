import { createError, getRequestHost, getRequestProtocol, getRequestURL, readRawBody } from 'h3'
import type { H3Event } from 'h3'
import type { RendererEvent } from 'nuxt/internal/renderer/runtime'
import type { NuxtRequestContext, RequestEvent } from 'nuxt/schema'

const ENC_PIPE_RE = /%7C/g
const ENC_BRACKET_OPEN_RE = /%5B/g
const ENC_BRACKET_CLOSE_RE = /%5D/g
const ENC_ENC_SLASH_RE = /%252F/gi
const HASH_RE = /#/g
const QUESTION_MARK_RE = /\?/g
const DOT_SEGMENT_RE = /(?:^|\/)\.{1,2}(?:\/|$)/

// h3 decodes the path, apart from `%2F`, and vue-router expects an encoded path
function encodeEventPath (path: string): string {
  const queryIndex = path.indexOf('?')
  if (queryIndex === -1) { return encodeVueRouterPath(path) }
  return encodeVueRouterPath(path.slice(0, queryIndex)) + path.slice(queryIndex)
}

// Kept in sync with `unrouting`, which encodes the static segments of route records with the
// same steps. The inputs differ, though: unrouting encodes a filename token, where `%` is a
// literal character, while this encodes an already-decoded URL path, where `%25` means an
// encoded percent. They agree on `&`, `+`, `[`, `]` and `%2F`, and diverge on `%25`, so a page
// file with a literal `%` in its name does not round-trip: h3 v1 decodes requests for both
// `/100%25` and `/100%2525` to the same `event.path`, so the two cannot be told apart here.
function encodeVueRouterPath (path: string): string {
  return encodeURI(path)
    .replace(ENC_PIPE_RE, '|')
    .replace(ENC_BRACKET_OPEN_RE, '[')
    .replace(ENC_BRACKET_CLOSE_RE, ']')
    .replace(HASH_RE, '%23')
    .replace(QUESTION_MARK_RE, '%3F')
    .replace(ENC_ENC_SLASH_RE, '%2F')
}

/**
 * The response headers of an h3 v1 event, in the shape the renderer writes them in.
 *
 * Backed by the node response rather than a copy of it, so a header the app sets through
 * h3 and a header the renderer sets are the same header, and both are sent.
 */
class NodeResponseHeaders {
  private res: H3Event['node']['res']

  constructor (res: H3Event['node']['res']) {
    this.res = res
  }

  get (name: string): string | null {
    const value = this.res.getHeader(name)
    if (value === undefined) { return null }
    return Array.isArray(value) ? value.join(', ') : String(value)
  }

  has (name: string): boolean {
    return this.res.hasHeader(name)
  }

  set (name: string, value: string): void {
    this.res.setHeader(name, value)
  }

  append (name: string, value: string): void {
    const existing = this.res.getHeader(name)
    if (existing === undefined) {
      this.res.setHeader(name, value)
      return
    }
    this.res.setHeader(name, Array.isArray(existing) ? [...existing, value] : [String(existing), value])
  }

  delete (name: string): void {
    this.res.removeHeader(name)
  }

  getSetCookie (): string[] {
    const value = this.res.getHeader('set-cookie')
    if (value === undefined) { return [] }
    return Array.isArray(value) ? value.map(String) : [String(value)]
  }

  * entries (): IterableIterator<[string, string]> {
    const headers = this.res.getHeaders()
    for (const name of Object.keys(headers).sort()) {
      const value = headers[name]
      if (value === undefined) { continue }
      if (name === 'set-cookie' && Array.isArray(value)) {
        for (const entry of value) {
          yield [name, entry]
        }
      } else {
        yield [name, Array.isArray(value) ? value.join(', ') : String(value)]
      }
    }
  }

  * keys (): IterableIterator<string> {
    for (const [name] of this.entries()) {
      yield name
    }
  }

  * values (): IterableIterator<string> {
    for (const [, value] of this.entries()) {
      yield value
    }
  }

  forEach (callback: (value: string, name: string, parent: Headers) => void, thisArg?: unknown): void {
    for (const [name, value] of this.entries()) {
      callback.call(thisArg, value, name, this as unknown as Headers)
    }
  }

  [Symbol.iterator] (): IterableIterator<[string, string]> {
    return this.entries()
  }
}

const WEB_PROPERTIES = new Set(['req', 'res', 'url', '~app'])

const PAYLOAD_METHODS = new Set(['PATCH', 'POST', 'PUT', 'DELETE'])

const BODY_READ_METHODS = new Set(['arrayBuffer', 'blob', 'bytes', 'formData', 'json', 'text'])

const RAW_BODY = Symbol.for('h3RawBody')

interface RequestBody {
  read (): Promise<Uint8Array<ArrayBuffer>>
  stream (): ReadableStream<Uint8Array<ArrayBuffer>>
}

const requestBodies = new WeakMap<object, RequestBody>()

/**
 * The request in the web-standard shape, with every read of its body served from the bytes
 * h3 v1 caches on the node request.
 *
 * A body read here and a `readBody(event)` elsewhere in the same request therefore resolve
 * to the same bytes whichever happens first, and reading the request twice - directly, from
 * a clone, or as a stream - resolves the same bytes each time rather than the second read
 * finding a stream the first has drained.
 */
function toWebRequest (event: H3Event): Request {
  const existing = (event as { web?: { request?: Request } }).web?.request
  if (existing) {
    return existing
  }

  const method = event.method
  const url = getRequestURL(event, { xForwardedProto: false })
  if (!PAYLOAD_METHODS.has(method)) {
    return new Request(url, { method, headers: event.headers, signal: toRequestSignal(event) })
  }

  const request = new Request(url, {
    method,
    headers: event.headers,
    body: getRequestBody(event).stream(),
    signal: toRequestSignal(event),
    // @ts-expect-error undici option, required to send a stream body
    duplex: 'half',
  })

  const copy = () => getRequestBody(event).read().then(body => new Response(body, { headers: request.headers }))

  const buffered: Request = new Proxy(request, {
    get (target, property) {
      if (property === 'bodyUsed') {
        return false
      }
      if (property === 'body') {
        return getRequestBody(event).stream()
      }
      if (property === 'clone') {
        return () => buffered
      }
      if (typeof property === 'string' && BODY_READ_METHODS.has(property)) {
        return () => copy().then(response => response[property as 'text']())
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })

  return buffered
}

/**
 * Aborts when the client disconnects before the response is finished, the same moment an h3 v1
 * handler would catch with `event.node.req.on('close')`.
 */
function toRequestSignal (event: H3Event): AbortSignal {
  const controller = new AbortController()
  const res = event.node?.res
  if (typeof res?.once === 'function') {
    res.once('close', () => {
      if (!res.writableFinished) {
        controller.abort()
      }
    })
  }
  return controller.signal
}

/**
 * The body of the request, shared by every view of it and by h3's own body helpers.
 *
 * An unread node request is read incrementally, only as far as a read of the body has
 * requested, and the chunks are kept so that later reads resolve the same bytes. A body h3
 * has already read, or one the request carries in memory, is served from h3.
 */
function getRequestBody (event: H3Event): RequestBody {
  const req = event.node.req as H3Event['node']['req'] & Record<PropertyKey, unknown>
  let body = requestBodies.get(req)
  if (!body) {
    const hasBody = Number.parseInt(req.headers['content-length'] || '') || /\bchunked\b/i.test(String(req.headers['transfer-encoding'] ?? ''))
    const readByH3 = event._requestBody || req[RAW_BODY] || req.rawBody || req.body
    body = hasBody && !readByH3 ? toIncrementalBody(req) : toRawBody(event)
    requestBodies.set(req, body)
  }
  return body
}

function toRawBody (event: H3Event): RequestBody {
  const read = () => readRawBody(event, false).then(body => body ? new Uint8Array(body) : new Uint8Array())
  return {
    read,
    stream: () => new ReadableStream({
      async pull (controller) {
        const body = await read()
        if (body.byteLength) {
          controller.enqueue(body)
        }
        controller.close()
      },
    }, { highWaterMark: 0 }),
  }
}

function toIncrementalBody (req: H3Event['node']['req']): RequestBody {
  const chunks: Buffer[] = []
  let source: AsyncIterator<Buffer> | undefined
  let done = false
  let pending: Promise<void> | undefined

  const readChunk = () => (pending ??= (source ??= req[Symbol.asyncIterator]()).next().then((result) => {
    if (result.done) {
      done = true
    } else {
      chunks.push(result.value)
    }
  }).finally(() => {
    pending = undefined
  }))

  const readAll = async () => {
    while (!done) {
      await readChunk()
    }
    return Buffer.concat(chunks)
  }

  Object.defineProperty(req, RAW_BODY, { configurable: true, get: readAll })

  return {
    read: () => readAll().then(body => new Uint8Array(body)),
    stream: () => {
      let index = 0
      return new ReadableStream({
        async pull (controller) {
          while (index >= chunks.length && !done) {
            await readChunk()
          }
          if (index < chunks.length) {
            controller.enqueue(new Uint8Array(chunks[index++]!))
          } else {
            controller.close()
          }
        },
      }, { highWaterMark: 0 })
    },
  }
}

export const PORTABLE_EVENT = '~portable'

const portableEvents = new WeakMap<H3Event, RequestEvent>()

export interface EventViewOptions {
  /** Replaces how `url` is derived from the event's path. */
  resolveURL?: () => URL
  /** Read and write the node response members `res` does not define on the node response. */
  nodeResponse?: boolean
}

/**
 * The event a `nuxt/server` handler is given, in the web-standard shape.
 *
 * Both shapes are served from one object: `req`, `res`, `url` and `~app` resolve to the web
 * view, everything else to the h3 v1 event, so h3's own helpers work on it too (they read
 * `event.node`, not its deprecated `req`/`res` aliases). Cached per event, with the web view
 * built on first access.
 */
export function toPortableEvent (event: H3Event, options: EventViewOptions = {}): RequestEvent {
  const cached = portableEvents.get(event)
  if (cached) { return cached }

  let web: RendererEvent | undefined
  const portable = new Proxy(event, {
    get (target, property) {
      if (property === PORTABLE_EVENT) {
        return true
      }
      return WEB_PROPERTIES.has(property as string)
        ? (web ??= toWebView(event, options))[property as keyof RendererEvent]
        : Reflect.get(target, property, target)
    },
    set (target, property, value) {
      if (property === 'url') {
        (web ??= toWebView(event, options)).url = value
        return true
      }
      return Reflect.set(target, property, value, target)
    },
    has (target, property) {
      return WEB_PROPERTIES.has(property as string) || Reflect.has(target, property)
    },
  }) as unknown as RequestEvent

  portableEvents.set(event, portable)

  return portable
}

/**
 * The Nuxt context a request nitro made to itself was fetched with: `node-mock-http` carries
 * it on the mock request rather than in the h3 event's own context. A request that arrives
 * over the network has none, whoever sent it.
 */
export function getFetchedRequestContext (event: H3Event): NuxtRequestContext | undefined {
  return (event.node.req as { __unenv__?: { nuxt?: NuxtRequestContext } }).__unenv__?.nuxt
}

/**
 * The event the SSR renderer reads, which reaches the h3 v1 event itself through `~app`.
 * Of the Nuxt context a request nitro made to itself was fetched with, only the error render
 * flag and the cause of the error being rendered carry over.
 *
 * Paths with `.` or `..` segments 404, as `url` would resolve them to a page other than the
 * one `event.path` names.
 */
export function toRequestEvent (event: H3Event, options: Pick<EventViewOptions, 'nodeResponse'> = {}): RendererEvent {
  const queryIndex = event.path.indexOf('?')
  if (DOT_SEGMENT_RE.test(queryIndex === -1 ? event.path : event.path.slice(0, queryIndex))) {
    throw createError({ statusCode: 404, statusMessage: 'Page Not Found' })
  }

  const requestEvent = toWebView(event, options)

  const fetched = getFetchedRequestContext(event)
  if (fetched?.['~rendering-error']) {
    event.context.nuxt = {
      '~rendering-error': true,
      ...fetched['~error-cause'] !== undefined && { '~error-cause': fetched['~error-cause'] },
      ...event.context.nuxt,
    }
  }

  return requestEvent
}

// assigned through `pathname`, as a path starting with `//` would otherwise be read as a host
function resolveEventURL (event: H3Event): URL {
  const url = new URL(`${getRequestProtocol(event, { xForwardedProto: false })}://${getRequestHost(event)}`)
  const path = encodeEventPath(event.path)
  const queryIndex = path.indexOf('?')
  url.pathname = queryIndex === -1 ? path : path.slice(0, queryIndex)
  url.search = queryIndex === -1 ? '' : path.slice(queryIndex)
  url.hash = ''
  return url
}

function withNodeResponse<T extends object> (res: T, nodeRes: H3Event['node']['res']): T {
  return new Proxy(res, {
    get (target, property) {
      if (property in target) { return Reflect.get(target, property) }
      const value = Reflect.get(nodeRes, property)
      return typeof value === 'function' ? value.bind(nodeRes) : value
    },
    set (target, property, value) {
      return property in target ? Reflect.set(target, property, value) : Reflect.set(nodeRes, property, value)
    },
    has: (target, property) => property in target || property in nodeRes,
  })
}

/**
 * Describe an h3 v1 event in the web-standard shape, rather than adapting it in place, as
 * nitro's own hooks and handlers keep reading `event.req` and `event.res` as the node request
 * and response.
 *
 * Everything is resolved on access, `url` follows the event's path, and the response is backed by the node response rather
 * than a copy of it, so a header the application sets through h3 and a header the renderer
 * sets are the same header.
 */
function toWebView (event: H3Event, options: EventViewOptions): RendererEvent {
  const { resolveURL = () => resolveEventURL(event), nodeResponse } = options
  const node = event.node
  let request: Request | undefined
  let url: URL | undefined
  let urlPath: string | undefined
  const webRes = {
    get status () {
      return node.res.statusCode
    },
    set status (status: number) {
      node.res.statusCode = status
    },
    get statusText () {
      return node.res.statusMessage
    },
    set statusText (statusText: string) {
      node.res.statusMessage = statusText
    },
    headers: new NodeResponseHeaders(node.res) as unknown as Headers,
  }
  const res = nodeResponse ? withNodeResponse(webRes, node.res) : webRes
  const requestEvent = {
    context: event.context,
    res,
    get req () {
      return (request ??= toWebRequest(event))
    },
    get url () {
      if (!url || urlPath !== event.path) {
        url = resolveURL()
        urlPath = event.path
      }
      return url
    },
    // the renderer rewrites the URL when a payload request renders the page it belongs to
    set url (value: URL) {
      event._path = node.req.url = value.pathname + value.search
      url = value
      urlPath = event.path
    },
  } as RendererEvent

  // read through `appEvent()`: the application and the render hooks receive the portable
  // event, which h3 v1 helpers accept as well
  requestEvent['~app'] = toPortableEvent(event, { nodeResponse }) as RendererEvent['~app']

  return requestEvent
}
