import { defineEventHandler, getRouterParam } from 'nuxt/server'

let count = 0

export default defineEventHandler(event => ({ route: 'count', id: getRouterParam(event, 'id'), count: ++count }))
