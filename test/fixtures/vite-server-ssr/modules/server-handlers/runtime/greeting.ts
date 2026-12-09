import { defineEventHandler, getQuery, getRouteRules, useRuntimeConfig } from 'nuxt/server'

export default defineEventHandler(event => ({
  greeting: useRuntimeConfig().public.greeting,
  name: getQuery(event).name,
  path: event.url.pathname,
  rule: getRouteRules(event).rendererPlugin?.label,
}))
