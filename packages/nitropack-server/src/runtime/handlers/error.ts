import { joinURL, withQuery, withoutBase } from 'ufo'
import type { NitroErrorHandler } from 'nitropack/types'
import { appendResponseHeader, getResponseHeader, isError, send, setResponseHeader, setResponseHeaders, setResponseStatus } from 'h3'
import type { H3Event } from 'h3'
import type { DevErrorReport } from 'nuxt/internal/dev-error'
import type { NuxtRequestContext } from 'nuxt/schema'
import type { SerializedErrorCause } from '#app/types'

import { useNitroApp, useRuntimeConfig } from 'nitropack/runtime'
import { NUXT_INLINE_ERROR_RENDERING } from 'nuxt/internal/renderer-config'
import { SSR_ERROR_PARAM, encodeSSRError } from 'nuxt/internal/renderer/error'
import { hasCacheDirective, keepDocumentDirectives } from 'nuxt/internal/renderer/headers'
import type { SSRErrorInput } from 'nuxt/internal/renderer/error'
import { getServedBaseURL } from '../utils/base-url'
import { isJsonRequest } from '../utils/error'
import { getFetchedRequestContext } from '../utils/event'
import { applyPrerenderHints } from '../utils/prerender'
import { errorCacheControl, ruleCacheControl, setErrorCacheControl, withSessionCacheControl } from '../utils/cache-control'

