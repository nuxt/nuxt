import { NUXT_JSON_PAYLOADS, NUXT_PAYLOAD_EXTRACTION, NUXT_RUNTIME_PAYLOAD_EXTRACTION } from 'nuxt/internal/renderer-config'
import type { RendererRouteRules } from './runtime'
import { payloadRequestToRoute } from './url'

export const PAYLOAD_FILENAME = NUXT_JSON_PAYLOADS ? '_payload.json' : '_payload.js'

export const PAYLOAD_URL_RE = NUXT_JSON_PAYLOADS ? /^[^?]*\/_payload\.json(?:\?.*)?$/ : /^[^?]*\/_payload\.js(?:\?.*)?$/

/** Whether a server-rendered route with these rules has its payload extracted into a payload file. */
export function extractsPayload (rules: Pick<RendererRouteRules, 'isr' | 'cache'>): boolean {
  return (import.meta.prerender && NUXT_PAYLOAD_EXTRACTION) || (NUXT_RUNTIME_PAYLOAD_EXTRACTION && !!(rules.isr || rules.cache))
}

/** A payload request, with the page route whose payload it renders and the route rules of that route. */
export interface PayloadRequest {
  route: string
  rules: RendererRouteRules
}

/**
 * Resolve a request path as the payload of a page route. A payload path is only a payload
 * request when the route rules of its page route extract a payload, so it is otherwise
 * rendered as a page of its own.
 */
export function resolvePayloadRequest (path: string, matchRouteRules: (route: string) => RendererRouteRules, noSSR = false): PayloadRequest | undefined {
  if (!PAYLOAD_URL_RE.test(path)) { return }
  const route = payloadRequestToRoute(path, PAYLOAD_FILENAME)
  const rules = matchRouteRules(route.replace(/\?.*$/, ''))
  if ((!noSSR && rules.ssr !== false && extractsPayload(rules)) || (import.meta.dev && rules.prerender)) {
    return { route, rules }
  }
}
