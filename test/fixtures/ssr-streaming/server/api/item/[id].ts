import { createError, defineHandler, getRouterParam } from 'nuxt/server'

export default defineHandler(async (event) => {
  await new Promise(resolve => setTimeout(resolve, 50))
  if (getRouterParam(event, 'id') !== 'known') {
    throw createError({ status: 404 })
  }
  return 'known'
})
