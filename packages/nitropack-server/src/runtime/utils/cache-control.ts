import { getResponseHeader, setResponseHeader } from 'h3'
import type { H3Event } from 'h3'
import { appendVary } from 'nuxt/internal/renderer/error'
import { SESSIONS, hasCacheDirective, mergeCacheControl } from 'nuxt/internal/renderer/headers'

import { isRenderedErrorPage } from './error-page'
import { getRouteRules } from './route-rules'

const DIRECTIVE_RE = /[\s,]*([^\s=,"]+)(?:=("(?:[^"\\]|\\.)*"|[^\s,]*))?\s*(?:,[\s,]*|$)/y
const ZERO_RE = /^0+$/

/** The `cache-control` of the `headers` route rule matched for the request. */
export function ruleCacheControl (event: H3Event): string | undefined {
  const headers = getRouteRules(event).headers
  for (const name in headers) {
    if (name.toLowerCase() === 'cache-control') {
      return headers[name]?.trim()
    }
  }
}

/**
 * A copy of `headers` with their `cache-control` and `vary` merged with what using a session has
 * set on the event, which h3 v1 would otherwise overwrite. `undefined` when nothing needs merging.
 */
export function withSessionCacheControl (event: H3Event, headers: Headers): Headers | undefined {
  if (!(event as { [SESSIONS]?: unknown })[SESSIONS]) { return }
  let merged: Headers | undefined
  const current = getResponseHeader(event, 'cache-control')?.toString()
  if (headers.has('cache-control') && current && (hasCacheDirective(current, 'private') || hasCacheDirective(current, 'no-store'))) {
    merged = new Headers(headers)
    merged.set('cache-control', current)
    mergeCacheControl(merged, headers)
  }
  const currentVary = getResponseHeader(event, 'vary')?.toString()
  if (currentVary && headers.has('vary')) {
    merged ??= new Headers(headers)
    appendVary(merged, currentVary)
  }
  return merged
}

/**
 * Send an error page the renderer rendered itself, when it would go out with the `cache-control`
 * of its `headers` route rule or with none, with the one `errorCacheControl` picks for the rule.
 */
export function setErrorPageCacheControl (event: H3Event, status: number): void {
  if (status < 400 || !isRenderedErrorPage(event.context)) { return }
  setRuleErrorCacheControl(event)
}

/**
 * Send an error response whose error has no `cache-control` with the one `errorCacheControl` picks
 * for the one it would go out with, or for its `headers` route rule when it has none.
 */
export function setErrorCacheControl (event: H3Event, error: { headers?: unknown, unhandled?: boolean }): void {
  if (!error.unhandled && new Headers(error.headers as HeadersInit | undefined).get('cache-control')) { return }
  const value = getResponseHeader(event, 'cache-control')
  setResponseHeader(event, 'cache-control', errorCacheControl(value === undefined ? ruleCacheControl(event) : String(value)))
}

function setRuleErrorCacheControl (event: H3Event): void {
  const rule = ruleCacheControl(event)
  const value = getResponseHeader(event, 'cache-control')
  if (value === undefined || String(value).trim() === rule) {
    setResponseHeader(event, 'cache-control', errorCacheControl(rule))
  }
}

/**
 * The `cache-control` of an error response that would otherwise be sent with `rule`, such as the
 * `cache-control` of the route rule it falls under.
 *
 * The value is kept when it does not let a shared cache reuse the response without
 * validating it with the origin (RFC 9111): when it has `no-store` without `must-understand`, which
 * lets a cache that understands the status code ignore `no-store`, or an unqualified `private`,
 * or, without `stale-while-revalidate` or `stale-if-error`, when it has an unqualified `no-cache`,
 * `s-maxage=0`, or `max-age=0` with an unqualified `must-revalidate` or `proxy-revalidate` and no
 * `s-maxage`. Any other value, including one that does not parse, is replaced with `no-cache`.
 */
export function errorCacheControl (rule: string | undefined): string {
  const directives = rule ? parseDirectives(rule) : undefined
  if (!directives) {
    return 'no-cache'
  }
  const unqualified = (name: string) => directives.get(name) === true
  if ((directives.has('no-store') && !directives.has('must-understand')) || unqualified('private')) {
    return rule!
  }
  if (directives.has('stale-while-revalidate') || directives.has('stale-if-error')) {
    return 'no-cache'
  }
  if (unqualified('no-cache')) {
    return rule!
  }
  const sharedMaxAge = directives.get('s-maxage')
  const revalidated = sharedMaxAge !== undefined || unqualified('must-revalidate') || unqualified('proxy-revalidate')
  const maxAge = sharedMaxAge ?? directives.get('max-age')
  return revalidated && typeof maxAge === 'string' && ZERO_RE.test(maxAge) ? rule! : 'no-cache'
}

/**
 * The directives of a `cache-control` value by lowercase name, with the value each first appears
 * with. Empty list elements are skipped.
 */
function parseDirectives (value: string): Map<string, string | true> | undefined {
  const input = value.trim()
  const directives = new Map<string, string | true>()
  DIRECTIVE_RE.lastIndex = 0
  while (DIRECTIVE_RE.lastIndex < input.length) {
    const match = DIRECTIVE_RE.exec(input)
    if (!match) {
      return
    }
    const name = match[1]!.toLowerCase()
    if (!directives.has(name)) {
      directives.set(name, match[2] ?? true)
    }
  }
  return directives.size ? directives : undefined
}
