import type { NuxtRequestEvent } from '@nuxt/schema'
import { SESSIONS, mergeCacheControl, mergeHeaders } from 'nuxt/internal/renderer/headers'

import { setEventRouteRules } from './event.ts'
import type { MatchRouteRules } from './renderer.ts'

/** A `nuxt` server handler, as the default export of the module registered for it. */
export type ServerHandlerFunction = (event: NuxtRequestEvent) => unknown

/** The data of a route in the matcher the build compiled from the server handlers. */
export interface ServerHandlerRoute {
  /** The method the route was registered for, or `''` for any method. */
  method: string
  handlers: ServerHandlerFunction[]
  /** Whether a request the handlers leave unanswered is passed on to the renderer. */
  fallthrough?: boolean
}

/** The compiled matcher, looked up with an upper-case method and a path relative to the base URL. */
export type FindServerHandler = (method: string, path: string) => { data: ServerHandlerRoute, params?: Record<string, string> } | undefined

/** A handler that imports its module on first use. */
export function lazyServerHandler (load: () => Promise<{ default: ServerHandlerFunction }>): ServerHandlerFunction {
  let handler: Promise<ServerHandlerFunction> | undefined
  return async (event) => {
    handler ||= load().then(module => module.default, (error) => {
      handler = undefined
      throw error
    })
    return (await handler)(event)
  }
}

/**
 * Respond to a request with the server handler it matches, or return `undefined` to pass it
 * on to the renderer. `path` is the request path relative to the base URL, and `rules` are
 * the route rules matched for the request. Their headers are set on `event.res` before a
 * handler runs.
 */
export async function callServerHandler (findRoute: FindServerHandler, event: NuxtRequestEvent, path: string, rules: ReturnType<MatchRouteRules>): Promise<Response | undefined> {
  const route = matchRoute(findRoute, event.req.method.toUpperCase(), path)
  if (!route) { return }

  event.context.params = route.params || {}
  setEventRouteRules(event, rules)
  for (const name in rules.headers) {
    event.res.headers.set(name, rules.headers[name]!)
  }
  for (const handler of route.data.handlers) {
    const result = await handler(event)
    if (route.data.fallthrough && isUnanswered(result)) {
      if (result instanceof Response) {
        result.body?.cancel().catch(() => {})
      }
      continue
    }
    return toResponse(result, event)
  }
}

function matchRoute (findRoute: FindServerHandler, method: string, path: string): ReturnType<FindServerHandler> {
  if (method === 'HEAD') {
    const route = findRoute('HEAD', path)
    return route?.data.method ? route : findRoute('GET', path)
  }
  return findRoute(method, path)
}

function isUnanswered (result: unknown): boolean {
  return result === undefined || (result instanceof Response && result.status === 404)
}

const NULL_BODY_STATUSES = new Set([204, 205, 304])
const JSON_CONTENT_TYPE = 'application/json;charset=UTF-8'

/**
 * The response for what a handler returned: a `Response` as it is, binary data, streams and
 * strings as the body, and any other value serialised as JSON. Headers set on `event.res`
 * take precedence over the ones the value carries. A returned error is thrown.
 */
function toResponse (result: unknown, event: NuxtRequestEvent): Response {
  if (result instanceof Error) {
    throw result
  }
  if (result instanceof Response) {
    if (event.res.headers.keys().next().done) {
      return result
    }
    if ((event as { [SESSIONS]?: unknown })[SESSIONS]) { mergeCacheControl(event.res.headers, result.headers) }
    return new Response(result.body, {
      status: result.status,
      statusText: result.statusText,
      headers: mergeHeaders(new Headers(result.headers), event.res.headers),
    })
  }

  const status = event.res.status || 200
  const headers = new Headers()
  let body: BodyInit | null = null
  if (typeof result === 'string' || isBodyInit(result)) {
    body = result
  } else if (result !== undefined && result !== null) {
    headers.set('content-type', JSON_CONTENT_TYPE)
    body = typeof result === 'bigint' ? result.toString() : JSON.stringify(result)
  }
  return new Response(NULL_BODY_STATUSES.has(status) ? null : body, {
    status,
    statusText: event.res.statusText,
    headers: mergeHeaders(headers, event.res.headers),
  })
}

function isBodyInit (value: unknown): value is BodyInit {
  return value instanceof ReadableStream || value instanceof ArrayBuffer || ArrayBuffer.isView(value)
    || value instanceof Blob || value instanceof FormData || value instanceof URLSearchParams
}
