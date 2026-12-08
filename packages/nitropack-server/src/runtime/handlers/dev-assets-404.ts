import { defineEventHandler, setResponseHeader, setResponseStatus } from 'h3'

/**
 * Responds with a plain 404 for requests under `buildAssetsDir` that nothing else serves.
 */
export default defineEventHandler((event) => {
  setResponseStatus(event, 404)
  setResponseHeader(event, 'content-type', 'text/plain;charset=UTF-8')
  return 'Not Found'
})
