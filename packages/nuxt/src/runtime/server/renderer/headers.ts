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
      continue
    }
    base.set(name, value)
  }
  const cookies = overlay.getSetCookie()
  if (cookies.length) {
    const existing = new Set(base.getSetCookie())
    for (const cookie of cookies) {
      if (!existing.has(cookie)) {
        base.append('set-cookie', cookie)
        existing.add(cookie)
      }
    }
  }
  return base
}

/** Where `nuxt/server` holds the sessions of an event, and what identifies a request to them. */
export const SESSIONS: unique symbol = Symbol.for('nuxt:sessions') as never

const DIRECTIVE_RE = /[\s,]*([^\s=,"]+)(?:=("(?:[^"\\]|\\.)*"|[^\s,]*))?\s*(?:,[\s,]*|$)/y
const SHARED_CACHE_DIRECTIVES = new Set(['public', 'private', 's-maxage'])

function parseCacheDirectives (value: string): Array<{ raw: string, name: string, value?: string }> | undefined {
  const directives: Array<{ raw: string, name: string, value?: string }> = []
  DIRECTIVE_RE.lastIndex = 0
  while (DIRECTIVE_RE.lastIndex < value.length) {
    const match = DIRECTIVE_RE.exec(value)
    if (!match || match[0].length === 0) { return undefined }
    const name = match[1]!.toLowerCase()
    const raw = match[2] === undefined ? match[1]! : `${match[1]!}=${match[2]}`
    directives.push({ raw, name, value: match[2] })
  }
  return directives
}

/**
 * Whether `value` carries an unqualified `no-store` or `private` Cache-Control directive.
 *
 * @internal
 */
export function hasCacheDirective (value: string | null | undefined, directive: 'no-store' | 'private'): boolean {
  if (!value) { return false }
  const directives = parseCacheDirectives(value)
  if (!directives) { return false }
  if (directive === 'no-store' && directives.some(item => item.name === 'must-understand')) { return false }
  return directives.some(item => item.name === directive && (directive !== 'private' || item.value === undefined))
}

/**
 * Add the `cache-control` of the `response` a handler returns to a `private` or `no-store` policy
 * already on `headers`. What lets a shared cache store the response is left out, as the handler
 * may not know that middleware used a session. Returns whether `headers` already carried a
 * `private` or `no-store` directive.
 *
 * @internal
 */
export function mergeCacheControl (headers: Headers, response: Headers): boolean {
  const pending = headers.get('cache-control')
  if (!pending) { return false }
  const isNoStore = hasCacheDirective(pending, 'no-store')
  const isPrivate = hasCacheDirective(pending, 'private')
  if (!isNoStore && !isPrivate) { return false }
  if (isNoStore) { return true }
  const own = response.get('cache-control')
  if (!own) { return true }

  const kept = parseCacheDirectives(pending)!
  const incoming = parseCacheDirectives(own)
  if (!incoming) { return true }
  const seen = new Set(kept.map(item => item.name))
  const merged = kept.map(item => item.raw)
  for (const item of incoming) {
    if (!SHARED_CACHE_DIRECTIVES.has(item.name) && !seen.has(item.name)) {
      merged.push(item.raw)
      seen.add(item.name)
    }
  }
  headers.set('cache-control', merged.join(', '))
  return true
}
