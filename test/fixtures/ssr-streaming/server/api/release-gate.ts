import { defineHandler, getQuery } from 'nuxt/server'
import { useReleaseGate } from '#shared/release-gate'

export default defineHandler((event) => {
  const query = getQuery(event)
  const gate = useReleaseGate(String(query.id))
  if ('release' in query) {
    gate.release?.()
  }
  return { waiting: gate.waiting, status: gate.status ?? null }
})
