import { defineEventHandler } from 'nitro/h3'

const CATCH_ALL_RE = /^\/\*\*(?::|$)/

/**
 * Responds with a plain 404 for requests under `buildAssetsDir` that nothing else serves.
 */
export default defineEventHandler((event) => {
  const route = event.context.matchedRoute?.route
  if (route && !CATCH_ALL_RE.test(route)) {
    return
  }
  return new Response('Not Found', { status: 404 })
})
