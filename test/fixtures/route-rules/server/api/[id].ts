import { defineEventHandler, getRouterParam } from 'nuxt/server'

let count = 0

export default defineEventHandler(event => ({ route: 'api', id: getRouterParam(event, 'id'), count: ++count }))
