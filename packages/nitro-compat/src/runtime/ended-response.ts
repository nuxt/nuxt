import type { H3Event } from 'nitro/h3'

const kEndedResponse = Symbol.for('nuxt.compat.endedResponse')
const kEnded = Symbol.for('nuxt.compat.ended')
const kUpstreamResponse = Symbol.for('nuxt.compat.upstreamResponse')
const kResponseWriteInterceptor = Symbol.for('nuxt.compat.responseWriteInterceptor')

/**
 * Make `response` the response of the request, as an h3 v1 helper that ended the response
 * did. The v1 handler wrappers send it in place of what the handler returns, and in place of
 * running a later v1 handler. A request that has already been ended keeps its response.
 * Kept off `event.context`, which sub-requests copy.
 */
export function endResponse<T> (event: H3Event, response: T): T {
  const onWrite = (event as unknown as Record<symbol, unknown>)[kResponseWriteInterceptor]
  if (typeof onWrite === 'function') {
    ;(onWrite as () => void)()
  }
  Reflect.defineProperty(event, kEnded, { configurable: true, writable: true, value: true })
  if (getEndedResponse(event) === undefined) {
    Reflect.defineProperty(event, kEndedResponse, { configurable: true, writable: true, value: response })
  }
  return response
}

/**
 * Intercept direct Node response writes and v1 `endResponse` calls on `event` while a
 * legacy response hook runs, returning a disposer that restores any previous interceptor.
 */
export function installResponseWriteInterceptor (event: unknown, onWrite: () => void): () => void {
  if (typeof event !== 'object' || event === null) {
    return () => {}
  }
  const record = event as Record<symbol, unknown>
  const hadPrevious = Object.hasOwn(record, kResponseWriteInterceptor)
  const previous = record[kResponseWriteInterceptor]
  Reflect.defineProperty(record, kResponseWriteInterceptor, { configurable: true, writable: true, value: onWrite })
  let restored = false
  return () => {
    if (restored) {
      return
    }
    restored = true
    if (hadPrevious) {
      Reflect.defineProperty(record, kResponseWriteInterceptor, { configurable: true, writable: true, value: previous })
    } else {
      Reflect.deleteProperty(record, kResponseWriteInterceptor)
    }
  }
}

/**
 * Notify the active legacy hook interceptor that a direct Node response write was attempted.
 * Returns `true` when the write was intercepted and must not be flushed or buffered.
 */
export function interceptNodeResponseWrite (event: unknown): boolean {
  if (typeof event !== 'object' || event === null) {
    return false
  }
  const onWrite = (event as Record<symbol, unknown>)[kResponseWriteInterceptor]
  if (typeof onWrite === 'function') {
    ;(onWrite as () => void)()
    return true
  }
  return false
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

/** The response an h3 v1 helper ended the request with, removed so that it is sent once. */
export function takeEndedResponse (event: H3Event): unknown {
  const response = getEndedResponse(event)
  Reflect.deleteProperty(event, kEndedResponse)
  return response
}

export interface EndedResponseSnapshot {
  hasEnded: boolean
  ended: unknown
  hasEndedResponse: boolean
  endedResponse: unknown
  hasUpstreamResponse: boolean
  upstreamResponse: unknown
}

export function snapshotEndedResponse (event: unknown): EndedResponseSnapshot | undefined {
  if (typeof event !== 'object' || event === null) {
    return undefined
  }
  const record = event as Record<symbol, unknown>
  return {
    hasEnded: Object.hasOwn(record, kEnded),
    ended: record[kEnded],
    hasEndedResponse: Object.hasOwn(record, kEndedResponse),
    endedResponse: record[kEndedResponse],
    hasUpstreamResponse: Object.hasOwn(record, kUpstreamResponse),
    upstreamResponse: record[kUpstreamResponse],
  }
}

export function hasNewEndedResponse (before: EndedResponseSnapshot | undefined, event: unknown): boolean {
  if (!before || typeof event !== 'object' || event === null) {
    return false
  }
  const record = event as Record<symbol, unknown>
  const current = record[kEndedResponse]
  if (current !== undefined && (!before.hasEndedResponse || current !== before.endedResponse)) {
    return true
  }
  return record[kEnded] === true && before.ended !== true
}

export function restoreEndedResponse (before: EndedResponseSnapshot | undefined, event: unknown): void {
  if (!before || typeof event !== 'object' || event === null) {
    return
  }
  const record = event as Record<symbol, unknown>
  if (before.hasEnded) {
    Reflect.defineProperty(record, kEnded, { configurable: true, writable: true, value: before.ended })
  } else {
    Reflect.deleteProperty(record, kEnded)
  }
  if (before.hasEndedResponse) {
    Reflect.defineProperty(record, kEndedResponse, { configurable: true, writable: true, value: before.endedResponse })
  } else {
    Reflect.deleteProperty(record, kEndedResponse)
  }
  if (before.hasUpstreamResponse) {
    Reflect.defineProperty(record, kUpstreamResponse, { configurable: true, writable: true, value: before.upstreamResponse })
  } else {
    Reflect.deleteProperty(record, kUpstreamResponse)
  }
}
