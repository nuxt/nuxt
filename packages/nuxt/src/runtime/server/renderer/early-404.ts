import { NUXT_PAGE_MATCHER } from 'nuxt/internal/renderer-config'
import type { NuxtRendererOptions, RendererEvent } from './runtime'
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
 * When a `cache` route rule covers the path, its `maxAge` is advertised on
 * GET/HEAD misses too, so CDNs can absorb repeat probes for unknown paths.
 */
export function throwIfUnmatchedPagePath (options: NuxtRendererOptions, event: RendererEvent, routeOptions: { cache?: { maxAge?: number } | false }): void {
  const url = event.url
  if (matchesPageRoute(url.pathname)) {
    return
  }
  const path = url.pathname + url.search
  const maxAge = routeOptions.cache ? routeOptions.cache.maxAge : undefined
  const cacheable = !!maxAge && maxAge > 0 && (event.req.method === 'GET' || event.req.method === 'HEAD')
  if (cacheable) {
    event.res.headers.set('cache-control', `public, max-age=${maxAge}`)
  }
  throw options.createError({
    status: 404,
    statusText: `Page not found: ${path}`,
    data: { path },
  })
}
