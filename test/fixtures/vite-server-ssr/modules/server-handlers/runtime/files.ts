import { defineEventHandler, getRouterParam } from 'nuxt/server'

export default defineEventHandler(event => ({ path: getRouterParam(event, '_') ?? null }))
