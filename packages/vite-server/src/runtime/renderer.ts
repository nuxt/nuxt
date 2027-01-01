import { joinURL, withQuery } from 'ufo'
import { SSR_ERROR_PARAM, appendVary, describeError, encodeSSRError, isExpectedError, isJsonRequest, isRaisedByApp } from 'nuxt/internal/renderer/error'
import type { DescribedError } from 'nuxt/internal/renderer/error'
import { encodeDocument } from 'nuxt/internal/renderer/encode'
import { SESSIONS, keepDocumentDirectives, mergeCacheControl, mergeHeaders } from 'nuxt/internal/renderer/headers'
import { claimServerHooks } from 'nuxt/internal/server-default'
import { createError } from 'nuxt/server'
import type { NuxtRendererOptions } from 'nuxt/internal/renderer/runtime'
import { buildAssetsURL, publicAssetsURL } from '#internal/nuxt/paths'

import { withBaseURL, withoutBaseURL } from './base.ts'
import { createRequestEvent } from './event.ts'
import { callServerHandler } from './handlers.ts'
import type { FindServerHandler } from './handlers.ts'

/** The renderer, as `createNuxtRenderer()` returns it. */
export interface NuxtRenderer {
  fetch: (event: ReturnType<typeof createRequestEvent>) => Promise<Response>
}

/**
 * Route rules matched for a path and request method, as the build's compiled matcher resolves
 * them. Keys a module declares through `RouteRuleConfigExtensions` are carried as well.
 */
export type MatchRouteRules = (path: string, method?: string) => {
  'ssr'?: boolean
  'streaming'?: boolean
  'noScripts'?: boolean
  'prerender'?: boolean
  'redirect'?: { to: string, status?: number, base?: string } | false
  'headers'?: Record<string, string>
}

/**
 * The capabilities `@nuxt/vite-server` provides to the renderer. Everything comes from the
 * platform or from values the build serialised, so the same options run on a node server
 * and in a web-standard worker.
 *
 * Route rules come from the matcher the build compiled, so a route is server-rendered
 * unless a rule says otherwise. The renderer reads request paths relative to `baseURL`.
 */
export function createRendererOptions (runtimeConfig: NuxtRendererOptions['runtimeConfig'], matchRouteRules: MatchRouteRules, baseURL = '/', prerender?: NuxtRendererOptions['prerender']): NuxtRendererOptions {
  // loaded up front, as a runtime may drop a request's pending work once it has responded
  const devErrors = import.meta.dev ? import('./dev-error.ts') : undefined

  const hooks = claimServerHooks()

  return {
    runtimeConfig,
    buildAssetsURL,
    publicAssetsURL,
    getRouteRules: event => ({
      ssr: true,
      ...matchRouteRules(withBaseURL(event.url.pathname, baseURL), event.req.method),
    }),
    matchRouteRules: (path, event) => ({ ssr: true, ...matchRouteRules(withBaseURL(path, baseURL), event.req.method) }),
    hooks: () => hooks,
    createResponse: (body, init) => new Response(body, init),
    createDocumentResponse: (chunks, init) => new Response(encodeDocument(chunks), init),
    createError: init => createError(init),
    prerender,
    onRenderSuccess: devErrors
      ? (event) => {
          devErrors.then(({ clearErrorReport }) => clearErrorReport(new URL(event.req.url))).catch(() => {})
        }
      : undefined,
    captureError: (error) => {
      // in development the live error channel reports and prints the error itself
      if (!import.meta.dev && ((error as { status?: number } | null)?.status || 500) >= 500) {
        console.error(error)
      }
    },
    onDevError: devErrors
      ? (error, event, options) => devErrors.then(({ observeDevError }) => observeDevError(error, event.req, options))
      : undefined,
    renderDevBadge: devErrors
      ? (event, nonce) => devErrors.then(({ renderDevBadge }) => renderDevBadge(event.req, nonce))
      : undefined,
  }
}

/**
 * Header the crawler reads additional routes from. The renderer collects them on the
 * request event, which does not cross the handler boundary, so they ride the response.
 */
const PRERENDER_HINTS_HEADER = 'x-nuxt-prerender'

/**
 * A web-standard handler over the renderer: it responds with the server handler a request
 * matches in `findServerHandler`, renders any other request, and renders the app's error page
 * for a request either one refused. In development it also serves the live error channel and
 * publishes what it failed on to it. `context` seeds the context of the request event, whose
 * URL the renderer reads relative to `baseURL`. A request outside `baseURL` is redirected
 * under it.
 */
