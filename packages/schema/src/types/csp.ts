export type CSPKeyword =
  | '\'self\''
  | '\'none\''
  | '\'unsafe-inline\''
  | '\'unsafe-eval\''
  | '\'strict-dynamic\''
  | '\'unsafe-hashes\''
  | '\'wasm-unsafe-eval\''
  | '\'report-sample\''
  | '\'script\''
  | 'https:'
  | 'http:'
  | 'data:'
  | 'blob:'
  | 'ws:'
  | 'wss:'
  | (string & {})

export type CSPSandboxValue =
  | 'allow-downloads'
  | 'allow-downloads-without-user-activation'
  | 'allow-forms'
  | 'allow-modals'
  | 'allow-orientation-lock'
  | 'allow-pointer-lock'
  | 'allow-popups'
  | 'allow-popups-to-escape-sandbox'
  | 'allow-presentation'
  | 'allow-same-origin'
  | 'allow-scripts'
  | 'allow-storage-access-by-user-activation'
  | 'allow-top-navigation'
  | 'allow-top-navigation-by-user-activation'
  | 'allow-top-navigation-to-custom-protocols'
  | (string & {})

export type CSPHashAlgorithm = 'sha256' | 'sha384' | 'sha512'

export type CSPNonceDirective = 'script-src' | 'script-src-elem' | 'style-src' | 'style-src-elem'

export type CSPSourceDirective =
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
  | 'script-src'
  | 'script-src-attr'
  | 'script-src-elem'
  | 'style-src'
  | 'style-src-attr'
  | 'style-src-elem'
  | 'worker-src'

export type CSPSourceMap = Partial<Record<CSPSourceDirective, CSPKeyword | readonly CSPKeyword[]>>

export type CSPDirectiveValue = CSPKeyword[] | false | undefined

export interface CSPDirectives {
  'default-src'?: CSPDirectiveValue
  'base-uri'?: CSPDirectiveValue
  'child-src'?: CSPDirectiveValue
  'connect-src'?: CSPDirectiveValue
  'fenced-frame-src'?: CSPDirectiveValue
  'font-src'?: CSPDirectiveValue
  'form-action'?: CSPDirectiveValue
  'frame-ancestors'?: CSPDirectiveValue
  'frame-src'?: CSPDirectiveValue
  'img-src'?: CSPDirectiveValue
  'manifest-src'?: CSPDirectiveValue
  'media-src'?: CSPDirectiveValue
  'object-src'?: CSPDirectiveValue
  'script-src'?: CSPDirectiveValue
  'script-src-attr'?: CSPDirectiveValue
  'script-src-elem'?: CSPDirectiveValue
  'style-src'?: CSPDirectiveValue
  'style-src-attr'?: CSPDirectiveValue
  'style-src-elem'?: CSPDirectiveValue
  'worker-src'?: CSPDirectiveValue
  'sandbox'?: boolean | CSPSandboxValue[]
  'upgrade-insecure-requests'?: boolean
  'report-to'?: string | false
  'report-uri'?: string | string[] | false
  'require-trusted-types-for'?: ('\'script\'' | (string & {}))[] | false
  'trusted-types'?: ('none' | 'default' | '\'allow-duplicates\'' | (string & {}))[] | false
}

export type CSPPreset = 'strict' | 'none'

