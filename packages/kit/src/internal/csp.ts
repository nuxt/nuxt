import { createHash } from 'node:crypto'
import type { CSPDirectives, CSPHashAlgorithm, CSPNonceDirective, CSPPreset, CSPRouteRule, CSPSourceDirective, CSPSourceMap, CompiledCSPPolicy, CompiledHashTemplate, Nuxt, ResolvedCSPOptions } from '@nuxt/schema'

const META_FORBIDDEN_DIRECTIVES = new Set(['frame-ancestors', 'report-uri', 'sandbox'])

const STRICT_PRESET_DIRECTIVES: CSPDirectives = {
  'default-src': ['\'self\''],
  'base-uri': ['\'none\''],
  'object-src': ['\'none\''],
  'frame-ancestors': ['\'none\''],
  'script-src': ['\'strict-dynamic\''],
  'style-src': ['\'self\''],
  'style-src-attr': ['\'unsafe-inline\''],
  'img-src': ['\'self\'', 'data:'],
  'font-src': ['\'self\'', 'data:'],
}

const DIRECTIVE_ORDER: readonly (keyof CSPDirectives)[] = [
  'default-src',
  'base-uri',
  'object-src',
  'frame-ancestors',
  'script-src',
  'script-src-elem',
  'script-src-attr',
  'style-src',
  'style-src-elem',
  'style-src-attr',
  'img-src',
  'font-src',
  'connect-src',
  'media-src',
  'manifest-src',
  'worker-src',
  'child-src',
  'frame-src',
  'fenced-frame-src',
  'form-action',
  'sandbox',
  'upgrade-insecure-requests',
  'require-trusted-types-for',
  'trusted-types',
  'report-to',
  'report-uri',
]

const SUBTLE_ALGORITHMS: Record<CSPHashAlgorithm, CompiledCSPPolicy['hashAlgorithm']> = {
  sha256: 'SHA-256',
  sha384: 'SHA-384',
  sha512: 'SHA-512',
}

const HASH_PREFIXES: Record<CSPHashAlgorithm, CompiledCSPPolicy['hashPrefix']> = {
  sha256: 'sha256-',
  sha384: 'sha384-',
  sha512: 'sha512-',
}

