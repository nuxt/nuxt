import { defineEventHandler } from 'nuxt/server'

export default defineEventHandler((event) => {
  if (event.url.pathname.includes('/private/')) {
    event.res.headers.set('cache-control', 'private, no-store')
  }
})
