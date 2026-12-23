import { defineEventHandler, getRouterParam } from 'h3'

// A remote source whose island responses redirect to this app's own island endpoint.
export default defineEventHandler((event) => {
  const query = new URL(event.req.url).search
  return new Response(null, { status: 302, headers: { location: `/__nuxt_island/${getRouterParam(event, 'name')}${query}` } })
})
