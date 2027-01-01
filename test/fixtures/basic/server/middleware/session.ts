import { defineHandler, getSession } from 'nuxt/server'
import { sessionConfig } from '../utils/session'

export default defineHandler(async (event) => {
  if (event.url.pathname === '/api/session/response') {
    await getSession(event, sessionConfig)
  }
})
