import { defineEventHandler } from 'nuxt/server'

export default defineEventHandler((event) => {
  const req = event.req as Request & { ip?: string, runtime?: { name?: string }, waitUntil?: unknown }
  const nuxt = event.context.nuxt as Record<string, unknown> | undefined

  return {
    ip: req.ip ?? null,
    runtime: req.runtime?.name ?? null,
    waitUntil: typeof req.waitUntil,
    marker: event.context.marker ?? null,
    internal: nuxt?.['~internal'] === true,
    parentState: nuxt?.['~marker'] ?? null,
    hasParentRequest: 'req' in event.context,
  }
})