const UNSAFE_CSP_TOKEN_RE = /[;\r\n]/
const REPORTING_KEY_RE = /^[a-z*][\w.*:/-]*$/i
const UNSAFE_REPORTING_URL_RE = /["\r\n;]/

const JS_MIME_TYPES = new Set([
  'application/ecmascript',
  'application/javascript',
  'application/x-ecmascript',
  'application/x-javascript',
  'text/ecmascript',
  'text/javascript',
  'text/javascript1.0',
  'text/javascript1.1',
  'text/javascript1.2',
  'text/javascript1.3',
  'text/javascript1.4',
  'text/javascript1.5',
  'text/jscript',
  'text/livescript',
  'text/x-ecmascript',
  'text/x-javascript',
])

const STYLE_TAG_RE = /<style(?:\s[^>]*)?>([\s\S]*?)<\/style>/gi
const SCRIPT_TAG_RE = /<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi
const SRC_ATTR_RE = /\bsrc\s*=/i
const TYPE_ATTR_RE = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i

type NormalizedDirectives = Map<keyof CSPDirectives, string[] | true>

const moduleCspSources = new WeakMap<Nuxt, Map<CSPSourceDirective, Set<string>>>()

/**
 * Record CSP sources contributed by a Nuxt module for build-time policy compilation.
 * @internal
 */
export function registerModuleCspSources (sources: CSPSourceMap, nuxt: Nuxt): void {
  let map = moduleCspSources.get(nuxt)
  if (!map) {
    map = new Map()
    moduleCspSources.set(nuxt, map)
  }
  for (const [key, raw] of Object.entries(sources) as Array<[CSPSourceDirective, string | readonly string[] | undefined]>) {
    if (!raw) { continue }
    const list = Array.isArray(raw) ? raw : [raw]
    const tokens = sanitizeTokens(list)
    if (!tokens.length) { continue }
    let set = map.get(key)
    if (!set) {
      set = new Set()
      map.set(key, set)
    }
    for (const token of tokens) {
      set.add(token)
    }
  }
}

function isExecutableScriptType (type: string | undefined): boolean {
  if (!type) { return true }
  const normalized = type.trim().toLowerCase().split(';')[0]!.trim()
  return normalized === ''
    || normalized === 'module'
    || normalized === 'importmap'
    || normalized === 'speculationrules'
    || JS_MIME_TYPES.has(normalized)
}

/**
 * Pre-hash inline `<style>` and executable inline `<script>` tags inside static build-time HTML
 * such as `spaLoadingTemplate`.
 * @internal
 */
export function extractStaticHtmlHashes (
  html: string,
  algorithm: CSPHashAlgorithm,
): { scriptHashes: string[], styleHashes: string[] } {
  const scriptHashes: string[] = []
  const styleHashes: string[] = []
  if (!html) {
    return { scriptHashes, styleHashes }
  }

  for (const match of html.matchAll(STYLE_TAG_RE)) {
    const content = match[1]
    if (!content) { continue }
    const token = `'${algorithm}-${createHash(algorithm).update(content, 'utf8').digest('base64')}'`
    if (!styleHashes.includes(token)) {
      styleHashes.push(token)
    }
  }

  for (const match of html.matchAll(SCRIPT_TAG_RE)) {
    const attrs = match[1] || ''
    const content = match[2]
    if (!content || SRC_ATTR_RE.test(attrs)) { continue }
    const typeMatch = TYPE_ATTR_RE.exec(attrs)
    const type = typeMatch ? (typeMatch[1] ?? typeMatch[2] ?? typeMatch[3]) : undefined
    if (!isExecutableScriptType(type)) { continue }
    const token = `'${algorithm}-${createHash(algorithm).update(content, 'utf8').digest('base64')}'`
    if (!scriptHashes.includes(token)) {
      scriptHashes.push(token)
    }
  }

  return { scriptHashes, styleHashes }
}

function serializeReportingEndpoints (reporting: Record<string, string> | undefined): { header?: string, defaultGroup?: string } {
  if (!reporting) { return {} }
  const entries: Array<[string, string]> = []
  for (const [key, rawUrl] of Object.entries(reporting)) {
    if (!REPORTING_KEY_RE.test(key) || typeof rawUrl !== 'string') { continue }
    const url = rawUrl.trim()
    if (!url || UNSAFE_REPORTING_URL_RE.test(url)) { continue }
    entries.push([key, url])
  }
  if (!entries.length) { return {} }
  return {
    header: entries.map(([k, v]) => `${k}="${v}"`).join(', '),
    defaultGroup: entries.length === 1 ? entries[0]![0] : undefined,
  }
}

export interface CompileCspContext {
  dev: boolean
  https: boolean
  cdnOrigin?: string
  moduleSources?: Map<CSPSourceDirective, Set<string>>
  staticScriptHashes?: readonly string[]
  staticStyleHashes?: readonly string[]
}

export interface CompiledCspRendererConfig {
  enabled: boolean
  hasNonce: boolean
  hasRuntimeHash: boolean
  hasSri: boolean
  hasSsgMeta: boolean
  hasRouteRules: boolean
  policy?: CompiledCSPPolicy
  routePolicies?: Record<string, CompiledCSPPolicy>
}

function parseOrigin (url: string | undefined): string | undefined {
  if (!url) {
    return undefined
  }
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin
    }
  } catch {
    // relative or invalid URL: covered by `'self'`
  }
  return undefined
}

function sanitizeTokens (values: readonly string[]): string[] {
  const out: string[] = []
  for (const raw of values) {
    if (typeof raw !== 'string') { continue }
    const token = raw.trim()
    if (!token || UNSAFE_CSP_TOKEN_RE.test(token)) { continue }
    if (!out.includes(token)) {
      out.push(token)
    }
  }
  return out
}

