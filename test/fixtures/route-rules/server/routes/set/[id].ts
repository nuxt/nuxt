import { defineEventHandler, getRouterParam } from 'nuxt/server'

let count = 0

export default defineEventHandler((event) => {
  event.res.headers.set('cache-control', 'public, max-age=60')
  return { route: 'set', id: getRouterParam(event, 'id'), count: ++count }
})