export interface CSPOptions {
  /**
   * Enable built-in Content Security Policy support.
   * @default true
   */
  enabled?: boolean
  /**
   * Base directive preset.
   * - `'strict'`: Modern nonce/hash-based strict CSP (`default-src 'self'`, `base-uri 'none'`, `object-src 'none'`, `frame-ancestors 'none'`, `script-src 'strict-dynamic'`, `style-src 'self'`, `style-src-attr 'unsafe-inline'`, `img-src 'self' data:`, `font-src 'self' data:`).
   * - `'none'`: Start from an empty directive map and define all directives explicitly.
   * @default 'strict'
   */
  preset?: CSPPreset
  /**
   * Emit `Content-Security-Policy-Report-Only` instead of enforcing `Content-Security-Policy`.
   * When `true`, no enforcing `<meta http-equiv="Content-Security-Policy">` tag is emitted for prerendered pages.
   * @default false
   */
  reportOnly?: boolean
  /**
   * CSP directives to apply. Each key overrides the corresponding directive from `preset`;
   * set a directive to `false` to remove it.
   */
  directives?: CSPDirectives
  /**
   * Per-request cryptographic nonce generation for uncached SSR responses.
   * Set to `false` to use hash-based CSP instead of nonces.
   * Pass `{ directives }` to specify which directives receive the nonce token.
   * @default true
   */
  nonce?: boolean | { directives?: CSPNonceDirective[] }
  /**
   * Compute build-time Subresource Integrity (`integrity`) hashes for emitted client JS and CSS assets,
   * and attach `integrity` and `crossorigin` attributes to rendered `<script>` and `<link>` tags.
   * @default true
   */
  sri?: boolean | {
    /**
     * Hash algorithm for SRI digests.
     * @default 'sha384'
     */
    algorithm?: CSPHashAlgorithm
  }
  /**
   * Hash algorithm for inline `<script>` and `<style>` digests in SSG/prerendered and hash-mode SSR responses.
   * @default 'sha256'
   */
  hashAlgorithm?: CSPHashAlgorithm
  /**
   * Emit a `<meta http-equiv="Content-Security-Policy">` tag on prerendered pages
   * containing computed inline script/style hashes and external asset SRI hashes.
   * Automatically skipped when `reportOnly` is `true`.
   * @default true
   */
  ssgMeta?: boolean
  /**
   * Named reporting endpoints emitted via the `Reporting-Endpoints` HTTP header
   * (paired with the CSP `report-to` directive). When a single endpoint is configured
   * and `directives['report-to']` is not set, `report-to` is populated automatically.
   *
   * @example { 'csp-endpoint': 'https://reports.example.com/csp' }
   */
  reporting?: Record<string, string>
}

export type CSPConfig = boolean | CSPPreset | CSPOptions

/** Per-route CSP configuration accepted in `routeRules`. */
export type CSPRouteRule = boolean | CSPPreset | Pick<CSPOptions, 'preset' | 'reportOnly' | 'directives' | 'nonce' | 'hashAlgorithm' | 'ssgMeta' | 'reporting'>

export interface ResolvedCSPOptions {
  enabled: boolean
  preset: CSPPreset
  reportOnly: boolean
  directives: CSPDirectives
  nonce: false | { directives?: CSPNonceDirective[] }
  sri: false | { algorithm: CSPHashAlgorithm }
  hashAlgorithm: CSPHashAlgorithm
  ssgMeta: boolean
  reporting?: Record<string, string>
}

/**
 * Pre-split policy template for O(1) hash insertion at render time.
 * `segments.length === slots.length + 1`. Each slot is `0` for script hashes or `1` for style hashes.
 * @internal
 */
export interface CompiledHashTemplate {
  segments: readonly string[]
  slots: readonly (0 | 1)[]
}

/**
 * Build environment a CSP policy is compiled for.
 * @internal
 */
export interface CompileCspContext {
  dev: boolean
  https: boolean
  cdnOrigin?: string
  /** Sources registered with `addCspSources()`, by directive. */
  moduleSources?: Partial<Record<CSPSourceDirective, string[]>>
  staticScriptHashes?: readonly string[]
  staticStyleHashes?: readonly string[]
}

/**
 * The CSP configuration the SSR renderer compiles its policies from.
 * @internal
 */
export interface CspRendererInput {
  global?: ResolvedCSPOptions
  /** CSP route rules by the ID that `~cspRules` route-rule markers refer to. */
  rules?: Record<string, CSPRouteRule>
  context: CompileCspContext
}

/**
 * Compiled CSP policy consumed directly by the SSR renderer.
 * @internal
 */
export interface CompiledCSPPolicy {
  headerName: 'content-security-policy' | 'content-security-policy-report-only'
  reportOnly: boolean
  nonce: boolean
  ssgMeta: boolean
  hashAlgorithm: CSPHashAlgorithm
  /** Segments joined with the per-request nonce (`nonceParts.join(nonce)`). */
  nonceParts?: readonly string[]
  /** Header value without nonces or hashes, set when the policy has no hash targets. */
  staticHeader?: string
  /** Hash-mode HTTP header template (cached SSR routes or `nonce: false` with hashes). */
  hashHeaderTemplate?: CompiledHashTemplate
  /** Prerender `<meta http-equiv="Content-Security-Policy">` template with forbidden directives stripped. */
  metaTemplate?: CompiledHashTemplate
  /** Pre-serialized RFC 8941 `Reporting-Endpoints` header value. */
  reportingEndpoints?: string
  /** Build-time `app.cdnURL` origin baked into the policy, for detecting runtime `NUXT_APP_CDN_URL` overrides. */
  buildCdnOrigin?: string
  /** Directives that accept a runtime `NUXT_APP_CDN_URL` origin override. */
  runtimeCdnDirectives?: readonly string[]
}
