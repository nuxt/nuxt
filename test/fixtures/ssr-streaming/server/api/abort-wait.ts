import { defineHandler, getQuery } from 'nuxt/server'
import { useAbortWaitState } from '#shared/abort-wait'

export default defineHandler((event) => {
  const query = getQuery(event)
  const state = useAbortWaitState(String(query.id))
  if ('release' in query) {
    state.release?.()
  }
  return { waiting: state.waiting, status: state.status ?? null }
})
