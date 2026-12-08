import { defineEventHandler, setResponseHeader, setResponseStatus } from 'h3'

/**
 * Responds with a plain 404 for requests under `buildAssetsDir` that nothing else serves.
 * The Vite dev handler keeps `devServer.cors` on a response with the marker header, and removes the marker.
 */
export default defineEventHandler((event) => {
  setResponseStatus(event, 404)
  setResponseHeader(event, 'content-type', 'text/plain;charset=UTF-8')
  setResponseHeader(event, 'x-nuxt-dev-assets-404', '1')
  return 'Not Found'
})
