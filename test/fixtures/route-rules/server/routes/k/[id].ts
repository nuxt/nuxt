import { defineEventHandler, getRouterParam } from 'nuxt/server'

let count = 0

export default defineEventHandler(event => ({ route: 'k', id: getRouterParam(event, 'id'), count: ++count }))
