import { defineEventHandler, getRouterParam } from 'nuxt/server'

let count = 0

export default defineEventHandler(event => new Response(JSON.stringify({ route: 'own', id: getRouterParam(event, 'id'), count: ++count }), {
  headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' },
}))