export function createFetchHandler (renderer: NuxtRenderer, matchRouteRules: MatchRouteRules, baseURL = '/', findServerHandler?: FindServerHandler): (request: Request, context?: Record<string, unknown>) => Promise<Response> {
  const devCss = import.meta.dev
    ? import('./dev-css.ts').then((module) => {
        module.connectDevClientCss()
        return module
      })
    : undefined

  return async function fetch (request: Request, context?: Record<string, unknown>): Promise<Response> {
    if (import.meta.dev) {
      const devErrors = await import('./dev-error.ts')
      if (devErrors.isErrorChannelRequest(new URL(request.url).pathname)) {
        request.signal.throwIfAborted()
        return devErrors.fetchErrorChannel(request)
      }
    }
    request.signal.throwIfAborted()
    const event = createRequestEvent(request, context)
    if (devCss) {
      const existing = (event.context as { nuxt?: Record<string, unknown> }).nuxt
      if (!existing?.['~getDevClientCss']) {
        ;(event.context as { nuxt?: Record<string, unknown> }).nuxt = {
          ...existing,
          '~getDevClientCss': (await devCss).getDevClientCss,
        }
      }
    }
    const url = withoutBaseURL(event.url, baseURL)
    if (!url) {
      return new Response(null, { status: 302, headers: { location: withBaseURL(event.url.pathname, baseURL) + event.url.search } })
    }
    const rules = matchRouteRules(event.url.pathname, request.method)
    if (rules.redirect) {
      return redirectResponse(event, rules.redirect, rules.headers)
    }
    try {
      const handled = findServerHandler && await callServerHandler(findServerHandler, event, url.pathname, rules)
      if (handled) {
        return handled
      }
      request.signal.throwIfAborted()
      event.url = url
      const response = await renderer.fetch(event)
      applyHeaders(response, rules.headers)
      if (import.meta.prerender) {
        applyPrerenderHints(event, response)
      }
      return response
    } catch (error) {
      request.signal.throwIfAborted()
      const response = await renderError(renderer, request, error, event, rules, context)
      applyHeaders(response, rules.headers)
      if (import.meta.prerender) {
        applyPrerenderHints(event, response)
      }
      return response
    }
  }
}

function applyHeaders (response: Response, headers: Record<string, string> | undefined): void {
  for (const name in headers) {
    response.headers.set(name, headers[name]!)
  }
}

/**
 * Answer a `redirect` rule. A target carrying `**` moves a whole subtree: the tail of the
 * request past the prefix the rule matched under is interpolated into it. Targets naming a
 * parameter of the matched pattern are not resolved; those need a server runtime.
 */
function redirectResponse (event: ReturnType<typeof createRequestEvent>, redirect: { to: string, status?: number, base?: string }, headers: Record<string, string> | undefined): Response {
  const location = redirect.to.includes('**') ? resolveRedirectTarget(redirect.to, redirectTail(event.url.pathname, redirect.base)) : redirect.to
  const target = appendSearch(location, event.url.search)
  const response = new Response(redirectBody(target), {
    status: redirect.status ?? 307,
    headers: { 'location': target, 'content-type': 'text/html' },
  })
  applyHeaders(response, headers)
  return response
}

