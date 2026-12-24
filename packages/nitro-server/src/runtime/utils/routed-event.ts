import type { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'srvx'

// shared through the request context, as the renderer service is bundled apart from the server entry
const ROUTED_EVENT = Symbol.for('nuxt:routed-event')

type RoutedEventContext = Record<symbol, H3Event | undefined>

/** Keep the event nitro routes a request with on its context, which the renderer service shares. */
export function keepRoutedEvent (event: H3Event): void {
  (event.context as RoutedEventContext)[ROUTED_EVENT] = event
}

/** The event nitro routed a request with before handing it to the renderer service, if it was kept. */
export function routedEvent (request: ServerRequest): H3Event | undefined {
  const context = (request as { context?: RoutedEventContext }).context
  const event = context?.[ROUTED_EVENT]
  // a sub-request's context is a copy of its parent's, and may have brought the parent's event with it
  return event?.context === context ? event : undefined
}
