import { defineEventHandler, getSession } from 'nuxt/server'
import { sessionConfig } from '../utils/session'

export default defineEventHandler(async (event) => {
  if (event.url.pathname.startsWith('/api/sessions/')) {
    await getSession(event, sessionConfig)
  }
})
