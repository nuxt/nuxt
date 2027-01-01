import { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'srvx'
import { withoutTrailingSlash } from 'ufo'
import { SESSIONS } from 'nuxt/internal/renderer/headers'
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
    // the page sees what middleware has done to a session, such as clearing it
    ;(event as { [SESSIONS]?: unknown })[SESSIONS] = (incoming as { [SESSIONS]?: unknown })[SESSIONS]
  }
  if (!BASE_URL || (event.url.pathname !== BASE_URL && !event.url.pathname.startsWith(BASE_URL_PREFIX))) {
    return event
  }

  event.url = withoutBaseURL(event.url, BASE_URL)

  return event
}

/** Remove the cookies from `headers` that `sent` sets too, as a browser keeps the last one of a name. */
export function removeCookies (headers: Headers, sent: Headers): void {
  const cookieName = (cookie: string) => cookie.split('=', 1)[0]
  const names = new Set(sent.getSetCookie().map(cookieName))
  const kept = headers.getSetCookie().filter(cookie => !names.has(cookieName(cookie)))
  headers.delete('set-cookie')
  for (const cookie of kept) {
    headers.append('set-cookie', cookie)
  }
}

function moveResponse (from: H3Event, to: H3Event): void {
  const { headers, errHeaders } = from.res
  removeCookies(errHeaders, headers)
  // h3 adds `errHeaders` to an error response, where what is moved would override what the render sets
  for (const [name, value] of [...headers]) {
    to.res.headers.append(name, value)
    headers.delete(name)
    if (name !== 'set-cookie' && errHeaders.get(name) === value) {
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
