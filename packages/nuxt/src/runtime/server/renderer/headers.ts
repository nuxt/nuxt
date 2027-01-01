import { appendVary } from './error.ts'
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
    if (name === 'vary') {
      appendVary(base, value)
    } else if (name === 'cache-control' && value === 'private' && /(?:^|,)\s*(?:no-store|private)(?:\s*,|\s*$)/i.test(base.get('cache-control') || '')) {
      continue
    } else {
      base.set(name, value)
    }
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
