import { defineHandler, updateSession } from 'nuxt/server'

export default defineHandler(async event => (await updateSession(event, {}, { user: 'daniel' })).data)