function normalizeDirectives (
  preset: CSPPreset,
  userDirectives: CSPDirectives,
  context: CompileCspContext,
  options: { dropStrictDynamicForNoSri?: boolean, defaultReportGroup?: string } = {},
): NormalizedDirectives {
  const merged: CSPDirectives = preset === 'strict' ? { ...STRICT_PRESET_DIRECTIVES } : {}
  const userSetScriptSrc = userDirectives['script-src'] !== undefined

  for (const [key, value] of Object.entries(userDirectives) as Array<[keyof CSPDirectives, CSPDirectives[keyof CSPDirectives]]>) {
    if (value === undefined) {
      continue
    }
    if (value === false) {
      delete merged[key]
      continue
    }
    ;(merged as Record<string, unknown>)[key] = value
  }

  if (options.defaultReportGroup && userDirectives['report-to'] === undefined) {
    merged['report-to'] = options.defaultReportGroup
  }

  // Without SRI hashes on external scripts, `'strict-dynamic'` in hash-only mode would block
  // same-origin script tags; fall back to `'self'` when `script-src` came from the strict preset.
  if (options.dropStrictDynamicForNoSri && preset === 'strict' && !userSetScriptSrc && Array.isArray(merged['script-src'])) {
    merged['script-src'] = ['\'self\'']
  }

  // Local HTTP dev must not emit `upgrade-insecure-requests`, which forces assets to HTTPS.
  if (context.dev && !context.https) {
    delete merged['upgrade-insecure-requests']
  }

  const normalized: NormalizedDirectives = new Map()
  for (const key of DIRECTIVE_ORDER) {
    const raw = merged[key]
    if (raw === undefined || raw === false) {
      continue
    }
    if (key === 'upgrade-insecure-requests') {
      if (raw === true) {
        normalized.set(key, true)
      }
      continue
    }
    if (key === 'sandbox') {
      if (raw === true) {
        normalized.set(key, true)
      } else if (Array.isArray(raw)) {
        const tokens = sanitizeTokens(raw)
        normalized.set(key, tokens.length ? tokens : true)
      }
      continue
    }
    if (key === 'report-to') {
      if (typeof raw === 'string') {
        const tokens = sanitizeTokens([raw])
        if (tokens.length) {
          normalized.set(key, tokens)
        }
      }
      continue
    }
    if (key === 'report-uri') {
      const tokens = sanitizeTokens(Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [])
      if (tokens.length) {
        normalized.set(key, tokens)
      }
      continue
    }
    if (key === 'require-trusted-types-for' || key === 'trusted-types') {
      if (Array.isArray(raw)) {
        const tokens = sanitizeTokens(raw)
        if (tokens.length) {
          normalized.set(key, tokens)
        }
      }
      continue
    }
    if (Array.isArray(raw)) {
      const tokens = sanitizeTokens(raw)
      normalized.set(key, tokens.length ? tokens : ['\'none\''])
    }
  }

  if (context.cdnOrigin && preset === 'strict') {
    for (const key of ['style-src', 'img-src', 'font-src'] as const) {
      const tokens = normalized.get(key)
      if (Array.isArray(tokens) && !tokens.includes('\'none\'') && !tokens.includes(context.cdnOrigin)) {
        tokens.push(context.cdnOrigin)
      }
    }
    if (!normalized.has('connect-src') && userDirectives['connect-src'] !== false) {
      normalized.set('connect-src', ['\'self\'', context.cdnOrigin])
    } else {
      const connectTokens = normalized.get('connect-src')
      if (Array.isArray(connectTokens) && !connectTokens.includes('\'none\'') && !connectTokens.includes(context.cdnOrigin)) {
        connectTokens.push(context.cdnOrigin)
      }
    }
  }

  if (context.dev && userDirectives['connect-src'] !== false) {
    const existingConnect = normalized.get('connect-src')
    if (Array.isArray(existingConnect)) {
      if (!existingConnect.includes('\'none\'')) {
        if (!existingConnect.includes('ws:')) { existingConnect.push('ws:') }
        if (!existingConnect.includes('wss:')) { existingConnect.push('wss:') }
      }
    } else if (normalized.has('default-src')) {
      const defaultTokens = normalized.get('default-src')
      if (Array.isArray(defaultTokens) && !defaultTokens.includes('\'none\'')) {
        const connectTokens = [...defaultTokens]
        if (!connectTokens.includes('ws:')) { connectTokens.push('ws:') }
        if (!connectTokens.includes('wss:')) { connectTokens.push('wss:') }
        normalized.set('connect-src', connectTokens)
      }
    }
  }

  if (context.moduleSources?.size) {
    const defaultTokens = normalized.get('default-src')
    const inheritableDefault = Array.isArray(defaultTokens) && !defaultTokens.includes('\'none\'') ? defaultTokens : undefined
    for (const [key, sources] of context.moduleSources) {
      if (userDirectives[key] === false) { continue }
      const existing = normalized.get(key)
      if (Array.isArray(existing)) {
        if (existing.includes('\'none\'')) { continue }
        for (const token of sources) {
          if (!existing.includes(token)) {
            existing.push(token)
          }
        }
      } else if (existing === undefined) {
        const parentKey = key === 'script-src-elem' || key === 'script-src-attr'
          ? 'script-src'
          : key === 'style-src-elem' || key === 'style-src-attr'
            ? 'style-src'
            : key === 'frame-src' || key === 'worker-src'
              ? 'child-src'
              : undefined
        const parent = parentKey ? normalized.get(parentKey) : undefined
        if (Array.isArray(parent) && parent.includes('\'none\'')) { continue }
        const next = Array.isArray(parent) ? [...parent] : inheritableDefault ? [...inheritableDefault] : []
        for (const token of sources) {
          if (!next.includes(token)) {
            next.push(token)
          }
        }
        if (next.length) {
          normalized.set(key, next)
        }
      }
    }
  }

  if (context.staticScriptHashes?.length) {
    for (const key of ['script-src', 'script-src-elem'] as const) {
      const tokens = normalized.get(key)
      if (Array.isArray(tokens) && canInjectTokenInto(tokens)) {
        for (const hash of context.staticScriptHashes) {
          if (!tokens.includes(hash)) {
            tokens.push(hash)
          }
        }
      }
    }
  }

  if (context.staticStyleHashes?.length) {
    for (const key of ['style-src', 'style-src-elem'] as const) {
      const tokens = normalized.get(key)
      if (Array.isArray(tokens) && canInjectTokenInto(tokens)) {
        for (const hash of context.staticStyleHashes) {
          if (!tokens.includes(hash)) {
            tokens.push(hash)
          }
        }
      }
    }
  }

  return normalized
}

