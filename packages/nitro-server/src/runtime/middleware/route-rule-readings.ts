import { defineEventHandler } from 'nitro/h3'
import { readRuleHeader } from 'nuxt/internal/renderer/route-rule-readings'

import { getReadingRouteRules } from '../utils/route-rule-readings'

/** Set before h3's `cache` rule reads `cache-control` to decide whether to store the response. */
const handler: ReturnType<typeof defineEventHandler> = defineEventHandler((event) => {
  const rules = getReadingRouteRules(event.context)
  const cacheControl = rules && readRuleHeader(rules, 'cache-control')
  if (cacheControl && cacheControl !== readRuleHeader({ headers: event.context.routeRules?.headers }, 'cache-control')) {
    event.res.headers.set('cache-control', cacheControl)
  }
})

export default handler
