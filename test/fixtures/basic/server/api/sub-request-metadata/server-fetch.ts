import { defineEventHandler, serverFetch } from 'nuxt/server'

export default defineEventHandler(async (event) => {
  const context = event.context as Record<string, unknown>
  context.marker = 'parent'
  context.nuxt = { '~marker': 'parent' }
  const response = await serverFetch(event, '/api/sub-request-metadata/child')
  return await response.json()
})