function canInjectTokenInto (tokens: string[]): boolean {
  if (tokens.includes('\'none\'')) {
    return false
  }
  if (tokens.includes('\'unsafe-inline\'') && !tokens.includes('\'strict-dynamic\'')) {
    return false
  }
  return true
}

function getTargetDirectives (
  directives: NormalizedDirectives,
  explicitTargets?: CSPNonceDirective[],
): Set<CSPNonceDirective> {
  const targets = new Set<CSPNonceDirective>()
  if (explicitTargets) {
    for (const key of explicitTargets) {
      const val = directives.get(key)
      if (Array.isArray(val) && !val.includes('\'none\'')) {
        targets.add(key)
      }
    }
    return targets
  }
  for (const key of ['script-src', 'script-src-elem', 'style-src', 'style-src-elem'] as const) {
    const val = directives.get(key)
    if (Array.isArray(val) && canInjectTokenInto(val)) {
      targets.add(key)
    }
  }
  return targets
}

function buildNonceParts (directives: NormalizedDirectives, targets: Set<CSPNonceDirective>): string[] | undefined {
  if (!targets.size) {
    return undefined
  }
  const parts: string[] = []
  let current = ''
  let first = true
  for (const [key, value] of directives) {
    const prefix = first ? '' : '; '
    first = false
    if (value === true) {
      current += `${prefix}${key}`
      continue
    }
    if (targets.has(key as CSPNonceDirective)) {
      current += `${prefix}${key} ${value.join(' ')} 'nonce-`
      parts.push(current)
      current = '\''
    } else {
      current += `${prefix}${key} ${value.join(' ')}`
    }
  }
  parts.push(current)
  return parts.length > 1 ? parts : undefined
}

function serializeStaticDirectives (directives: NormalizedDirectives, forMeta: boolean): string {
  const chunks: string[] = []
  for (const [key, value] of directives) {
    if (forMeta && META_FORBIDDEN_DIRECTIVES.has(key)) {
      continue
    }
    chunks.push(value === true ? key : `${key} ${value.join(' ')}`)
  }
  return chunks.join('; ')
}

