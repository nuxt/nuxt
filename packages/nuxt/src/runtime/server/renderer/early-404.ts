import { NUXT_PAGE_MATCHER } from 'nuxt/internal/renderer-config'
import type { NuxtRendererOptions, RendererEvent, RendererRouteRules } from './runtime'
import { withoutTrailingSlashes } from './url'
import { PAYLOAD_FILENAME } from './payload-request'

const PAYLOAD_SUFFIX = `/${PAYLOAD_FILENAME}`

/**
 * Normalize a request path for the page matchers compiled at build time. The lookup
 * is deliberately looser than vue-router matching (decoded, trailing slashes ignored,
 * payload URLs matched against the route they belong to).
 */
export function toPageMatcherPath (pathname: string): string {
  let path = pathname
  if (path.endsWith(PAYLOAD_SUFFIX)) {
    path = path.slice(0, -PAYLOAD_SUFFIX.length) || '/'
  }
  if (path.length > 1) {
    path = withoutTrailingSlashes(path) || '/'
  }
  if (path.includes('%')) {
    try {
      path = decodeURI(path)
    } catch {
      // matched in encoded form
    }
  }
  return path
}

/**
 * Whether a request path could match a page route. A miss is proof no page can
 * render, while a hit merely lets the request through to the app.
 */
function matchesPageRoute (pathname: string): boolean {
  return !!NUXT_PAGE_MATCHER?.('', toPageMatcherPath(pathname))
}

/**
 * Throw a 404 error for paths that cannot match any page route, so the app
 * (and its plugins and middleware) is never loaded for them.
 *
 * When given a `cache` route rule that does not vary by request, and the response has no
 * `cache-control` yet, GET/HEAD misses default to its `maxAge`, so CDNs can absorb repeat
 * probes for unknown paths. The error page can still replace it.
 */
export function throwIfUnmatchedPagePath (options: NuxtRendererOptions, event: RendererEvent, cache?: RendererRouteRules['cache']): void {
  if (matchesPageRoute(event.url.pathname)) {
    return
  }
  const path = event.url.pathname + event.url.search
  const maxAge = sharedMaxAge(cache)
  if (maxAge && (event.req.method === 'GET' || event.req.method === 'HEAD') && !event.res.headers.has('cache-control')) {
    event.res.headers.set('cache-control', `public, max-age=${maxAge}`)
  }
  throw options.createError({
    status: 404,
    statusText: `Page not found: ${path}`,
    data: { path },
  })
}

/** The `maxAge` of a cache rule whose responses are the same for every request to a URL. */
function sharedMaxAge (cache: RendererRouteRules['cache']): number | undefined {
  if (!cache || !cache.maxAge || cache.maxAge <= 0 || cache.sendCacheControl === false) {
    return
  }
  if (cache.varies?.length || cache.allowCookies?.length || cache.allowAuthorization) {
    return
  }
  return cache.maxAge
}
