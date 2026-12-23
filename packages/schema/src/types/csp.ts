export type CSPDirective =
  | 'default-src'
  | 'base-uri'
  | 'child-src'
  | 'connect-src'
  | 'fenced-frame-src'
  | 'font-src'
  | 'form-action'
  | 'frame-ancestors'
  | 'frame-src'
  | 'img-src'
  | 'manifest-src'
  | 'media-src'
  | 'object-src'
  | 'report-to'
  | 'report-uri'
  | 'require-trusted-types-for'
  | 'sandbox'
  | 'script-src'
  | 'script-src-attr'
  | 'script-src-elem'
  | 'style-src'
  | 'style-src-attr'
  | 'style-src-elem'
  | 'trusted-types'
  | 'upgrade-insecure-requests'
  | 'worker-src'

export type CSPDirectives = { [Directive in CSPDirective]?: string[] | boolean }

export interface CSPOptions {
  /** Directives to set in place of the default ones: a list of sources, `true` for a directive without a value, or `false` to remove it. */
  directives?: CSPDirectives
  /**
   * Send `Content-Security-Policy-Report-Only`, which reports violations without blocking them.
   * Prerendered pages have no policy in this mode, as browsers do not support it in a `<meta>` tag.
   * @default false
   */
  reportOnly?: boolean
  /**
   * Allow the inline scripts and styles Nuxt renders with a nonce for each request. Set to `false` when a CDN in front of the app caches HTML.
   * Cached and prerendered routes always use hashes.
   * @default true
   */
  nonce?: boolean
}

export type ResolvedCSPOptions = Required<CSPOptions>

/**
 * The policies of a build, in which a placeholder stands for the nonce or hashes of a response.
 * @internal
 */
export interface CompiledCSP {
  headerName: 'content-security-policy' | 'content-security-policy-report-only'
  nonce?: string
  hash: string
  meta?: string
}
