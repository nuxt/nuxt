import type { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'srvx'

// shared through the request, as the renderer service is bundled apart from the server entry
const ROUTED_EVENT = Symbol.for('nuxt:routed-event')

type RoutedRequest = ServerRequest & { [ROUTED_EVENT]?: H3Event }

/** Keep the event nitro routes a request with on the request handed to the renderer service. */
export function keepRoutedEvent (event: H3Event): void {
  (event.req as RoutedRequest)[ROUTED_EVENT] = event
}

/** The event nitro routed a request with before handing it to the renderer service, if it was kept. */
export function routedEvent (request: ServerRequest): H3Event | undefined {
  const event = (request as RoutedRequest)[ROUTED_EVENT]
  return event && event.context === (request as { context?: unknown }).context ? event : undefined
}