function buildHashTemplate (
  directives: NormalizedDirectives,
  targets: Set<CSPNonceDirective>,
  forMeta: boolean,
): CompiledHashTemplate {
  const segments: string[] = []
  const slots: Array<0 | 1> = []
  let current = ''
  let first = true

  for (const [key, value] of directives) {
    if (forMeta && META_FORBIDDEN_DIRECTIVES.has(key)) {
      continue
    }
    const prefix = first ? '' : '; '
    first = false
    if (value === true) {
      current += `${prefix}${key}`
      continue
    }
    current += `${prefix}${key} ${value.join(' ')}`
    if (targets.has(key as CSPNonceDirective)) {
      segments.push(current)
      slots.push(key === 'script-src' || key === 'script-src-elem' ? 0 : 1)
      current = ''
    }
  }
  segments.push(current)
  return { segments, slots }
}

/**
 * Compile resolved CSP options into a flat, pre-serialized runtime policy.
 * @internal
 */
export function compileCspPolicy (options: ResolvedCSPOptions, context: CompileCspContext): CompiledCSPPolicy {
  const { header: reportingEndpoints, defaultGroup: defaultReportGroup } = serializeReportingEndpoints(options.reporting)
  const ssrDirectives = normalizeDirectives(options.preset, options.directives, context, { defaultReportGroup })
  const hashDirectives = options.sri === false || context.dev
    ? normalizeDirectives(options.preset, options.directives, context, { dropStrictDynamicForNoSri: true, defaultReportGroup })
    : ssrDirectives

  const nonceTargets = options.nonce === false
    ? new Set<CSPNonceDirective>()
    : getTargetDirectives(ssrDirectives, options.nonce.directives)
  const hashTargets = getTargetDirectives(hashDirectives)

  const nonceParts = options.nonce !== false ? buildNonceParts(ssrDirectives, nonceTargets) : undefined
  const staticHeader = serializeStaticDirectives(ssrDirectives, false)
  const hashHeaderTemplate = hashTargets.size > 0
    ? buildHashTemplate(hashDirectives, hashTargets, false)
    : undefined
  const emitMeta = options.ssgMeta && !options.reportOnly
  const metaTemplate = emitMeta
    ? buildHashTemplate(hashDirectives, hashTargets, true)
    : undefined

  let runtimeCdnDirectives: string[] | undefined
  if (options.preset === 'strict') {
    const eligible: string[] = []
    for (const key of ['style-src', 'img-src', 'font-src', 'connect-src'] as const) {
      if (options.directives[key] === false) { continue }
      const tokens = ssrDirectives.get(key)
      if (tokens === undefined || (Array.isArray(tokens) && !tokens.includes('\'none\''))) {
        eligible.push(key)
      }
    }
    if (eligible.length) {
      runtimeCdnDirectives = eligible
    }
  }

  return {
    headerName: options.reportOnly ? 'content-security-policy-report-only' : 'content-security-policy',
    reportOnly: options.reportOnly,
    nonce: !!nonceParts,
    ssgMeta: emitMeta,
    hashAlgorithm: SUBTLE_ALGORITHMS[options.hashAlgorithm],
    hashPrefix: HASH_PREFIXES[options.hashAlgorithm],
    ...nonceParts && { nonceParts },
    ...(!nonceParts && !hashHeaderTemplate) && { staticHeader },
    ...hashHeaderTemplate && { hashHeaderTemplate },
    ...metaTemplate && { metaTemplate },
    ...reportingEndpoints && { reportingEndpoints },
    ...context.cdnOrigin && { buildCdnOrigin: context.cdnOrigin },
    ...runtimeCdnDirectives && { runtimeCdnDirectives },
  }
}

