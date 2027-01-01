import { withQuery } from 'ufo'
import type { NitroErrorHandler } from 'nitro/types'
import type { H3Event } from 'nitro/h3'
import { HTTPError } from 'nitro/h3'
import { FastURL } from 'srvx'
import type { DevErrorReport } from 'nuxt/internal/dev-error'
import type { SerializedErrorCause } from '#app/types'
import { serverFetch } from 'nitro'

import { appendVary, isJsonRequest } from 'nuxt/internal/renderer/error'
import { SESSIONS, hasCacheDirective, keepDocumentDirectives, mergeCacheControl } from 'nuxt/internal/renderer/headers'
import { NUXT_ERROR_SIGNATURE, errorPageQuery, toJSONErrorBody } from '#internal/nuxt/host'
import type { SSRErrorInput } from '../host/nuxt4'
import { NUXT_INLINE_ERROR_RENDERING } from 'nuxt/internal/renderer-config'
import { withBaseURL } from '../utils/base'
import { applyPrerenderHints } from '../utils/prerender'
import { arrivalRequest } from '../utils/arrival-request'
import { errorCacheControl, ruleCacheControl } from '../utils/cache-control'
import { legacyCompat, legacyResponseHeaders, toLegacyError } from '#nuxt-compat/runtime'

export default <NitroErrorHandler> async function errorhandler (error, event, options) {
  const response = await renderError(error, event, options)
  const headers = new Headers(error.headers)
  const cacheControl = response.headers.get('cache-control')
  const fromError = headers.get('cache-control')
  const hasSession = Boolean((event as { [SESSIONS]?: unknown })[SESSIONS] || (event.req as { [SESSIONS]?: unknown })[SESSIONS])
  if (fromError && (hasSession || cacheControl === 'private') && mergeCacheControl(response.headers, headers)) {
    return response
  }
  // a cacheable `cache-control`, such as that of a route rule or a public asset directory, is for what it serves
  response.headers.set('cache-control', fromError || errorCacheControl(cacheControl ?? ruleCacheControl(event as H3Event)))
  return response
}

