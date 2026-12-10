import { defineEventHandler, setResponseHeader, setResponseStatus } from 'h3'
import options from '#internal/nuxt/vite-dev-options'

/**
 * Responds with a plain 404 for requests under `buildAssetsDir` that nothing else serves.
 * When `devServer.cors` applies, the response carries `devAssets404Token` in the `x-nuxt-dev-assets-404` header,
 * which the Vite dev handler checks to keep `devServer.cors` on it.
 */
export default defineEventHandler((event) => {
  setResponseStatus(event, 404)
  setResponseHeader(event, 'content-type', 'text/plain;charset=UTF-8')
  if (options.devAssets404Token) {
    setResponseHeader(event, 'x-nuxt-dev-assets-404', options.devAssets404Token)
  }
  return 'Not Found'
})
