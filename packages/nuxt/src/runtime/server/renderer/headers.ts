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
 * Add the `cache-control` of the `response` a handler returns to the `private` that using a
 * session sets on the event's `headers`. What lets a shared cache store the response is left
 * out, as the handler may not know that middleware used a session.
 *
 * @internal
 */
export function mergeCacheControl (headers: Headers, response: Headers): void {
  const own = response.get('cache-control')
  if (own && headers.get('cache-control') === 'private') {
    headers.set('cache-control', ['private', ...own.split(',').map(directive => directive.trim()).filter(directive => directive && !/^(?:public|private|s-maxage)\b/i.test(directive))].join(', '))
  }
}
