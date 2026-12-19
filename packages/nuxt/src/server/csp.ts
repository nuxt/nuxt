import type { RequestEvent } from 'nuxt/schema'

/**
 * Full HTTP CSP headers computed for a prerendered route, including directives stripped from `<meta>`
 * (`frame-ancestors`, `report-uri`, `sandbox`).
 *
 * @since 5.0.0
 */
export interface PrerenderCspHeaders {
  /** Target CSP header name (`'content-security-policy'` or `'content-security-policy-report-only'`). */
  headerName: 'content-security-policy' | 'content-security-policy-report-only'
  /** Full serialized CSP policy value, including computed inline and SRI hashes. */
  headerValue: string
  /** Serialized `Reporting-Endpoints` header value, when `csp.reporting` is configured. */
  reportingEndpoints?: string
}

interface CspRequestContext {
  nuxt?: {
    '~cspNonce'?: string
    '~cspHeader'?: string
    '~cspHeaderName'?: 'content-security-policy' | 'content-security-policy-report-only'
    '~cspReportingEndpoints'?: string
  }
}

/**
 * Returns the Content Security Policy nonce generated for the current SSR request,
 * or `undefined` when CSP nonces are disabled, on prerendered routes, or on cached routes.
 *
 * @since 5.0.0
 */
export function getCspNonce (event: Pick<RequestEvent, 'context'>): string | undefined {
  return (event.context as CspRequestContext | undefined)?.nuxt?.['~cspNonce']
}

/**
 * Returns the full HTTP CSP headers computed during prerendering for the current route
 * (including directives stripped from `<meta>`, such as `frame-ancestors` and `report-uri`),
 * or `undefined` outside prerendering or when CSP is disabled.
 *
 * Useful inside a `render:html` renderer plugin to emit platform header files (`_headers`, `vercel.json`).
 *
 * @since 5.0.0
 */
export function getPrerenderCspHeaders (event: Pick<RequestEvent, 'context'>): PrerenderCspHeaders | undefined {
  const nuxt = (event.context as CspRequestContext | undefined)?.nuxt
  if (!nuxt?.['~cspHeader'] || !nuxt['~cspHeaderName']) {
    return undefined
  }
  return {
    headerName: nuxt['~cspHeaderName'],
    headerValue: nuxt['~cspHeader'],
    ...(nuxt['~cspReportingEndpoints'] && { reportingEndpoints: nuxt['~cspReportingEndpoints'] }),
  }
}
