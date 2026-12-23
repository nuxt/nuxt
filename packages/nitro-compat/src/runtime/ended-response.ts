import type { H3Event } from 'nitro/h3'

const kEndedResponse = Symbol.for('nuxt.compat.endedResponse')
const kEnded = Symbol.for('nuxt.compat.ended')
const kUpstreamResponse = Symbol.for('nuxt.compat.upstreamResponse')

/**
 * Make `response` the response of the request, as an h3 v1 helper that ended the response
 * did. The v1 handler wrappers send it in place of what the handler returns, and in place of
 * running a later v1 handler. A request that has already been ended keeps its response.
 * Kept off `event.context`, which sub-requests copy.
 */
export function endResponse<T> (event: H3Event, response: T): T {
  Reflect.defineProperty(event, kEnded, { configurable: true, writable: true, value: true })
  if (getEndedResponse(event) === undefined) {
    Reflect.defineProperty(event, kEndedResponse, { configurable: true, writable: true, value: response })
  }
  return response
}

/** The response an h3 v1 helper ended the request with, if one did. */
export function getEndedResponse (event: H3Event): unknown {
  return (event as unknown as Record<symbol, unknown>)[kEndedResponse]
}

/** Whether the request has been ended, which holds after its response is taken. */
export function isResponseEnded (event: H3Event): boolean {
  return (event as unknown as Record<symbol, unknown>)[kEnded] === true
}

/**
 * Record that the request is answered with a body relayed from another server as it arrives.
 * Reading that body back would hold the response until the upstream has finished sending it.
 */
export function markUpstreamResponse (event: H3Event): void {
  Reflect.defineProperty(event, kUpstreamResponse, { configurable: true, writable: true, value: true })
}

/** Whether the body of the request's response is being relayed from upstream. */
export function hasUpstreamResponse (event: unknown): boolean {
  return typeof event === 'object' && event !== null && (event as Record<symbol, unknown>)[kUpstreamResponse] === true
}

/**
 * Watch for a v1 helper such as `send` ending the request. The returned function tells whether
 * one did, and discards the response it ended the request with.
 */
export function trackEndedResponse (event: unknown): () => boolean {
  if (typeof event !== 'object' || event === null) {
    return () => false
  }
  const previous = [kEnded, kEndedResponse].map(key => [key, Reflect.getOwnPropertyDescriptor(event, key)] as const)
  // `endResponse` keeps the first response, so an earlier one would hide a later one
  Reflect.deleteProperty(event, kEndedResponse)
  let ended: boolean | undefined
  return () => {
    if (ended === undefined) {
      ended = getEndedResponse(event as H3Event) !== undefined
      for (const [key, descriptor] of previous) {
        if (descriptor) {
          Reflect.defineProperty(event, key, descriptor)
        } else {
          Reflect.deleteProperty(event, key)
        }
      }
    }
    return ended
  }
}

/** The response an h3 v1 helper ended the request with, removed so that it is sent once. */
export function takeEndedResponse (event: H3Event): unknown {
  const response = getEndedResponse(event)
  Reflect.deleteProperty(event, kEndedResponse)
  return response
}
