import { defineMiddleware } from 'nitro/h3'
import { useReleaseGate } from '#shared/release-gate'

export default defineMiddleware(async (event, next) => {
  if (event.url.pathname !== '/abort-wait') {
    return next()
  }
  const gate = useReleaseGate(event.url.searchParams.get('id') || '')
  const response = await next()
  gate.status = response instanceof Response ? response.status : -1
  return response
})
