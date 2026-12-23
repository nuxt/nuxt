import type { CSPDirectives, CSPNonceDirective, CSPPreset, CSPRouteRule, CSPSourceDirective, CompileCspContext, CompiledCSPPolicy, CompiledHashTemplate, CspRendererInput, ResolvedCSPOptions } from '@nuxt/schema'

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

const DEV_CONNECT_SOURCES = ['ws:', 'wss:']

const FALLBACK_DIRECTIVES: Partial<Record<CSPSourceDirective, CSPSourceDirective[]>> = {
  'worker-src': ['child-src', 'script-src'],
  'frame-src': ['child-src'],
  'script-src-elem': ['script-src'],
  'script-src-attr': ['script-src'],
  'style-src-elem': ['style-src'],
  'style-src-attr': ['style-src'],
}

const UNSAFE_CSP_TOKEN_RE = /[^\x21-\x7E]|[;,]/
const REPORTING_KEY_RE = /^[a-z*][a-z\d_.*-]*$/
const UNSAFE_REPORTING_URL_RE = /[^\x21-\x7E]|["\\;]/

/** Matched-rule combinations kept compiled; a miss recompiles. */
const MAX_CACHED_POLICIES = 256

type NormalizedDirectives = Map<keyof CSPDirectives, string[] | true>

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

const ASCII_WHITESPACE_RE = /[\t\n\f\r ]+/
const INTEGRITY_TOKEN_RE = /^(sha(?:256|384|512)-[\w+/-]+={0,2})(?:\?|$)/i

/** Add each valid digest of an `integrity` attribute to `target` as a CSP hash source. */
export function collectIntegrityTokens (integrity: unknown, target: Set<string>): void {
  if (typeof integrity !== 'string') { return }
  for (const token of integrity.split(ASCII_WHITESPACE_RE)) {
    const digest = INTEGRITY_TOKEN_RE.exec(token)?.[1]
    if (digest) {
      target.add(`'${digest}'`)
    }
  }
}

export function renderHashTemplate (
  template: CompiledHashTemplate,
  scriptHashes: readonly string[],
  styleHashes: readonly string[],
): string {
  let out = template.segments[0]!
  for (let i = 0; i < template.slots.length; i++) {
    const hashes = template.slots[i] === 0 ? scriptHashes : styleHashes
    if (hashes.length) {
      out += ` ${hashes.join(' ')}`
    }
    out += template.segments[i + 1]!
  }
  return out
}

// keywords match in any case, unlike the value of a nonce or hash
const CSP_KEYWORD_RE = /^'(?!nonce-)[a-z-]+'$/i

function sanitizeTokens (values: readonly unknown[]): string[] {
  const out: string[] = []
  for (const raw of values) {
    if (typeof raw !== 'string') { continue }
    const trimmed = raw.trim()
    if (!trimmed || UNSAFE_CSP_TOKEN_RE.test(trimmed)) { continue }
    const token = CSP_KEYWORD_RE.test(trimmed) ? trimmed.toLowerCase() : trimmed
    if (!out.includes(token)) {
      out.push(token)
    }
  }
  // browsers ignore `'none'` in a list with other sources, such as one merged from two config layers
  return out.length > 1 ? out.filter(token => token !== '\'none\'') : out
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

function allowsSources (tokens: string[] | true | undefined): tokens is string[] {
  return Array.isArray(tokens) && !tokens.includes('\'none\'')
}

function appendSources (tokens: string[] | true | undefined, sources: Iterable<string>): void {
  if (!allowsSources(tokens)) { return }
  for (const token of sources) {
    if (!tokens.includes(token) && !(tokens.length && token === '\'none\'')) {
      tokens.push(token)
    }
  }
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

function normalizeDirectives (
  preset: CSPPreset,
  userDirectives: CSPDirectives,
  context: CompileCspContext,
  options: { forHashMode?: boolean, defaultReportGroup?: string, nonceTargets?: Iterable<CSPNonceDirective> } = {},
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

  // In hash-only mode (no nonce: SSG, cached routes, `nonce: false`, static SPAs), browsers do not
  // propagate `'strict-dynamic'` trust from hash-authorized module scripts to static ES module
  // imports. Use `'self'` (plus `cdnOrigin` if configured) when `script-src` came from the strict preset.
  if (options.forHashMode && preset === 'strict' && !userSetScriptSrc && Array.isArray(merged['script-src'])) {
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
        } else if (key === 'trusted-types') {
          normalized.set(key, ['\'none\''])
        }
      }
      continue
    }
    if (Array.isArray(raw)) {
      const tokens = sanitizeTokens(raw)
      normalized.set(key, tokens.length ? tokens : ['\'none\''])
    }
  }

  // browsers ignore `'unsafe-inline'` beside a nonce, but would apply it where a response has none, such as a cached one
  const nonceTargets = new Set<string>(options.nonceTargets)
  const withoutUnsafeInline = (key: string, tokens: string[]) => nonceTargets.has(key)
    ? tokens.filter(token => token !== '\'unsafe-inline\'')
    : tokens
  for (const [key, tokens] of normalized) {
    if (Array.isArray(tokens)) {
      normalized.set(key, withoutUnsafeInline(key, tokens))
    }
  }

  if (context.cdnOrigin && preset === 'strict') {
    const cdnTargets = options.forHashMode
      ? (['script-src', 'style-src', 'img-src', 'font-src'] as const)
      : (['style-src', 'img-src', 'font-src'] as const)
    for (const key of cdnTargets) {
      appendSources(normalized.get(key), [context.cdnOrigin])
    }
    if (!normalized.has('connect-src')) {
      if (userDirectives['connect-src'] !== false) {
        normalized.set('connect-src', ['\'self\'', context.cdnOrigin])
      }
    } else {
      appendSources(normalized.get('connect-src'), [context.cdnOrigin])
    }
  }

  if (context.dev && userDirectives['connect-src'] !== false) {
    const defaultTokens = normalized.get('default-src')
    if (normalized.has('connect-src')) {
      appendSources(normalized.get('connect-src'), DEV_CONNECT_SOURCES)
    } else if (allowsSources(defaultTokens)) {
      const connectTokens = [...defaultTokens]
      appendSources(connectTokens, DEV_CONNECT_SOURCES)
      normalized.set('connect-src', connectTokens)
    }
  }

  if (context.moduleSources) {
    const entries = Object.entries(context.moduleSources) as Array<[CSPSourceDirective, string[]]>
    // a directive created from its fallback copies the fallback's list, so fill fallbacks first
    entries.sort(([a], [b]) => fallbackDepth(a) - fallbackDepth(b))
    for (const [key, moduleSources] of entries) {
      if (userDirectives[key] === false) { continue }
      const sources = withoutUnsafeInline(key, sanitizeTokens(moduleSources))
      const existing = normalized.get(key)
      if (existing) {
        appendSources(existing, sources)
        continue
      }
      const parentKey = FALLBACK_DIRECTIVES[key]?.find(fallbackKey => normalized.has(fallbackKey))
      const parent = normalized.get(parentKey ?? 'default-src')
      if (parentKey && !allowsSources(parent)) { continue }
      const next = allowsSources(parent) ? [...withoutUnsafeInline(key, parent)] : []
      appendSources(next, sources)
      normalized.set(key, next)
    }
  }

  for (const [key, hashes] of [
    ['script-src', context.staticScriptHashes],
    ['script-src-elem', context.staticScriptHashes],
    ['style-src', context.staticStyleHashes],
    ['style-src-elem', context.staticStyleHashes],
  ] as const) {
    const tokens = normalized.get(key)
    if (hashes?.length && Array.isArray(tokens) && canInjectTokenInto(tokens)) {
      appendSources(tokens, hashes)
    }
  }

  return normalized
}

