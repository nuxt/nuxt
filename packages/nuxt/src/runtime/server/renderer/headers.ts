/**
 * `policy` with the directives of `previous` that do not restrict what a page loads, such as
 * `frame-ancestors`, as further policies: browsers enforce every policy in a list.
 *
 * @internal
 */
export function keepDocumentDirectives (policy: string, previous: string | null | undefined): string {
  const own = policy.split(/[;,]\s*/)
  const kept = (previous ?? '').split(',').map(value => value.split(';').map(directive => directive.trim())
    .filter(directive => directive && !/^[a-z-]+-src(?:-elem|-attr)?(?:\s|$)/i.test(directive) && !own.includes(directive)).join('; '))
  return [policy, ...kept.filter(Boolean)].join(', ')
}

/**
 * Layer `overlay` onto `base`, appending `set-cookie` values `base` lacks.
 *
 * @internal
 */
export function mergeHeaders (base: Headers, overlay: Headers): Headers {
  for (const [name, value] of overlay) {
    if (name === 'set-cookie') { continue }
    base[name === 'vary' && base.get(name) !== value ? 'append' : 'set'](name, value)
  }
  const cookies = overlay.getSetCookie()
  if (cookies.length) {
    const existing = new Set(base.getSetCookie())
    for (const cookie of cookies) {
      if (!existing.has(cookie)) {
        base.append('set-cookie', cookie)
      }
    }
  }
  return base
}

/** Where `nuxt/server` holds the sessions of an event, and what identifies a request to them. */
export const SESSIONS: unique symbol = Symbol.for('nuxt:sessions') as never

/**
 * Let the `cache-control` of a `Response` a handler returns replace the `private` that using a
 * session adds to the event's `headers`.
 *
 * @internal
 */
export function preferResponseCacheControl (response: Response, headers: Headers): void {
  if (headers.get('cache-control') === 'private' && response.headers.has('cache-control')) {
    headers.delete('cache-control')
  }
}