/** Canonical deterministic key for a route rule's `csp` value, shared by build-time compiler and runtime lookup. */
export function stableCspRuleKey (value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableCspRuleKey).join(',')}]`
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableCspRuleKey(v)}`).join(',')}}`
}

const DEFAULT_RESOLVED_CSP: ResolvedCSPOptions = {
  enabled: true,
  preset: 'strict',
  reportOnly: false,
  directives: {},
  nonce: {},
  sri: { algorithm: 'sha384' },
  hashAlgorithm: 'sha256',
  ssgMeta: true,
}

function mergeRouteRuleCsp (base: ResolvedCSPOptions | false, rule: Exclude<CSPRouteRule, boolean>): ResolvedCSPOptions {
  const inherited = base || DEFAULT_RESOLVED_CSP
  if (typeof rule === 'string') {
    return {
      ...inherited,
      enabled: true,
      preset: rule === 'none' ? 'none' : 'strict',
      directives: {},
    }
  }
  const preset = rule.preset ?? inherited.preset
  const directives: CSPDirectives = rule.preset && rule.preset !== inherited.preset
    ? { ...rule.directives }
    : { ...inherited.directives, ...rule.directives }

  let nonce = inherited.nonce
  if (rule.nonce === false) {
    nonce = false
  } else if (rule.nonce === true) {
    nonce = {}
  } else if (rule.nonce && typeof rule.nonce === 'object') {
    nonce = rule.nonce
  }

  return {
    enabled: true,
    preset,
    reportOnly: rule.reportOnly ?? inherited.reportOnly,
    directives,
    nonce,
    sri: inherited.sri,
    hashAlgorithm: rule.hashAlgorithm ?? inherited.hashAlgorithm,
    ssgMeta: rule.ssgMeta ?? inherited.ssgMeta,
    ...(rule.reporting ?? inherited.reporting ? { reporting: { ...inherited.reporting, ...rule.reporting } } : {}),
  }
}

/**
 * Compile global and route-rule CSP policies and build-time feature flags for the SSR renderer.
 * @internal
 */
export function compileCspRendererConfig (
  nuxt: Nuxt,
  extra: { spaTemplate?: string } = {},
): CompiledCspRendererConfig {
  const globalCsp = nuxt.options.csp
  const routeRules = {
    ...(nuxt.options.routeRules as Record<string, Record<string, any>> | undefined),
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    ...(nuxt.options.nitro?.routeRules as Record<string, Record<string, any>> | undefined),
  }

  const cspRuleEntries: Array<[string, CSPRouteRule]> = []
  let hasCachedRoutes = false
  let hasTruthyRouteCsp = false
  let hasFalseRouteCsp = false

  for (const [pattern, rule] of Object.entries(routeRules)) {
    if (!rule || typeof rule !== 'object') { continue }
    if (rule.cache || rule.isr || rule.swr) {
      hasCachedRoutes = true
    }
    if (rule.csp !== undefined) {
      cspRuleEntries.push([pattern, rule.csp as CSPRouteRule])
      if (rule.csp === false) {
        hasFalseRouteCsp = true
      } else {
        hasTruthyRouteCsp = true
      }
    }
  }

  const enabled = Boolean(globalCsp && globalCsp.enabled) || hasTruthyRouteCsp
  if (!enabled) {
    return {
      enabled: false,
      hasNonce: false,
      hasRuntimeHash: false,
      hasSri: false,
      hasSsgMeta: false,
      hasRouteRules: false,
    }
  }

  const hashAlgorithm = (globalCsp && globalCsp.hashAlgorithm) || 'sha256'
  const spaHashes = extra.spaTemplate
    ? extractStaticHtmlHashes(extra.spaTemplate, hashAlgorithm)
    : undefined

  const context: CompileCspContext = {
    dev: Boolean(nuxt.options.dev),
    https: Boolean(nuxt.options.devServer?.https),
    cdnOrigin: parseOrigin(nuxt.options.app?.cdnURL),
    moduleSources: moduleCspSources.get(nuxt),
    ...(spaHashes?.scriptHashes.length && { staticScriptHashes: spaHashes.scriptHashes }),
    ...(spaHashes?.styleHashes.length && { staticStyleHashes: spaHashes.styleHashes }),
  }

  const globalPolicy = globalCsp && globalCsp.enabled
    ? compileCspPolicy(globalCsp, context)
    : undefined

  const routePolicies: Record<string, CompiledCSPPolicy> = {}
  const objectRuleEntries: Array<{ pattern: string, rule: Exclude<CSPRouteRule, boolean | string> }> = []

  // `h3/rules` strips `false` keys, so opted-out routes arrive with `routeOptions.csp === undefined`.
  // Moving the global policy under `'true'` (paired with `/**` carrying `csp: true`) makes those opt-outs disable CSP.
  if (globalPolicy && hasFalseRouteCsp) {
    routePolicies[stableCspRuleKey(true)] = globalPolicy
  }

  for (const [pattern, rule] of cspRuleEntries) {
    if (rule === false) {
      continue
    }
    if (rule === true) {
      const policy = globalPolicy ?? compileCspPolicy(DEFAULT_RESOLVED_CSP, context)
      routePolicies[stableCspRuleKey(true)] = policy
      continue
    }
    const merged = mergeRouteRuleCsp(globalCsp || false, rule)
    routePolicies[stableCspRuleKey(rule)] = compileCspPolicy(merged, context)
    if (typeof rule === 'object') {
      objectRuleEntries.push({ pattern, rule })
    }
  }

  // Pre-compile merged combinations of overlapping dynamic/wildcard CSP route rules so
  // nested overrides (2, 3, ...) resolve in O(1) at runtime without directive serialization.
  const overlappingRules = objectRuleEntries.filter(e => /[*:]/.test(e.pattern)).map(e => e.rule)
  const allObjectRules = objectRuleEntries.map(e => e.rule)
  if (overlappingRules.length > 0 && allObjectRules.length > 1) {
    const mergeTwo = (
      a: Exclude<CSPRouteRule, boolean | string>,
      b: Exclude<CSPRouteRule, boolean | string>,
    ): Exclude<CSPRouteRule, boolean | string> => ({
      ...a,
      ...b,
      ...(a.directives || b.directives ? { directives: { ...a.directives, ...b.directives } } : {}),
      ...(a.reporting || b.reporting ? { reporting: { ...a.reporting, ...b.reporting } } : {}),
    })
    const seen = new Map<string, Exclude<CSPRouteRule, boolean | string>>()
    for (const rule of allObjectRules) {
      seen.set(stableCspRuleKey(rule), rule)
    }
    let frontier = [...allObjectRules]
    while (frontier.length > 0) {
      const nextFrontier: Array<Exclude<CSPRouteRule, boolean | string>> = []
      for (const base of frontier) {
        for (const layer of overlappingRules) {
          for (const combined of [mergeTwo(base, layer), mergeTwo(layer, base)]) {
            const key = stableCspRuleKey(combined)
            if (!seen.has(key)) {
              seen.set(key, combined)
              routePolicies[key] = compileCspPolicy(mergeRouteRuleCsp(globalCsp || false, combined), context)
              nextFrontier.push(combined)
            }
          }
        }
      }
      frontier = nextFrontier
    }
  }

  const allPolicies: CompiledCSPPolicy[] = [
    ...(globalPolicy ? [globalPolicy] : []),
    ...Object.values(routePolicies),
  ]

  const hasNonce = allPolicies.some(p => p.nonce)
  const hasRuntimeHash = allPolicies.some(p => Boolean(p.hashHeaderTemplate) && (!p.nonce || hasCachedRoutes))
  const hasSri = !nuxt.options.dev && Boolean((globalCsp || DEFAULT_RESOLVED_CSP).sri)
  const hasSsgMeta = allPolicies.some(p => p.ssgMeta)
  const hasRouteRules = cspRuleEntries.length > 0

  const stripUnused = (policy: CompiledCSPPolicy): CompiledCSPPolicy => {
    if (hasRuntimeHash || !policy.hashHeaderTemplate) {
      return policy
    }
    const { hashHeaderTemplate: _, ...rest } = policy
    return rest
  }

  const trimmedRoutePolicies = Object.keys(routePolicies).length > 0
    ? Object.fromEntries(Object.entries(routePolicies).map(([k, v]) => [k, stripUnused(v)]))
    : undefined

  return {
    enabled: true,
    hasNonce,
    hasRuntimeHash,
    hasSri,
    hasSsgMeta,
    hasRouteRules,
    policy: (globalPolicy && !hasFalseRouteCsp) ? stripUnused(globalPolicy) : undefined,
    ...(trimmedRoutePolicies && { routePolicies: trimmedRoutePolicies }),
  }
}