async function renderError (...[_error, event, { defaultHandler }]: Parameters<NitroErrorHandler>): Promise<Response> {
  // recovering an h3 v1 error by shape is only correct where v2 code exists: h3's scrubbing
  // of a foreign error is what stops a rethrown upstream payload from choosing this app's
  // status. The flag is baked in at build time, so this branch is not emitted otherwise.
  const error = legacyCompat ? toLegacyError(_error) as typeof _error : _error

  // an inner failure has already been logged and published by the outer request
  const isRenderingError = !!(event as H3Event).context.nuxt?.['~rendering-error']

  let devError: DevErrorReport | undefined
  let errorCause: SerializedErrorCause | undefined
  if (import.meta.dev) {
    const errorChannel = await import('#internal/nuxt/error-channel')
    // a handled client error (a 404, a failed validation) is the app working as intended,
    // unless the app threw a bare value that was given a status on its way here
    const isExpected = !error.unhandled && HTTPError.isError(error) && (error.status || 500) < 500 && !(THROWN_VALUE in error)
    devError = await errorChannel.observeDevError(error, event as H3Event, {
      expected: isExpected,
      publish: !isRenderingError && !import.meta.test,
      print: !isRenderingError && (error.unhandled ?? !HTTPError.isError(error)),
    })
    errorCause = errorChannel.serializeErrorCause(error.cause)
  }

  // invoke default Nitro error handler (which will log appropriately if required)
  const stacks = import.meta.dev ? snapshotStacks(error) : undefined
  const defaultRes = await defaultHandler(error, event, { json: true, silent: import.meta.dev && !!devError })
  // a cached module evaluation rethrows the same error, so it must still parse as a stack
  stacks?.restore()
  // Nitro responds to an unhandled error with a 500; a thrown value wrapped by Nuxt keeps its status
  if (error.unhandled && NUXT_ERROR_SIGNATURE in error && error.status >= 400 && error.status <= 599) {
    defaultRes.status = error.status
    if (defaultRes.body && typeof defaultRes.body === 'object') {
      defaultRes.body.status = error.status
    }
  }

  // return Nitro response + our headers for redirects and JSON responses
  const status = error.status || 500
  const headers = new Headers(error.headers)
  const setCookies = new Set(headers.getSetCookie())
  const responseHeaders = (event as H3Event).context.nuxt?.['~response-headers']
  if (responseHeaders) {
    mergeHeaders(headers, responseHeaders, setCookies)
  }
  if (!NUXT_INLINE_ERROR_RENDERING) {
    appendVary(headers, 'accept, sec-fetch-mode')
  }
  if (import.meta.prerender && 'context' in event) {
    applyPrerenderHints(event as H3Event, headers)
  }
  // with inline error rendering, page errors never reach this handler
  if (NUXT_INLINE_ERROR_RENDERING || isJsonRequest(arrivalRequest(event as H3Event), new FastURL(event.req.url).pathname) || (status === 404 && defaultRes.status === 302)) {
    const headerEntries = [
      new Headers(defaultRes.headers),
      ...('res' in event ? [(event.res as Response).headers.entries()] : []),
    ]
    for (const entries of headerEntries) {
      mergeHeaders(headers, entries, setCookies)
    }
    if (legacyResponseHeaders) {
      for (const [name, value] of LEGACY_ERROR_HEADERS) {
        headers.set(name, value)
      }
    }

    const body = legacyCompat ? toJSONErrorBody(defaultRes.body) : defaultRes.body
    return new Response(typeof body === 'string' ? body : JSON.stringify(body, null, 2), {
      headers,
      status: defaultRes.status,
      statusText: defaultRes.statusText,
    })
  }

  if (import.meta.dev && defaultRes.body && typeof defaultRes.body !== 'string' && Array.isArray(defaultRes.body.stack)) {
    // normalize to string format expected by nuxt `error.vue`
    defaultRes.body.stack = defaultRes.body.stack.join('\n')
  }

  const errorObject = (defaultRes.body || {}) as SSRErrorInput
  if (!error.unhandled) {
    errorObject.data ??= error.data
  }
  errorObject.url = event.req.url
  // `fatal` is Nuxt-only, so Nitro's error body does not carry it
  errorObject.fatal = (error as { fatal?: boolean }).fatal ?? false

  // Merge defaultRes headers, skipping content-type (would be application/json)
  // and content-security-policy (would disable JS execution in the error page)
  mergeHeaders(headers, new Headers(defaultRes.headers), setCookies, IGNORED_ERROR_HEADERS)
  if (legacyResponseHeaders) {
    mergeHeaders(headers, LEGACY_ERROR_HEADERS, setCookies, IGNORED_ERROR_HEADERS)
  }

  // Skip SSR error rendering if we're already inside one, to avoid recursion.
  if (!isRenderingError) {
    const eventContext = (event as H3Event).context
    eventContext.nuxt ||= {}
    eventContext.nuxt['~rendering-error'] = true
  }

  // HTML response (via SSR)
  const res = !isRenderingError && await serverFetch(
    withQuery(withBaseURL('/__nuxt_error'), errorPageQuery(errorObject, errorCause)),
    {
      headers: event.req.headers,
      redirect: 'manual',
    },
    {
      nuxt: {
        '~internal': true,
        '~rendering-error': true,
        ...(errorCause !== undefined && { '~error-cause': errorCause }),
      },
    },
  ).catch(() => null)

  // Fallback to static rendered error page
  if (!res) {
    headers.set('Content-Type', 'text/html;charset=UTF-8')

    if (import.meta.dev && isRenderingError) {
      headers.set(ERROR_PAGE_HEADER, '1')
    } else if (import.meta.dev && devError) {
      const body = await devError.page().catch(() => undefined)
      if (body) {
        return new Response(body, {
          headers,
          status: defaultRes.status,
          statusText: defaultRes.statusText,
        })
      }
    }

    const { template } = await import('nuxt/internal/renderer/error-template')
    if (import.meta.dev) {
      // TODO: Support `message` in template
      (errorObject as any).description = errorObject.message
    }

    return new Response(template(errorObject), {
      headers,
      status: defaultRes.status,
      statusText: defaultRes.statusText,
    })
  }

  let html = await res.text()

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

  const failedCacheControl = headers.get('cache-control')
  const pageCacheControl = res.headers.get('cache-control')
  mergeHeaders(headers, res.headers, setCookies, IGNORED_PAGE_HEADERS)
  if ('res' in event) {
    mergeHeaders(headers, (event as H3Event).res.headers, setCookies)
  }
  // an error page or failed render that sets `no-store` (or an error page that uses a session) must not be weakened
  if (hasCacheDirective(failedCacheControl, 'no-store')) {
    headers.set('cache-control', failedCacheControl!)
  } else if (hasCacheDirective(pageCacheControl, 'no-store')) {
    headers.set('cache-control', pageCacheControl!)
  } else if (hasCacheDirective(pageCacheControl, 'private') && !hasCacheDirective(headers.get('cache-control'), 'no-store') && !hasCacheDirective(headers.get('cache-control'), 'private')) {
    headers.set('cache-control', pageCacheControl!)
  }
  // the scripts of the page have the nonce or hashes of its own policy
  for (const name of ['content-security-policy', 'content-security-policy-report-only']) {
    const policy = res.headers.get(name)
    if (policy) { headers.set(name, keepDocumentDirectives(policy, headers.get(name))) }
  }

  return new Response(html, {
    headers,
    status: res.status && res.status !== 200 ? res.status : defaultRes.status,
    statusText: res.statusText || defaultRes.statusText,
  })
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

/** Set on an error created from a thrown value that was not an `Error`. */
const THROWN_VALUE = Symbol.for('nuxt:dev:thrown')

/** Set when the app's own error page could not render. */
const ERROR_PAGE_HEADER = 'x-nuxt-error-page'
// Headers of the rendered error page that should not be forwarded, as its body is rebuilt
const IGNORED_PAGE_HEADERS = new Set(['content-length', ERROR_PAGE_HEADER])

/** The headers Nitro v2 sent with an error response. */
const LEGACY_ERROR_HEADERS: [string, string][] = [
  ['x-content-type-options', 'nosniff'],
  ['x-frame-options', 'DENY'],
  ['referrer-policy', 'no-referrer'],
  ['content-security-policy', 'script-src \'none\'; frame-ancestors \'none\';'],
]

// Headers that should not be forwarded from the default handler or SSR render to the error page
const IGNORED_ERROR_HEADERS = new Set(['content-type', 'content-security-policy', ERROR_PAGE_HEADER])

function mergeHeaders (target: Headers, overrides: Headers | [string, string][] | HeadersIterator<[string, string]>, setCookies: Set<string>, ignore?: Set<string>): Headers {
  for (const [name, value] of overrides) {
    if (ignore?.has(name)) { continue }
    if (name === 'vary') {
      appendVary(target, value)
    } else if (name === 'set-cookie') {
      if (!setCookies.has(value)) {
        setCookies.add(value)
        target.append(name, value)
      }
    } else {
      target.set(name, value)
    }
  }
  return target
}