function fallbackDepth (key: CSPSourceDirective): number {
  return key === 'default-src' ? 0 : FALLBACK_DIRECTIVES[key] ? 2 : 1
}

function getTargetDirectives (
  directives: NormalizedDirectives,
  explicitTargets?: CSPNonceDirective[],
): Set<CSPNonceDirective> {
  const targets = new Set<CSPNonceDirective>()
  if (explicitTargets) {
    for (const key of explicitTargets) {
      if (allowsSources(directives.get(key))) {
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
      current += `${prefix}${[key, ...value].join(' ')} 'nonce-`
      parts.push(current)
      current = '\''
    } else {
      current += `${prefix}${key} ${value.join(' ')}`
    }
  }
  parts.push(current)
  return parts.length > 1 ? parts : undefined
}

function serializeStaticDirectives (directives: NormalizedDirectives): string {
  const chunks: string[] = []
  for (const [key, value] of directives) {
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
    current += prefix + [key, ...value].join(' ')
    if (targets.has(key as CSPNonceDirective)) {
      segments.push(current)
      slots.push(key === 'script-src' || key === 'script-src-elem' ? 0 : 1)
      current = ''
    }
  }
  segments.push(current)
  return { segments, slots }
}

/** Compile resolved CSP options into a flat, pre-serialized policy. */
export function compileCspPolicy (options: ResolvedCSPOptions, context: CompileCspContext): CompiledCSPPolicy {
  const { header: reportingEndpoints, defaultGroup: defaultReportGroup } = serializeReportingEndpoints(options.reporting)
  // module sources can split `script-src-elem` from `script-src`, which then applies to `<script>` in its place
  const nonceTargets = options.nonce === false
    ? undefined
    : options.nonce.directives?.flatMap((key) => {
        const split = `${key}-elem` as CSPNonceDirective
        return FALLBACK_DIRECTIVES[split] && options.directives[split] === undefined ? [key, split] : [key]
      })
  const ssrDirectives = normalizeDirectives(options.preset, options.directives, context, { defaultReportGroup, nonceTargets })
  const nonceDirectives = options.nonce === false ? new Set<CSPNonceDirective>() : getTargetDirectives(ssrDirectives, nonceTargets)
  const hashDirectives = normalizeDirectives(options.preset, options.directives, context, { forHashMode: true, defaultReportGroup, nonceTargets: nonceDirectives })

  const nonceParts = buildNonceParts(ssrDirectives, nonceDirectives)
  const hashTargets = getTargetDirectives(hashDirectives)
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
    for (const key of ['script-src', 'style-src', 'img-src', 'font-src', 'connect-src'] as const) {
      if (options.directives[key] === false) { continue }
      const tokens = key === 'script-src' ? hashDirectives.get(key) : ssrDirectives.get(key)
      if (tokens === undefined || allowsSources(tokens)) {
        eligible.push(key)
        // module sources can split `script-src-elem` from `script-src`, which then applies to `<script>` in its place
        const split = `${key}-elem` as CSPSourceDirective
        if (options.directives[split] === undefined && hashDirectives.has(split)) {
          eligible.push(split)
        }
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
    hashAlgorithm: options.hashAlgorithm,
    ...nonceParts && { nonceParts },
    ...!hashHeaderTemplate && { staticHeader: serializeStaticDirectives(ssrDirectives) },
    ...hashHeaderTemplate && { hashHeaderTemplate },
    ...metaTemplate && { metaTemplate },
    ...reportingEndpoints && { reportingEndpoints },
    ...context.cdnOrigin && { buildCdnOrigin: context.cdnOrigin },
    ...runtimeCdnDirectives && { runtimeCdnDirectives },
  }
}

function applyCspRule (current: ResolvedCSPOptions | false, globalCsp: ResolvedCSPOptions | false, rule: CSPRouteRule): ResolvedCSPOptions | false {
  if (rule === false) {
    return false
  }
  const inherited = current || globalCsp || DEFAULT_RESOLVED_CSP
  if (rule === true) {
    return inherited
  }
  if (typeof rule === 'string') {
    return {
      ...inherited,
      enabled: true,
      preset: rule === 'none' ? 'none' : 'strict',
      directives: {},
    }
  }
  const directives: CSPDirectives = rule.preset && rule.preset !== inherited.preset
    ? { ...rule.directives }
    : { ...inherited.directives, ...rule.directives }
  const nonce = rule.nonce === undefined
    ? inherited.nonce
    : rule.nonce === false ? false : rule.nonce === true ? {} : rule.nonce

  return {
    enabled: true,
    preset: rule.preset ?? inherited.preset,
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
 * Create a resolver from the `~cspRules` markers a request matched (rule ID to specificity rank)
 * to the compiled policy of every matched rule applied in rank order over the global policy.
 */
export function createCspPolicyResolver (input: CspRendererInput): (matched?: Record<string, number>) => CompiledCSPPolicy | undefined {
  const cache = new Map<string, CompiledCSPPolicy | undefined>()
  const globalCsp = input.global || false
  return (matched) => {
    const ids = matched && input.rules
      ? Object.keys(matched).filter(id => id in input.rules!).sort((a, b) => (matched[a]! - matched[b]!) || (Number(a) - Number(b)))
      : []
    const key = ids.join(',')
    if (cache.has(key)) {
      return cache.get(key)
    }
    let options: ResolvedCSPOptions | false = globalCsp
    for (const id of ids) {
      options = applyCspRule(options, globalCsp, input.rules![id]!)
    }
    const policy = options ? compileCspPolicy(options, input.context) : undefined
    if (cache.size >= MAX_CACHED_POLICIES) {
      cache.delete(cache.keys().next().value!)
    }
    cache.set(key, policy)
    return policy
  }
}
