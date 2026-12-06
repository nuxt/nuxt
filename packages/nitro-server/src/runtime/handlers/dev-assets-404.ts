import { defineEventHandler } from 'nitro/h3'

/**
 * Responds with a plain 404 for requests under `buildAssetsDir` that nothing else serves.
 */
export default defineEventHandler(() => new Response('Not Found', { status: 404 }))
