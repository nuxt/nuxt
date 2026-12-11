import type { NuxtRequestEvent } from '@nuxt/schema'

/**
 * The request event the renderer reads, described in web standards only: a platform
 * `Request`, its URL, a mutable response to influence, and a context the app layer stores
 * per-request state in, seeded with `context` when one is given.
 */
export function createRequestEvent (request: Request, context?: Record<string, unknown>): NuxtRequestEvent {
  return {
    req: request,
    url: new URL(request.url),
    res: { headers: new Headers() },
    context: { ...context },
  } as unknown as NuxtRequestEvent
}

const eventRouteRules = new WeakMap<object, Record<string, unknown>>()

/** Record the route rules matched for the request of an event whose URL keeps the base URL. */
export function setEventRouteRules (event: object, rules: Record<string, unknown>): void {
  eventRouteRules.set(event, rules)
}

/** The route rules recorded for `event` with `setEventRouteRules()`. */
export function getEventRouteRules (event: object): Record<string, unknown> | undefined {
  return eventRouteRules.get(event)
}