export default <NitroErrorHandler> async function errorhandler (error, event, { defaultHandler }) {
  if (event.handled) {
    return
  }

  // Skip SSR error rendering if we're already inside one, to avoid recursion.
  const isRenderingError = !!(event.context.nuxt?.['~rendering-error'] || getFetchedRequestContext(event)?.['~rendering-error'])

  let devError: DevErrorReport | undefined
  let errorCause: SerializedErrorCause | undefined
  if (import.meta.dev) {
    const errorChannel = await import('#internal/nuxt/error-channel')
    // a handled client error (a 404, a failed validation) is the app working as intended,
    // unless the app threw a bare value that was given a status on its way here
    // branded rather than `instanceof`, so an error raised against another copy of h3
    // still reads as an HTTP error
    const isHTTPError = isError(error)
    const isExpected = !error.unhandled && isHTTPError && (error.statusCode || 500) < 500 && !(THROWN_VALUE in error)
    devError = await errorChannel.observeDevError(error, event, {
      expected: isExpected,
      publish: !isRenderingError && !import.meta.test,
      print: !isRenderingError && (error.unhandled ?? !isHTTPError),
    })
    errorCause = errorChannel.serializeErrorCause(error.cause)
  }

  // a cached module evaluation rethrows the same error, so it must still parse as a stack
  const stacks = import.meta.dev ? snapshotStacks(error) : undefined

  // with inline error rendering, page errors never reach this handler
  if (NUXT_INLINE_ERROR_RENDERING || isJsonRequest(event)) {
    // in development, let Nitro render and log a JSON error the report has not been printed for
    if (import.meta.dev && !devError && !NUXT_INLINE_ERROR_RENDERING) {
      return
    }
    const { headers: { 'cache-control': _, ...headers }, status, statusText, body } = await defaultHandler(error, event, { json: true, silent: !!devError })
    stacks?.restore()
    setResponseHeaders(event, headers)
    setErrorHeaders(event, error)
    setErrorCacheControl(event, error)
    if (!NUXT_INLINE_ERROR_RENDERING) {
      appendVary(event, 'accept, sec-fetch-mode')
    }
    setResponseStatus(event, status, statusText)
    return send(event, typeof body === 'string' ? body : JSON.stringify(toJSONErrorBody(error, body, status, statusText), null, 2))
  }

  // invoke default Nitro error handler (which will log appropriately if required)
  const defaultRes = await defaultHandler(error, event, { json: true, silent: import.meta.dev && !!devError })
  stacks?.restore()

  // the render that failed may have collected hints before it threw
  if (import.meta.prerender) {
    applyPrerenderHints(event)
  }

  // let Nitro handle redirect if appropriate
  const status = (error as any).status || error.statusCode || 500
  if (status === 404 && defaultRes.status === 302) {
    setResponseHeaders(event, defaultRes.headers)
    appendVary(event, 'accept, sec-fetch-mode')
    setResponseStatus(event, defaultRes.status, defaultRes.statusText)
    return send(event, JSON.stringify(defaultRes.body, null, 2))
  }

  if (import.meta.dev && typeof defaultRes.body !== 'string' && Array.isArray(defaultRes.body.stack)) {
    // normalize to string format expected by nuxt `error.vue`
    defaultRes.body.stack = defaultRes.body.stack.join('\n')
  }

  const errorObject = defaultRes.body as SSRErrorInput & { url: string }
  const url = new URL(errorObject.url)
  url.pathname = withoutBase(url.pathname, getServedBaseURL(useRuntimeConfig(event)))
  errorObject.url = url.href
  errorObject.status = defaultRes.status
  // add default server message (keep sanitized for unhandled errors)
  errorObject.message = error.unhandled
    ? (errorObject.message || 'Server Error')
    : (error.message || errorObject.message || 'Server Error')
  // we will be rendering this error internally so we can pass along the error.data safely
  if (!error.unhandled) {
    errorObject.data ||= error.data
  }
  errorObject.statusText ||= (error as any).statusText || error.statusMessage
  // `fatal` is Nuxt-only, so Nitro's error body does not carry it
  errorObject.fatal = error.fatal ?? false

  delete defaultRes.headers['content-type'] // this would be set to application/json
  delete defaultRes.headers['content-security-policy'] // this would disable JS execution in the error page
  delete defaultRes.headers['cache-control']

  setResponseHeaders(event, defaultRes.headers)
  setErrorHeaders(event, error)
  const sentCacheControl = getResponseHeader(event, 'cache-control') ?? ruleCacheControl(event)
  setErrorCacheControl(event, error)
  appendVary(event, 'accept, sec-fetch-mode')

  if (!isRenderingError) {
    event.context.nuxt = { ...event.context.nuxt, '~rendering-error': true }
  }

  // HTML response (via SSR)
  const res = isRenderingError
    ? null
    : await useNitroApp().localFetch(
        withQuery(joinURL(getServedBaseURL(useRuntimeConfig(event)), '/__nuxt_error'), { [SSR_ERROR_PARAM]: encodeSSRError(errorObject) }),
        {
          headers: event.headers,
          redirect: 'manual',
          context: {
            nuxt: {
              '~rendering-error': true,
              ...(errorCause !== undefined && { '~error-cause': errorCause }),
            } satisfies NuxtRequestContext,
          },
        },
      ).catch(() => null)

  if (event.handled) { return }

  // Fallback to static rendered error page
  if (!res) {
    setResponseHeader(event, 'Content-Type', 'text/html;charset=UTF-8')

    if (import.meta.dev && isRenderingError) {
      setResponseHeader(event, ERROR_PAGE_HEADER, '1')
    } else if (import.meta.dev && devError) {
      const body = await devError.page().catch(() => undefined)
      if (body) {
        return send(event, body)
      }
    }

    const { template } = await import('nuxt/internal/renderer/error-template')
    if (import.meta.dev) {
      // TODO: Support `message` in template
      (errorObject as any).description = errorObject.message
    }
    return send(event, template(errorObject))
  }

  let html = await res.text()
  for (const [header, value] of res.headers.entries()) {
    if (header === ERROR_PAGE_HEADER) { continue }
    // the error page's `cache-control` applies when neither the response nor its route rule has one,
    // or when the error page itself rules out caching more strictly (such as `no-store` or a session)
    if (header === 'cache-control') {
      const current = sentCacheControl === undefined ? undefined : String(sentCacheControl)
      if (
        sentCacheControl === undefined
        || (hasCacheDirective(value, 'no-store') && !hasCacheDirective(current, 'no-store'))
        || (hasCacheDirective(value, 'private') && !hasCacheDirective(current, 'no-store') && !hasCacheDirective(current, 'private'))
      ) {
        setResponseHeader(event, header, errorCacheControl(value))
      }
      continue
    }
    if (header === 'vary') {
      appendVary(event, value)
      continue
    }
    // the error render's own prerender hints add to the ones already on this response
    if (header === 'set-cookie' || header === 'x-nitro-prerender') {
      appendResponseHeader(event, header, value)
      continue
    }
    setResponseHeader(event, header, header.startsWith('content-security-policy') ? keepDocumentDirectives(value, getResponseHeader(event, header)?.toString()) : value)
  }
  setResponseStatus(event, res.status && res.status !== 200 ? res.status : defaultRes.status, res.statusText || defaultRes.statusText)

  if (import.meta.dev && !import.meta.test && devError && typeof html === 'string') {
    try {
      html = res.headers.has(ERROR_PAGE_HEADER)
        // the app's own error page did not render, so the report is the page
        ? await devError.page()
        : await devError.overlay(html)
    } catch {
      // the overlay is a development aid; never let it replace the real error
    }
  }

  return send(event, html)
}

