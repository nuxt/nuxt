import { defineEventHandler } from 'nuxt/server'

export default defineEventHandler(event => event.context.marker ?? null)
