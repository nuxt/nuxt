import { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'srvx'
import { withoutTrailingSlash } from 'ufo'
import { urlHash } from 'nuxt/internal/renderer/url'

/**
 * The base URL nitro registers its routes under, inlined at build time.
 *
 * A relative base (`./`) is resolved in the browser and never reaches a request path, and a base set
 * at runtime is handled by the `base-url` middleware instead, so in both cases this is empty.
 */
const BASE_URL = /* @__PURE__ */ (() => {
  const base = import.meta.baseURL
  return !base || base === '/' || /^\.(?:$|\/)/.test(base) ? '' : withoutTrailingSlash(base)
})()

const BASE_URL_PREFIX = BASE_URL + '/'

/**
 * Copy a request URL with `base` removed from its path.
 */
export function withoutBaseURL (url: URL, base: string): URL {
  const href = url.href
  const path = (url.pathname.slice(base.length) || '/') + url.search + urlHash(url)
  const protocolEnd = href.indexOf('://')
  const originEnd = protocolEnd === -1 ? -1 : href.indexOf('/', protocolEnd + 3)

  // Taking the origin from `href` keeps this to a single parse
  return originEnd === -1
    ? new URL(path, url.origin)
    : new URL(href.slice(0, originEnd) + path)
}

/**
 * Create the event for a Nuxt render, with the base URL removed from the request path.
 *
 * Nitro matches routes with the base URL still attached, whereas the app router, the page matcher
 * and payload URLs all work with paths relative to the base.
 */
export function createEvent (request: ServerRequest, incoming?: H3Event): H3Event {
  const event = new H3Event(request, incoming?.context, incoming?.app)
  if (incoming) {
    moveResponse(incoming, event)
  }
  if (!BASE_URL || (event.url.pathname !== BASE_URL && !event.url.pathname.startsWith(BASE_URL_PREFIX))) {
    return event
  }

  event.url = withoutBaseURL(event.url, BASE_URL)

  return event
}

/** Remove the cookies from `headers` that `sent` sets for the same scope, as a browser keeps the last one. */
export function removeCookies (headers: Headers, sent: Headers): void {
  const existing = headers.getSetCookie()
  const sentCookies = sent.getSetCookie()
  if (!existing.length || !sentCookies.length) { return }
  const keys = new Set(sentCookies.map(cookieKey))
  const kept = existing.filter(cookie => !keys.has(cookieKey(cookie)))
  headers.delete('set-cookie')
  for (const cookie of kept) {
    headers.append('set-cookie', cookie)
  }
}

function cookieKey (cookie: string): string {
  const [pair, ...attrs] = cookie.split(';')
  let domain = ''
  let path = ''
  let partitioned = ''
  for (const attr of attrs) {
    const eq = attr.indexOf('=')
    if (eq === -1) {
      if (attr.trim().toLowerCase() === 'partitioned') { partitioned = '1' }
      continue
    }
    const key = attr.slice(0, eq).trim().toLowerCase()
    const value = attr.slice(eq + 1).trim()
    if (key === 'domain' && value) {
      domain = value.replace(/^\./, '').toLowerCase()
    } else if (key === 'path' && value.startsWith('/')) {
      path = value
    }
  }
  return `${pair!.split('=', 1)[0]!.trim()}\0${domain}\0${path}\0${partitioned}`
}

/** Remove `vary` tokens from `headers` that `sent` already covers. */
export function removeVary (headers: Headers, sent: Headers): void {
  const existing = headers.get('vary')
  const sentVary = sent.get('vary')
  if (!existing || !sentVary) { return }
  const covered = new Set(sentVary.split(',').map(token => token.trim().toLowerCase()).filter(Boolean))
  if (covered.has('*')) {
    headers.delete('vary')
    return
  }
  const kept = existing.split(',').map(token => token.trim()).filter(token => token && !covered.has(token.toLowerCase()))
  if (kept.length) {
    headers.set('vary', kept.join(', '))
  } else {
    headers.delete('vary')
  }
}

function keepsPrivate (value: string): boolean {
  const unquoted = value.replace(/"(?:[^"\\]|\\.)*"/g, '""')
  return /(?:^|,)\s*private\s*(?:,|$)/i.test(unquoted)
    || (/(?:^|,)\s*no-store\s*(?:,|$)/i.test(unquoted) && !/(?:^|,)\s*must-understand\s*(?:,|$)/i.test(unquoted))
}

function moveResponse (from: H3Event, to: H3Event): void {
  const { headers, errHeaders } = from.res
  removeCookies(errHeaders, headers)
  removeVary(errHeaders, headers)
  // h3 adds `errHeaders` to an error response, where what is moved would override what the render sets
  for (const [name, value] of [...headers]) {
    to.res.headers.append(name, value)
    headers.delete(name)
    if (name === 'set-cookie' || name === 'vary') { continue }
    const errValue = errHeaders.get(name)
    if (errValue !== null && (errValue === value || (name === 'cache-control' && errValue === 'private' && keepsPrivate(value)))) {
      errHeaders.delete(name)
    }
  }
  if (from.res.status !== undefined) {
    to.res.status = from.res.status
    from.res.status = undefined
  }
  if (from.res.statusText !== undefined) {
    to.res.statusText = from.res.statusText
    from.res.statusText = undefined
  }
}

/** A path nitro routes with the base URL removed, or `undefined` for a path outside the base URL. */
export function withoutBaseURLPath (path: string, base = BASE_URL): string | undefined {
  if (!base || path.startsWith(base + '/')) { return path.slice(base.length) }
  return path === base ? '/' : undefined
}

/** Prefix a base-relative path so it addresses the route nitro registered for it. */
export function withBaseURL (path: string): string {
  return BASE_URL + path
}