/** The stacks of an error and its causes as raised, before Nitro rewrites them. */
function snapshotStacks (error: unknown): { restore: () => void } {
  const stacks: [Error, string | undefined][] = []
  const seen = new Set<unknown>()
  for (let current = error; current instanceof Error && !seen.has(current); current = current.cause) {
    seen.add(current)
    stacks.push([current, current.stack])
  }
  return {
    restore () {
      for (const [target, stack] of stacks) {
        if (target.stack !== stack) {
          try {
            Object.defineProperty(target, 'stack', { value: stack, writable: true, configurable: true })
          } catch {
            // a frozen error keeps the rewritten stack
          }
        }
      }
    },
  }
}

/**
 * The JSON body of an error response, with its status under both h3 majors' names. An error
 * the app raised keeps its message and data, even when fatal.
 */
function toJSONErrorBody (error: { message: string, data?: unknown, unhandled?: boolean }, body: Record<string, unknown>, status: number, statusText?: string): Record<string, unknown> {
  return {
    ...body,
    status,
    statusText,
    ...!error.unhandled && { message: error.message, data: error.data },
  }
}

/** Send the headers of an error the app raised. */
function setErrorHeaders (event: H3Event, error: { headers?: unknown, unhandled?: boolean }): void {
  if (error.unhandled || !error.headers) { return }
  const headers = new Headers(error.headers as HeadersInit)
  for (const [name, value] of withSessionCacheControl(event, headers) || headers) {
    if (name === 'set-cookie') {
      appendResponseHeader(event, name, value)
    } else {
      setResponseHeader(event, name, value)
    }
  }
}

/** Set on an error created from a thrown value that was not an `Error`. */
const THROWN_VALUE = Symbol.for('nuxt:dev:thrown')

/** Set when the app's own error page could not render. */
const ERROR_PAGE_HEADER = 'x-nuxt-error-page'

/**
 * Add `value`'s tokens to the response `vary` header, keeping any already
 * present. `*` absorbs everything else, since it means the response varies on
 * all headers.
 */
function appendVary (event: H3Event, value: string): void {
  const incoming = parseVary(value)
  if (!incoming.length) {
    return
  }
  const existing = parseVary(getResponseHeader(event, 'vary'))
  if (existing.includes('*')) {
    return
  }
  if (incoming.includes('*')) {
    setResponseHeader(event, 'vary', '*')
    return
  }
  const merged = existing.slice()
  for (const token of incoming) {
    if (!merged.includes(token)) {
      merged.push(token)
    }
  }
  setResponseHeader(event, 'vary', merged.join(', '))
}

function parseVary (value: number | string | string[] | undefined): string[] {
  const tokens = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : []
  return tokens.map(token => token.trim().toLowerCase()).filter(Boolean)
}
