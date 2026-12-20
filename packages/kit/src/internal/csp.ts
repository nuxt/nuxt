import { createHash } from 'node:crypto'
import { compareRoutes, routesOverlap } from 'rou3'
import type { CSPDirectives, CSPHashAlgorithm, CSPNonceDirective, CSPPreset, CSPRouteRule, CSPSourceDirective, CSPSourceMap, CompiledCSPPolicy, CompiledHashTemplate, Nuxt, ResolvedCSPOptions } from '@nuxt/schema'

import { buildDiagnostics } from '../diagnostics/build.ts'
import { isDynamicRouteRuleSegment, normalizeRouteRuleKey, parseRouteRulesRoute, rankRouteRulePatterns, routeRuleKeySegments } from './route-rules.ts'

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

const UNSAFE_CSP_TOKEN_RE = /[;\r\n]/
const REPORTING_KEY_RE = /^[a-z*][a-z\d_.*-]*$/
const UNSAFE_REPORTING_URL_RE = /["\r\n;]/

const JS_MIME_RE = /^(?:(?:application|text)\/(?:x-)?(?:ecma|java)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/

const STYLE_TAG_RE = /<style(?:\s[^>]*)?>([\s\S]*?)<\/style(?:[\s/][^>]*)?>/gi
const SCRIPT_TAG_RE = /<script(\s[^>]*)?>([\s\S]*?)<\/script(?:[\s/][^>]*)?>/gi
const SRC_ATTR_RE = /(?:^|\s)src\s*=/i
const TYPE_ATTR_RE = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i

type NormalizedDirectives = Map<keyof CSPDirectives, string[] | true>

const DEV_CONNECT_SOURCES = ['ws:', 'wss:']

const FALLBACK_DIRECTIVES: Partial<Record<CSPSourceDirective, CSPSourceDirective[]>> = {
  'worker-src': ['child-src', 'script-src'],
  'frame-src': ['child-src'],
  'script-src-elem': ['script-src'],
  'script-src-attr': ['script-src'],
  'style-src-elem': ['style-src'],
  'style-src-attr': ['style-src'],
}

const TOKEN_EXPECTED = 'Pass each CSP source as its own string, without `;`, `\\r` or `\\n`.'
const REPORTING_EXPECTED = 'Map an endpoint name made of lowercase letters, digits, `_`, `.`, `*` or `-` to a URL string without `"`, `;`, `\\r` or `\\n`.'

const moduleCspSources = new WeakMap<Nuxt, Map<CSPSourceDirective, Set<string>>>()
const stableCspRuleIds = new WeakMap<Nuxt, Map<string, number>>()
const warnedCspValues = new WeakMap<Nuxt, Set<string>>()

function warnDroppedCspValue (nuxt: Nuxt, source: string, value: unknown, expected: string): void {
  let warned = warnedCspValues.get(nuxt)
  if (!warned) {
    warned = new Set()
    warnedCspValues.set(nuxt, warned)
  }
  const formatted = JSON.stringify(value) ?? String(value)
  const key = `${source}\0${formatted}`
  if (warned.has(key)) { return }
  warned.add(key)
  buildDiagnostics.NUXT_B1043({ source, value: `\`${formatted}\``, expected })
}

function warnUnsafeCspOptions (nuxt: Nuxt, source: string, options: { directives?: CSPDirectives, reporting?: Record<string, string> }): void {
  for (const [key, value] of Object.entries(options.directives ?? {})) {
    if (typeof value === 'string' || Array.isArray(value)) {
      sanitizeTokens(typeof value === 'string' ? [value] : value, dropped => warnDroppedCspValue(nuxt, `\`${source}.directives['${key}']\``, dropped, TOKEN_EXPECTED))
    }
  }
  for (const [key, url] of Object.entries(options.reporting ?? {})) {
    if (!REPORTING_KEY_RE.test(key) || typeof url !== 'string' || UNSAFE_REPORTING_URL_RE.test(url)) {
      warnDroppedCspValue(nuxt, `\`${source}.reporting['${key}']\``, url, REPORTING_EXPECTED)
    }
  }
}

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
    const tokens = sanitizeTokens(list, dropped => warnDroppedCspValue(nuxt, `\`addCspSources()\` for \`${key}\``, dropped, TOKEN_EXPECTED))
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

/**
 * Whether a `<script>` with this `type` attribute executes, and so needs a nonce or hash.
 * @internal
 */
export function isExecutableScriptType (type: string | undefined): boolean {
  if (!type) { return true }
  const essence = type.split(';', 1)[0]!.trim().toLowerCase()
  return !essence
    || essence === 'module'
    || essence === 'importmap'
    || essence === 'speculationrules'
    || JS_MIME_RE.test(essence)
}

/**
 * Fill the script and style hash slots of a compiled hash template.
 * @internal
 */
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

/**
 * Pre-hash inline `<style>` and executable inline `<script>` tags inside static build-time HTML
 * such as `spaLoadingTemplate`.
 * @internal
 */
export function extractStaticHtmlHashes (
  html: string,
  algorithm: CSPHashAlgorithm,
): { scriptHashes: string[], styleHashes: string[] } {
  const scriptHashes = new Set<string>()
  const styleHashes = new Set<string>()
  const hash = (content: string) => `'${algorithm}-${createHash(algorithm).update(content.replace(/\r\n?/g, '\n')).digest('base64')}'`

  for (const match of html.matchAll(STYLE_TAG_RE)) {
    if (match[1]) {
      styleHashes.add(hash(match[1]))
    }
  }

  for (const match of html.matchAll(SCRIPT_TAG_RE)) {
    const attrs = match[1] || ''
    if (!match[2] || SRC_ATTR_RE.test(attrs)) { continue }
    const typeMatch = TYPE_ATTR_RE.exec(attrs)
    if (isExecutableScriptType(typeMatch?.[1] ?? typeMatch?.[2] ?? typeMatch?.[3])) {
      scriptHashes.add(hash(match[2]))
    }
  }

  return { scriptHashes: [...scriptHashes], styleHashes: [...styleHashes] }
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
  routePolicies?: Record<string, CompiledCSPPolicy | null>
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

function sanitizeTokens (values: readonly unknown[], onDrop?: (value: unknown) => void): string[] {
  const out: string[] = []
  for (const raw of values) {
    if (typeof raw !== 'string') {
      onDrop?.(raw)
      continue
    }
    const token = raw.trim()
    if (!token) { continue }
    if (UNSAFE_CSP_TOKEN_RE.test(token)) {
      onDrop?.(raw)
      continue
    }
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
  options: { forHashMode?: boolean, defaultReportGroup?: string } = {},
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

  if (context.moduleSources?.size) {
    const defaultTokens = normalized.get('default-src')
    const inheritableDefault = allowsSources(defaultTokens) ? defaultTokens : undefined
    for (const [key, sources] of context.moduleSources) {
      if (userDirectives[key] === false) { continue }
      const existing = normalized.get(key)
      if (existing) {
        appendSources(existing, sources)
        continue
      }
      const parentKey = FALLBACK_DIRECTIVES[key]?.find(fallbackKey => normalized.has(fallbackKey))
      const parent = parentKey ? normalized.get(parentKey) : inheritableDefault
      if (parentKey && !allowsSources(parent)) { continue }
      const next = Array.isArray(parent) ? [...parent] : []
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

function allowsSources (tokens: string[] | true | undefined): tokens is string[] {
  return Array.isArray(tokens) && !tokens.includes('\'none\'')
}

function appendSources (tokens: string[] | true | undefined, sources: Iterable<string>): void {
  if (!allowsSources(tokens)) { return }
  for (const token of sources) {
    if (!tokens.includes(token)) {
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
  const hashDirectives = normalizeDirectives(options.preset, options.directives, context, { forHashMode: true, defaultReportGroup })

  const nonceTargets = options.nonce === false
    ? new Set<CSPNonceDirective>()
    : getTargetDirectives(ssrDirectives, options.nonce.directives)
  const hashTargets = getTargetDirectives(hashDirectives)

  const nonceParts = options.nonce !== false ? buildNonceParts(ssrDirectives, nonceTargets) : undefined
  const staticHeader = serializeStaticDirectives(ssrDirectives)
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
    hashAlgorithm: options.hashAlgorithm,
    ...nonceParts && { nonceParts },
    ...!hashHeaderTemplate && { staticHeader },
    ...hashHeaderTemplate && { hashHeaderTemplate },
    ...metaTemplate && { metaTemplate },
    ...reportingEndpoints && { reportingEndpoints },
    ...context.cdnOrigin && { buildCdnOrigin: context.cdnOrigin },
    ...runtimeCdnDirectives && { runtimeCdnDirectives },
  }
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

function applyCspRuleStep (current: ResolvedCSPOptions | false, globalCsp: ResolvedCSPOptions | false, rule: CSPRouteRule): ResolvedCSPOptions | false {
  if (rule === false) {
    return false
  }
  if (rule === true) {
    return current || globalCsp || DEFAULT_RESOLVED_CSP
  }
  const inherited = current || globalCsp || DEFAULT_RESOLVED_CSP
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
 * Conservative segment overlap check across all supported route-rule syntaxes
 * (including `**`, named catch-alls `:path*`/`:path+`, optional `:id?`, and encoded-slash
 * readings where a dynamic segment can span multiple literal segments).
 * Returns `false` only when two disjoint literal prefixes cannot match the same request.
 */
function canPatternSegmentsOverlap (a: readonly string[], b: readonly string[]): boolean {
  // `routeRuleKeySegments` writes an escaped character as `~`, which cannot be compared with a literal
  const isOpen = (segment: string | undefined) => segment !== undefined && (isDynamicRouteRuleSegment(segment) || segment.includes('~'))
  const max = Math.max(a.length, b.length)
  for (let i = 0; i < max; i++) {
    const sa = a[i]
    const sb = b[i]
    if (isOpen(sa) || isOpen(sb)) {
      return true
    }
    if (sa === undefined || sb === undefined) {
      return false
    }
    if (sa !== sb) {
      return false
    }
  }
  return true
}

function patternsOverlap (a: string, b: string): boolean {
  try {
    return routesOverlap(a, b)
  } catch {
    return true
  }
}

function canMethodsOverlap (a: string, b: string): boolean {
  if (!a || !b || a === b) { return true }
  return (a === 'GET' && b === 'HEAD') || (a === 'HEAD' && b === 'GET')
}

function methodPrecedence (method: string): number {
  if (!method) { return 0 }
  if (method === 'GET') { return 1 }
  return 2
}

interface IndexedCspRouteRule {
  id: number
  rank: number
  pattern: string
  method: string
  normalizedPath: string
  segments: string[]
  rule: CSPRouteRule
  ruleObj: Record<string, any>
}

function collectSortedCspRouteRules (nuxt: Nuxt, overrideRouteRules?: Record<string, Record<string, any>>): { entries: IndexedCspRouteRule[], hasCachedRoutes: boolean, hasTruthyRouteCsp: boolean } {
  const nitroRouteRules = (nuxt as { _nitro?: { options?: { routeRules?: Record<string, Record<string, any>> } } })._nitro?.options?.routeRules
  const routeRules = overrideRouteRules ?? nitroRouteRules ?? {
    ...(nuxt.options.routeRules as Record<string, Record<string, any>> | undefined),
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    ...(nuxt.options.nitro?.routeRules as Record<string, Record<string, any>> | undefined),
  }
  const fold = nuxt.options.router?.options?.sensitive === false
  let hasCachedRoutes = false
  let hasTruthyRouteCsp = false

  const raw: Array<{ pattern: string, method: string, normalizedPath: string, rule: CSPRouteRule, ruleObj: Record<string, any>, order: number }> = []
  let order = 0
  for (const [pattern, ruleObj] of Object.entries(routeRules)) {
    if (!ruleObj || typeof ruleObj !== 'object') { continue }
    if (ruleObj.cache || ruleObj.isr || ruleObj.swr) {
      hasCachedRoutes = true
    }
    if (ruleObj.csp !== undefined) {
      const parsed = parseRouteRulesRoute({ route: pattern, data: {} })
      const normalizedPath = normalizeRouteRuleKey(parsed.path, fold)
      raw.push({ pattern, method: parsed.method, normalizedPath, rule: ruleObj.csp as CSPRouteRule, ruleObj, order: order++ })
      if (ruleObj.csp !== false) {
        hasTruthyRouteCsp = true
      }
    }
  }

  const deduped = new Map<string, typeof raw[number]>()
  for (const entry of raw) {
    deduped.set(`${entry.method} ${entry.normalizedPath}`, entry)
  }
  let idMap = stableCspRuleIds.get(nuxt)
  if (!idMap) {
    idMap = new Map()
    stableCspRuleIds.set(nuxt, idMap)
  }
  const unique = [...deduped.values()]
  const ranks = rankRouteRulePatterns([...new Set(unique.map(e => e.normalizedPath))], compareRoutes, 'any')

  const entries: IndexedCspRouteRule[] = unique.map((e) => {
    const key = `${e.method} ${e.normalizedPath}`
    let id = idMap.get(key)
    if (id === undefined) {
      id = idMap.size
      idMap.set(key, id)
    }
    const rank = (ranks.get(e.normalizedPath) ?? 0) * 4 + methodPrecedence(e.method) + 1
    return {
      id,
      rank,
      pattern: e.pattern,
      method: e.method,
      normalizedPath: e.normalizedPath,
      segments: routeRuleKeySegments(e.normalizedPath),
      rule: e.rule,
      ruleObj: e.ruleObj,
    }
  })

  entries.sort((a, b) => (a.rank - b.rank) || (a.id - b.id))

  return { entries, hasCachedRoutes, hasTruthyRouteCsp }
}

/**
 * Stamp rank-ordered `~cspRules` marker objects onto CSP route rules in `nuxt.options.routeRules`
 * so every server builder's native route-rule engine (method-aware, multi-reading, catch-all-aware)
 * merges the exact matched rule IDs without directive-merge drift.
 * @internal
 */
export function assignCspRouteRuleIds (nuxt: Nuxt, targetRouteRules?: Record<string, Record<string, any>>): void {
  const { entries } = collectSortedCspRouteRules(nuxt, targetRouteRules)
  const active = new Set(entries.map(e => e.ruleObj))
  const allRules = targetRouteRules ?? (nuxt.options.routeRules as Record<string, Record<string, any>> | undefined)
  if (allRules) {
    for (const ruleObj of Object.values(allRules)) {
      if (ruleObj && typeof ruleObj === 'object' && '~cspRules' in ruleObj && !active.has(ruleObj)) {
        delete ruleObj['~cspRules']
      }
    }
  }
  for (const entry of entries) {
    entry.ruleObj['~cspRules'] = { [String(entry.id)]: entry.rank }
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
  const { entries: activeEntries, hasCachedRoutes, hasTruthyRouteCsp } = collectSortedCspRouteRules(nuxt)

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

  if (globalCsp) {
    warnUnsafeCspOptions(nuxt, 'csp', globalCsp)
  }
  for (const entry of activeEntries) {
    if (entry.rule && typeof entry.rule === 'object') {
      warnUnsafeCspOptions(nuxt, `routeRules['${entry.pattern}'].csp`, entry.rule)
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

  const hasRouteRules = activeEntries.length > 0
  let routePolicies: Record<string, CompiledCSPPolicy | null> | undefined

  if (hasRouteRules) {
    const byId = new Map(activeEntries.map(e => [e.id, e]))
    const overlaps = (aId: number, bId: number) => {
      const a = byId.get(aId)!
      const b = byId.get(bId)!
      return canMethodsOverlap(a.method, b.method) && (canPatternSegmentsOverlap(a.segments, b.segments) || patternsOverlap(a.normalizedPath, b.normalizedPath))
    }

    // Entries are sorted by (rank, id), matching the exact order runtime sorts matched rule IDs.
    const positionById = new Map(activeEntries.map((e, pos) => [e.id, pos]))
    const sequences: number[][] = activeEntries.map(e => [e.id])
    if (activeEntries.length > 1) {
      let frontier = [...sequences]
      while (frontier.length > 0) {
        const nextFrontier: number[][] = []
        for (const seq of frontier) {
          const lastPos = positionById.get(seq[seq.length - 1]!)!
          for (let nextPos = lastPos + 1; nextPos < activeEntries.length; nextPos++) {
            const nextId = activeEntries[nextPos]!.id
            if (!seq.every(id => overlaps(id, nextId))) { continue }
            const candidate = [...seq, nextId]
            sequences.push(candidate)
            nextFrontier.push(candidate)
          }
        }
        frontier = nextFrontier
      }
    }

    routePolicies = {}
    for (const seq of sequences) {
      let current: ResolvedCSPOptions | false = globalCsp || false
      for (const id of seq) {
        current = applyCspRuleStep(current, globalCsp || false, byId.get(id)!.rule)
      }
      routePolicies[seq.join(',')] = current ? compileCspPolicy(current, context) : null
    }
  }

  const allPolicies: CompiledCSPPolicy[] = [
    ...(globalPolicy ? [globalPolicy] : []),
    ...Object.values(routePolicies || {}).filter((p): p is CompiledCSPPolicy => p !== null),
  ]

  const hasNonce = allPolicies.some(p => p.nonce)
  const hasRuntimeHash = allPolicies.some(p => Boolean(p.hashHeaderTemplate) && (!p.nonce || hasCachedRoutes))
  const hasSri = !nuxt.options.dev && Boolean((globalCsp || DEFAULT_RESOLVED_CSP).sri)
  const hasSsgMeta = allPolicies.some(p => p.ssgMeta)

  return {
    enabled: true,
    hasNonce,
    hasRuntimeHash,
    hasSri,
    hasSsgMeta,
    hasRouteRules,
    policy: globalPolicy,
    ...(routePolicies && { routePolicies }),
  }
}
