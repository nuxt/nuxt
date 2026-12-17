import type { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'srvx'

// shared through the request context, as the renderer service is bundled apart from the server entry
const ROUTED_EVENT = Symbol.for('nuxt:routed-event')

/** Keep the event nitro routes a request with on its context, which the renderer service shares. */
export function keepRoutedEvent (event: H3Event): void {
  Object.defineProperty(event.context, ROUTED_EVENT, { value: event, configurable: true })
}

/** The event nitro routed a request with before handing it to the renderer service, if it was kept. */
export function routedEvent (request: ServerRequest): H3Event | undefined {
  return (request as { context?: Record<symbol, H3Event | undefined> }).context?.[ROUTED_EVENT]
}
