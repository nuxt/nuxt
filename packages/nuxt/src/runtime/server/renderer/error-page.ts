import { NUXT_CSP, NUXT_CSP_POLICY, NUXT_PRERENDER_ERROR_PAGES } from 'nuxt/internal/renderer-config'

import { STATIC_ERROR_CSP } from './csp'
import { NUXT_ERROR_SIGNATURE, describeError, isExpectedError, withLegacyStatus } from './error'
import type { DescribedError, SSRError } from './error'
import type { DevErrorReport } from '../dev-error'
import { keepDocumentDirectives, mergeCacheControl, mergeHeaders } from './headers'
import { isRenderingError, runInErrorRender } from './render-context'
import type { NuxtRendererOptions, RendererEvent } from './runtime'

/**
 * Answer a failed render with the app's own error page, rendered on the same event so the
 * headers and cookies the failed render wrote survive. There is one attempt: an error page
 * that throws is answered with the static template, carrying the status the app failed with.
 */
export async function renderErrorResponse (runtime: NuxtRendererOptions, event: RendererEvent, error: unknown, render: (ssrError: SSRError) => Promise<Response>): Promise<Response> {
  const described = describeError(error)

  if (isRenderingError()) {
    await captureError(runtime, event, error, ['error-page'])
    return staticErrorResponse(runtime, event, described, undefined)
  }

  await captureError(runtime, event, error)
  const devError = import.meta.dev
    ? await runtime.onDevError?.(error, event, { expected: isExpectedError(error, described) }).catch(() => undefined)
    : undefined

  // the failed render shares this event, so its status line must not outlive it
  event.res.status = undefined
  event.res.statusText = undefined

  let rendered: Response
  try {
    const ssrError = await toSSRError(described, error, event)
    rendered = await runInErrorRender(() => render(ssrError))
  } catch (nested) {
    await captureError(runtime, event, nested, ['error-page'])
    return staticErrorResponse(runtime, event, described, devError)
  }

  const headers = new Headers(rendered.headers)
  const own = new Headers(described.headers)
  if (mergeCacheControl(headers, own)) { own.delete('cache-control') }
  mergeHeaders(headers, own)
  headers.set('content-type', 'text/html;charset=utf-8')

  let body: BodyInit | null = rendered.body
  if (import.meta.dev && devError && !import.meta.test) {
    const html = await rendered.text()
    // the overlay is a development aid; never let it replace the real error
    body = await devError.overlay(html).catch(() => html)
  }

  // a redirect from the error page carries its own status; anything else answers with the error's
  return runtime.createResponse(body, {
    status: rendered.status && rendered.status !== 200 ? rendered.status : described.status,
    statusText: rendered.statusText || described.statusText,
    headers,
  })
}

/** Hand the error to the server runtime's error sink, which must never replace the error. */
export async function captureError (runtime: NuxtRendererOptions, event: RendererEvent, error: unknown, tags?: string[]): Promise<void> {
  try {
    await runtime.captureError?.(error, { event, tags })
  } catch {
    // a sink that throws has nothing left to report it through
  }
}

/** The error a payload carries for a render that failed, as the app is allowed to see it. */
export function toPayloadError (error: unknown, event: RendererEvent): Promise<SSRError> {
  return toSSRError(describeError(error), error, event)
}

/** The error page of last resort, for when the app's own error page cannot render either. */
async function staticErrorResponse (runtime: NuxtRendererOptions, event: RendererEvent, described: DescribedError, devError: DevErrorReport | undefined): Promise<Response> {
  const headers = new Headers(event.res.headers)
  const own = new Headers(described.headers)
  if (mergeCacheControl(headers, own)) { own.delete('cache-control') }
  mergeHeaders(headers, own)
  headers.set('content-type', 'text/html;charset=utf-8')
  const init = { status: described.status, statusText: described.statusText, headers }

  if (import.meta.dev && devError) {
    const page = await devError.page().catch(() => undefined)
    if (page) {
      return runtime.createResponse(page, init)
    }
  }

  if (NUXT_CSP) {
    const { headerName, hash } = NUXT_CSP_POLICY!
    headers.set(headerName, keepDocumentDirectives(STATIC_ERROR_CSP, headers.get(headerName) ?? hash))
  }
  const { template } = await import('./error-template')
  return runtime.createResponse(template({
    status: described.status,
    statusText: described.statusText,
    ...(import.meta.dev && { description: described.message }),
  }), init)
}

/** The caught error in the shape `error.vue` receives through the payload. */
async function toSSRError (described: DescribedError, error: unknown, event: RendererEvent): Promise<SSRError> {
  const candidate = (error || {}) as { fatal?: boolean, unhandled?: boolean, stack?: string, cause?: unknown }
  const ssrError = withLegacyStatus({
    status: described.status,
    statusText: described.statusText,
    message: described.message,
    data: described.data,
    fatal: candidate.fatal ?? false,
    unhandled: candidate.unhandled,
    url: event.url.href,
    ...(import.meta.dev && { stack: candidate.stack }),
    [NUXT_ERROR_SIGNATURE]: true,
  }) as SSRError

  if (import.meta.dev && candidate.cause !== undefined) {
    const { serializeErrorCause } = await import('nuxt/internal/dev-error')
    ;(ssrError as { cause?: unknown }).cause = serializeErrorCause(candidate.cause)
  }

  return ssrError
}

const ERROR_PAGE_RE = /^\/(\d{3})\.html$/
const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Page Not Found',
  410: 'Gone',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
}

/** The status of a static error page (`404.html` etc.) the build prerenders. */
export function isPrerenderedErrorPage (pathname: string): number | undefined {
  const status = Number(ERROR_PAGE_RE.exec(pathname)?.[1])
  return status && NUXT_PRERENDER_ERROR_PAGES.includes(status) ? status : undefined
}

/**
 * Synthesise the error a static error page renders with, so the page is server-rendered at
 * build time rather than written out as an empty SPA shell.
 */
export function getPrerenderedErrorPage (event: RendererEvent): SSRError | undefined {
  const status = isPrerenderedErrorPage(event.url.pathname)
  if (!status) { return undefined }

  const statusText = STATUS_TEXT[status] || 'Error'
  return withLegacyStatus({
    status,
    statusText,
    message: statusText,
    fatal: false,
    url: event.url.href,
    [NUXT_ERROR_SIGNATURE]: true,
  }) as SSRError
}
