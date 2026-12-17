import { createError, getRequestHeader, isError } from 'h3'
import type { H3Event } from 'h3'
import type { NuxtErrorLike } from 'nuxt/server'

/**
 * Nitro internal functions extracted from https://github.com/nitrojs/nitro/blob/v2/src/runtime/internal/utils.ts
 */

export function isJsonRequest (event: H3Event): boolean {
  // If the client specifically requests HTML, then avoid classifying as JSON.
  if (hasReqHeader(event, 'accept', 'text/html')) {
    return false
  }
  return (
    hasReqHeader(event, 'accept', 'application/json') ||
    hasReqHeader(event, 'user-agent', 'curl/') ||
    hasReqHeader(event, 'user-agent', 'httpie/') ||
    hasReqHeader(event, 'sec-fetch-mode', 'cors') ||
    event.path.startsWith('/api/') ||
    event.path.endsWith('.json')
  )
}

export function hasReqHeader (event: H3Event, name: string, includes: string): boolean {
  const value = getRequestHeader(event, name)
  return !!(
    value && typeof value === 'string' && value.toLowerCase().includes(includes)
  )
}

/**
 * Read the status of an h3 v1 error under the names the portable surface promises.
 *
 * h3 v1 carries it as `statusCode`/`statusMessage`, and `NuxtErrorLike` declares
 * `status`/`statusText`, so without this a handler that branches on `error.status` reads
 * `undefined` here and a number on a server runtime built against h3 v2.
 */
export function withPortableStatus (error: Error): NuxtErrorLike {
  const target = error as Error & { status?: number, statusText?: string, statusCode?: number, statusMessage?: string }
  if (target.status === undefined && target.statusCode !== undefined) {
    Object.defineProperty(target, 'status', { get: () => target.statusCode, configurable: true })
  }
  if (target.statusText === undefined && target.statusMessage !== undefined) {
    Object.defineProperty(target, 'statusText', { get: () => target.statusMessage, configurable: true })
  }
  return target as NuxtErrorLike
}

/**
 * Convert an HTTP error the app raised (`NuxtError`, or any error named `HTTPError` with a
 * status) to an h3 v1 error, which h3 v1 otherwise reports as an unhandled 500.
 */
export function toH3Error (error: unknown): unknown {
  const candidate = error as { name?: unknown, status?: unknown, unhandled?: boolean, headers?: unknown }
  if (!(error instanceof Error) || isError(error) || candidate.name !== 'HTTPError' || typeof candidate.status !== 'number' || candidate.unhandled) {
    return error
  }
  return fromHTTPError(error)
}

/** The h3 v1 error carrying the status, message, data, flags and headers of an `HTTPError`. */
export function fromHTTPError (error: Error & { data?: unknown, headers?: unknown }): NuxtErrorLike {
  const h3Error = Object.assign(withPortableStatus(createError(error)), { name: 'HTTPError', data: error.data, headers: error.headers })
  for (const symbol of Object.getOwnPropertySymbols(error)) {
    if (!(symbol in h3Error)) {
      Object.defineProperty(h3Error, symbol, Object.getOwnPropertyDescriptor(error, symbol)!)
    }
  }
  return h3Error
}
