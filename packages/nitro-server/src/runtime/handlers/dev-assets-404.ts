import { defineEventHandler } from 'nitro/h3'

const CATCH_ALL_RE = /^\/\*\*(?::|$)/

/**
 * Creates the handler that responds with a plain 404 for requests under `buildAssetsDir` that
 * nothing else serves. With a `marker`, the response carries it in the `x-nuxt-dev-assets-404` header.
 */
export function createDevAssets404Handler (marker?: string) {
  return defineEventHandler((event) => {
    const route = event.context.matchedRoute?.route
    if (route && !CATCH_ALL_RE.test(route)) {
      return
    }
    return new Response('Not Found', {
      status: 404,
      headers: {
        'content-type': 'text/plain;charset=UTF-8',
        ...marker && { 'x-nuxt-dev-assets-404': marker },
      },
    })
  })
}
