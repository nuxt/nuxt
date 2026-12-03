import { defineMiddleware } from 'nitro/h3'
import { useAbortWaitState } from '#shared/abort-wait'

// nitropack v2 (h3 v1) registers server middleware for its side effects and calls it with the
// event alone, so there is no render to wrap and nothing to record.
export default defineMiddleware(async (event, next) => {
  if (typeof next !== 'function') {
    return
  }
  if (event.url.pathname !== '/abort-wait') {
    return next()
  }
  const state = useAbortWaitState(event.url.searchParams.get('id') || '')
  const response = await next()
  state.status = response instanceof Response ? response.status : -1
  return response
})
