import { defineMiddleware } from 'nitro/h3'
import { useAbortWaitState } from '#shared/abort-wait'

export default defineMiddleware(async (event, next) => {
  if (event.url.pathname !== '/abort-wait') {
    return next()
  }
  const state = useAbortWaitState(event.url.searchParams.get('id') || '')
  const response = await next()
  state.status = response instanceof Response ? response.status : -1
  return response
})
