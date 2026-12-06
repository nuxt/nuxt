import { routeNodeKeys } from 'rou3'
import type { ServerRouteSegment } from '@nuxt/schema'

/** Key used for handlers or metadata that answer every HTTP method rather than one in particular. */
export const ALL_SERVER_ROUTE_METHODS = 'default'

/** Built-in endpoint metadata keys managed by Nuxt / `fetchdts` that custom metadata cannot override. */
export const BUILTIN_SERVER_ROUTE_METADATA_FIELDS: ReadonlySet<string> = new Set([
  'response',
  'body',
  'query',
  'headers',
  'errorResponse',
  'ambiguousResponse',
  'responseHeaders',
])

const ROU3_PARAM_KEY_RE = /^:_\d+$/

/**
 * Splits a rou3 node key, in which `:_<n>` marks a single matched segment and `**` the remaining
 * ones, into the segments Nuxt emits types from. Consecutive static parts are kept together so
 * the generated tree stays shallow.
 */
export function toServerRouteSegments (nodeKey: string): ServerRouteSegment[] {
  const segments: ServerRouteSegment[] = []
  let staticValue = ''

  for (const part of nodeKey.split('/')) {
    if (!part) { continue }
    const dynamic = ROU3_PARAM_KEY_RE.test(part)
    if (!dynamic && part !== '**') {
      staticValue += `/${part}`
      continue
    }
    if (staticValue) {
      segments.push({ type: 'static', value: staticValue })
      staticValue = ''
    }
    segments.push(dynamic ? { type: 'dynamic' } : { type: 'wildcard' })
  }

  if (staticValue) {
    segments.push({ type: 'static', value: staticValue })
  }

  return segments.length ? segments : [{ type: 'static', value: '/' }]
}

/**
 * Identity of a route as the server router sees it. Patterns matching the same paths share a key,
 * so routes are grouped rather than emitted twice.
 */
export function serverRouteSegmentKey (segments: ServerRouteSegment[]): string {
  let key = ''
  for (const segment of segments) {
    key += segment.type === 'static' ? segment.value : segment.type === 'dynamic' ? '/*' : '/**'
  }
  return key || '/'
}

/**
 * Normalises a route pattern into the canonical segment keys it produces in router order.
 */
export function routeSegmentKeys (route: string): string[] {
  return routeNodeKeys(route).map(key => serverRouteSegmentKey(toServerRouteSegments(key)))
}
