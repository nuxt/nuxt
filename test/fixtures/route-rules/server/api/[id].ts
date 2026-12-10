import { defineEventHandler, getRouterParam } from 'nuxt/server'

export default defineEventHandler(event => ({ route: 'api', id: getRouterParam(event, 'id') }))