const LEADING_SEPARATORS_RE = /^(?:[/\\]|%(?:25)*(?:2f|5c))+/i
const QUERY_UNSAFE_RE = /[#&+;=?]/g

/**
 * Interpolate a tail into the `**` of a redirect target. A run of separators leading the tail
 * collapses to one, so the target stays on the origin it names, and a tail in the query or
 * fragment of the target is encoded as a single value.
 */
function resolveRedirectTarget (to: string, tail: string): string {
  const path = tail.replace(LEADING_SEPARATORS_RE, '/')
  if (to.endsWith('/**')) {
    return joinURL(to.slice(0, -3), path)
  }
  const index = to.indexOf('**')
  const query = to.search(/[?#]/)
  const value = path.replace(/^\//, '')
  return to.slice(0, index) + (query !== -1 && index > query ? value.replace(QUERY_UNSAFE_RE, char => '%' + char.charCodeAt(0).toString(16).toUpperCase()) : value) + to.slice(index + 2)
}

/**
 * The part of `path` past the segments `base` matched, which may differ in spelling from `base`.
 * A run of slashes or encoded slashes (`%2F`) separates two segments.
 */
function redirectTail (path: string, base: string | undefined): string {
  if (!base) { return path }
  return base.split('/').slice(1).reduce(rest => rest.replace(/^(?:\/|%2f)+(?:(?!%2f)[^/])*/i, ''), path)
}

/** A meta-refresh document, so a prerendered redirect is followed when served as a static file. */
function redirectBody (location: string): string {
  const encoded = location.replace(REDIRECT_UNSAFE_RE, char => REDIRECT_ESCAPES[char]!)
  return `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0; url=${encoded}"></head></html>`
}

const REDIRECT_ESCAPES: Record<string, string> = { '"': '%22', '\'': '%27', '<': '%3C', '>': '%3E', '&': '%26' }
const REDIRECT_UNSAFE_RE = /["'<>&]/g

/** Carry the request's query onto a redirect target, ahead of any fragment the target names. */
function appendSearch (target: string, search: string): string {
  if (!search) { return target }
  const hashIndex = target.indexOf('#')
  const path = hashIndex === -1 ? target : target.slice(0, hashIndex)
  const hash = hashIndex === -1 ? '' : target.slice(hashIndex)
  const separator = !path.includes('?') ? '?' : path.endsWith('?') || path.endsWith('&') ? '' : '&'
  return path + separator + search.slice(1) + hash
}

function applyPrerenderHints (event: ReturnType<typeof createRequestEvent>, response: Response): void {
  const paths = (event.context as { nuxt?: { prerenderRoutes?: string[] } }).nuxt?.prerenderRoutes
  if (!paths?.length) { return }

  response.headers.append(PRERENDER_HINTS_HEADER, paths.map(path => encodeURIComponent(path)).join(', '))
}

async function renderError (renderer: NuxtRenderer, request: Request, error: unknown, event: ReturnType<typeof createRequestEvent>, rules: ReturnType<MatchRouteRules>, context?: Record<string, unknown>): Promise<Response> {
  const described = describeError(error)
  const { status, statusText, message } = described
  const url = new URL(request.url)
  if (!import.meta.dev && !isRaisedByApp(error)) { console.error(error) }

  const devErrors = import.meta.dev ? await import('./dev-error.ts') : undefined
  const report = devErrors ? await devErrors.observeDevError(error, request, { expected: isExpectedError(error, described) }).catch(() => undefined) : undefined

  if (isJsonRequest(request, url.pathname)) {
    const body = {
      error: true,
      status,
      statusText,
      message,
      data: described.data,
      ...(import.meta.dev && { stack: (error as { stack?: string })?.stack?.split('\n').map(line => line.trim()) }),
    }
    return new Response(JSON.stringify(body), { status, statusText, headers: errorResponseHeaders(event, described, 'application/json;charset=utf-8') })
  }

  const isRenderingError = !!(event.context as { nuxt?: Record<string, unknown> }).nuxt?.['~rendering-error']

  if (!isRenderingError) {
    const errorEvent = createRequestEvent(new Request(withQuery(new URL('/__nuxt_error', url).href, {
      [SSR_ERROR_PARAM]: encodeSSRError({
        status,
        statusText,
        message,
        fatal: false,
        url: request.url,
        data: described.data,
        ...(import.meta.dev && { stack: (error as { stack?: string })?.stack }),
      }),
    }), { headers: request.headers }), context)
    // the error page sees what the failed request has done to a session, such as clearing it
    for (const [target, source] of [[errorEvent, event], [errorEvent.req, event.req]] as { [SESSIONS]?: unknown }[][]) {
      target![SESSIONS] = source![SESSIONS]
    }
    // while prerendering the two renders share one state, so routes the error page asks
    // for are reported alongside those the failed render collected before it threw
    const state = (import.meta.prerender ? (event.context as { nuxt?: Record<string, unknown> }).nuxt : undefined) || {}
    state['~rendering-error'] = true
    if (rules.ssr === false) {
      state.noSSR = true
    }
    const getDevClientCss = (context as { nuxt?: Record<string, unknown> } | undefined)?.nuxt?.['~getDevClientCss']
      ?? (event.context as { nuxt?: Record<string, unknown> }).nuxt?.['~getDevClientCss']
    if (getDevClientCss) {
      state['~getDevClientCss'] = getDevClientCss
    }
    if (devErrors) {
      const cause = devErrors.errorCause(error)
      if (cause !== undefined) {
        state['~error-cause'] = cause
      }
    }
    ;(errorEvent.context as { nuxt?: Record<string, unknown> }).nuxt = state
    if (import.meta.prerender) {
      ;(event.context as { nuxt?: Record<string, unknown> }).nuxt = state
    }

    const rendered = await renderer.fetch(errorEvent).catch(() => null)
    if (rendered) {
      const responseHeaders = errorResponseHeaders(event, described, 'text/html;charset=utf-8', rendered.headers)
      if (report && !import.meta.test) {
        const html = await rendered.text()
        // the overlay is a development aid; never let it replace the real error
        const body = await report.overlay(html).catch(() => html)
        return new Response(body, { status, statusText, headers: responseHeaders })
      }
      return new Response(rendered.body, { status, statusText, headers: responseHeaders })
    }
  }

  if (report) {
    const page = await report.page().catch(() => undefined)
    if (page) {
      return new Response(page, { status, statusText, headers: errorResponseHeaders(event, described, 'text/html;charset=utf-8') })
    }
  }

  return new Response(message, { status, statusText, headers: errorResponseHeaders(event, described, 'text/plain;charset=utf-8') })
}

function errorResponseHeaders (event: ReturnType<typeof createRequestEvent>, described: DescribedError, contentType: string, page?: Headers): Headers {
  const headers = new Headers(event.res.headers)
  if (page) {
    mergeHeaders(headers, page)
    // an error page that uses a session is `private`, which would let the browser store the response
    const cacheControl = event.res.headers.get('cache-control')
    if (cacheControl && /\bno-store\b/i.test(cacheControl)) { headers.set('cache-control', cacheControl) }
    for (const name of ['content-security-policy', 'content-security-policy-report-only']) {
      const policy = page.get(name)
      if (policy) { headers.set(name, keepDocumentDirectives(policy, event.res.headers.get(name))) }
    }
  }
  const own = new Headers(described.headers)
  if (headers.get('cache-control') === 'private') {
    mergeCacheControl(headers, own)
    own.delete('cache-control')
  }
  mergeHeaders(headers, own)
  headers.set('content-type', contentType)
  appendVary(headers, 'accept, sec-fetch-mode')
  return headers
}
