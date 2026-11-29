import { definePlugin } from 'nitro'
import type { H3Event } from 'nitro/h3'
import { legacyResponseHeaders } from '#nuxt-compat/flags'

import { CACHE_RULE_CACHE_CONTROL_RE, documentCacheControl, ruleCacheControl } from '../utils/cache-control.ts'

const kAcceptsHtml = Symbol.for('nuxt.document-cache-control.accepts-html')

const HTML_RE = /^text\/html\b/i

/**
 * Whether `response` carries a document. A `304` carries none of the headers of the response it
 * revalidates, so the request that asked for it decides.
 */
function isDocument (response: Response, event: H3Event): boolean {
  const contentType = response.headers.get('content-type')
  if (contentType !== null) {
    return HTML_RE.test(contentType)
  }
  return response.status === 304 && (event.context as Record<symbol, unknown>)[kAcceptsHtml] === true
}

/**
 * Send a document served by a cache route rule with a `cache-control` that has the browser
 * revalidate it, and keeps the lifetime of the rule for shared caches. A `cache-control` the rule
 * or the response sets itself wins.
 */
export default definePlugin((nitroApp) => {
  nitroApp.hooks?.hook('request', (event) => {
    const { req, context } = event as H3Event
    if (req.headers.get('accept')?.includes('text/html')) {
      (context as Record<symbol, unknown>)[kAcceptsHtml] = true
    }
  })

  nitroApp.hooks?.hook('response', (response, event) => {
    if (legacyResponseHeaders) {
      return
    }
    const cache = (event as H3Event).context?.routeRules?.cache
    if (!cache || cache.sendCacheControl !== undefined || ruleCacheControl(event as H3Event) !== undefined) {
      return
    }
    const maxAge = CACHE_RULE_CACHE_CONTROL_RE.exec(response.headers.get('cache-control') || '')?.[1]
    if (!maxAge || !isDocument(response, event as H3Event)) {
      return
    }
    response.headers.set('cache-control', documentCacheControl({ ...cache, maxAge: Number(maxAge) }))
  })
})
