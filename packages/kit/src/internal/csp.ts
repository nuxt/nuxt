import { createHash } from 'node:crypto'
import { compareRoutes } from 'rou3'
import type { CSPDirectives, CSPHashAlgorithm, CSPRouteRule, CSPSourceDirective, CSPSourceMap, CspRendererInput, Nuxt } from '@nuxt/schema'

import { buildDiagnostics } from '../diagnostics/build.ts'
import { isWithinDir } from './paths.ts'
import { normalizeRouteRuleKey, parseRouteRulesRoute, rankRouteRulePatterns } from './route-rules.ts'

const UNSAFE_CSP_TOKEN_RE = /[^\x21-\x7E]|[;,]/
const REPORTING_KEY_RE = /^[a-z*][a-z\d_.*-]*$/
const UNSAFE_REPORTING_URL_RE = /[^\x21-\x7E]|["\\;]/

const JS_MIME_RE = /^(?:(?:application|text)\/(?:x-)?(?:ecma|java)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/

// a comment, or an opening tag, in which only a quote after `=` starts a quoted value
const HTML_TAG_RE = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<([a-z][^\s/>]*)((?:[\s/](?:[^>=]|=\s*(?:"[^"]*"|'[^']*'|(?!["'\s])))*)?)>/gi
const RAW_TEXT_TAGS = new Set(['script', 'style', 'textarea', 'title'])
const HTML_ATTR_RE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>][^\s>]*)))?/g

const TOKEN_EXPECTED = 'Pass each CSP source as its own string of printable ASCII characters, without spaces, `;` or `,`.'
const REPORTING_EXPECTED = 'Map an endpoint name made of lowercase letters, digits, `_`, `.`, `*` or `-` to a URL of printable ASCII characters, without spaces, `"`, `\\` or `;`.'

const OUTER_SLASHES_RE = /^\.?\/+|\/+$/g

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

/** The trimmed tokens of `values` that are safe to emit, reporting each unsafe one to `onDrop`. */
function sanitizeTokens (values: readonly unknown[], onDrop: (value: unknown) => void): string[] {
  const out: string[] = []
  for (const raw of values) {
    const token = typeof raw === 'string' ? raw.trim() : undefined
    if (token === undefined || UNSAFE_CSP_TOKEN_RE.test(token)) {
      onDrop(raw)
    } else if (token && !out.includes(token)) {
      out.push(token)
    }
  }
  return out
}

function warnUnsafeCspOptions (nuxt: Nuxt, source: string, options: { directives?: CSPDirectives, reporting?: Record<string, string> }): void {
  for (const [key, value] of Object.entries(options.directives ?? {})) {
    if (typeof value === 'string' || Array.isArray(value)) {
      sanitizeTokens(typeof value === 'string' ? [value] : value, dropped => warnDroppedCspValue(nuxt, `\`${source}.directives['${key}']\``, dropped, TOKEN_EXPECTED))
    }
  }
  for (const [key, url] of Object.entries(options.reporting ?? {})) {
    if (!REPORTING_KEY_RE.test(key) || typeof url !== 'string' || UNSAFE_REPORTING_URL_RE.test(url.trim())) {
      warnDroppedCspValue(nuxt, `\`${source}.reporting['${key}']\``, url, REPORTING_EXPECTED)
    }
  }
}

/**
 * Record CSP sources contributed by a Nuxt module for policy compilation.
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

/** Parse the attributes of an HTML opening tag, by lowercase name. An attribute without a value is an empty string. */
export function parseHtmlAttributes (attrs: string): Map<string, string> {
  const parsed = new Map<string, string>()
  for (const [, name, double, single, unquoted] of attrs.matchAll(HTML_ATTR_RE)) {
    const key = name!.toLowerCase()
    if (!parsed.has(key)) {
      parsed.set(key, double ?? single ?? unquoted ?? '')
    }
  }
  return parsed
}

export interface HtmlElementTag {
  /** Lowercase tag name. */
  tagName: string
  attrs: string
  /** Offsets of the opening tag. */
  start: number
  end: number
  /** Text of a closed `<script>`, `<style>`, `<textarea>` or `<title>`. */
  content?: string
}

/** The opening tags in `html`, leaving out tag-like text in comments, attribute values and raw text elements. */
export function* scanHtmlElements (html: string): Generator<HtmlElementTag> {
  const tagRe = new RegExp(HTML_TAG_RE)
  for (let match = tagRe.exec(html); match; match = tagRe.exec(html)) {
    if (!match[1]) { continue }
    const element: HtmlElementTag = { tagName: match[1].toLowerCase(), attrs: match[2]!, start: match.index, end: tagRe.lastIndex }
    if (RAW_TEXT_TAGS.has(element.tagName)) {
      const closeRe = new RegExp(`</${element.tagName}(?:[\\s/][^>]*)?>`, 'gi')
      closeRe.lastIndex = element.end
      const close = closeRe.exec(html)
      element.content = close ? html.slice(element.end, close.index) : undefined
      tagRe.lastIndex = close ? closeRe.lastIndex : html.length
    }
    yield element
  }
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

  for (const { tagName, attrs, content } of scanHtmlElements(html)) {
    if (!content) { continue }
    if (tagName === 'style') {
      styleHashes.add(hash(content))
    } else if (tagName === 'script') {
      const parsed = parseHtmlAttributes(attrs)
      if (!parsed.has('src') && isExecutableScriptType(parsed.get('type'))) {
        scriptHashes.add(hash(content))
      }
    }
  }

  return { scriptHashes: [...scriptHashes], styleHashes: [...styleHashes] }
}

export interface CspRendererConfig {
  enabled: boolean
  /** Whether any policy can use nonces. */
  hasNonce: boolean
  hasSri: boolean
  /** The configuration the renderer compiles its policies from, when CSP is enabled. */
  input?: CspRendererInput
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

function methodPrecedence (method: string): number {
  if (!method) { return 0 }
  if (method === 'GET') { return 1 }
  return 2
}

interface IndexedCspRouteRule {
  id: number
  rank: number
  pattern: string
  rule: CSPRouteRule
  ruleObj: Record<string, any>
}

function collectCspRouteRules (nuxt: Nuxt, overrideRouteRules?: Record<string, Record<string, any>>): IndexedCspRouteRule[] {
  const nitroRouteRules = (nuxt as { _nitro?: { options?: { routeRules?: Record<string, Record<string, any>> } } })._nitro?.options?.routeRules
  const routeRules = overrideRouteRules ?? nitroRouteRules ?? {
    ...(nuxt.options.routeRules as Record<string, Record<string, any>> | undefined),
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    ...(nuxt.options.nitro?.routeRules as Record<string, Record<string, any>> | undefined),
  }
  const fold = nuxt.options.router?.options?.sensitive === false

  const deduped = new Map<string, { pattern: string, method: string, normalizedPath: string, rule: CSPRouteRule, ruleObj: Record<string, any> }>()
  for (const [pattern, ruleObj] of Object.entries(routeRules)) {
    if (!ruleObj || typeof ruleObj !== 'object' || ruleObj.csp === undefined) { continue }
    const parsed = parseRouteRulesRoute({ route: pattern, data: {} })
    const normalizedPath = normalizeRouteRuleKey(parsed.path, fold)
    deduped.set(`${parsed.method} ${normalizedPath}`, { pattern, method: parsed.method, normalizedPath, rule: ruleObj.csp as CSPRouteRule, ruleObj })
  }

  let idMap = stableCspRuleIds.get(nuxt)
  if (!idMap) {
    idMap = new Map()
    stableCspRuleIds.set(nuxt, idMap)
  }
  const ranks = rankRouteRulePatterns([...new Set([...deduped.values()].map(e => e.normalizedPath))], compareRoutes, 'any')

  return [...deduped].map(([key, e]) => {
    let id = idMap.get(key)
    if (id === undefined) {
      id = idMap.size
      idMap.set(key, id)
    }
    const rank = (ranks.get(e.normalizedPath) ?? 0) * 4 + methodPrecedence(e.method) + 1
    return { id, rank, pattern: e.pattern, rule: e.rule, ruleObj: e.ruleObj }
  })
}

/**
 * Stamp `~cspRules` marker objects (rule ID to specificity rank) onto CSP route rules in
 * `nuxt.options.routeRules`, so that every server builder's own route-rule engine merges the IDs
 * of all the CSP rules a request matches.
 * @internal
 */
export function assignCspRouteRuleIds (nuxt: Nuxt, targetRouteRules?: Record<string, Record<string, any>>): void {
  const entries = collectCspRouteRules(nuxt, targetRouteRules)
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
 * The `csp:sriHashes` key of a file in the public output: relative to `buildAssetsDir` when it is
 * inside it, and its root-relative URL otherwise.
 */
export function resolveSriHashKey (nuxt: Nuxt, file: string): string {
  const buildAssetsDir = (nuxt.options.app.buildAssetsDir || '/_nuxt/').replace(OUTER_SLASHES_RE, '')
  if (!buildAssetsDir) { return file }
  if (isWithinDir(file, buildAssetsDir)) {
    return file.slice(buildAssetsDir.length + 1)
  }
  const baseURL = (nuxt.options.app.baseURL || '/').replace(OUTER_SLASHES_RE, '')
  return `${baseURL && `/${baseURL}`}/${file}`
}

/**
 * Resolve the CSP configuration the SSR renderer compiles its policies from, and the build-time
 * feature flags derived from it.
 * @internal
 */
export function resolveCspRendererConfig (
  nuxt: Nuxt,
  extra: { spaTemplate?: string } = {},
): CspRendererConfig {
  const globalCsp = nuxt.options.csp && nuxt.options.csp.enabled ? nuxt.options.csp : undefined
  const entries = collectCspRouteRules(nuxt)
  const hasTruthyRouteCsp = entries.some(e => e.rule !== false)

  if (!globalCsp && !hasTruthyRouteCsp) {
    return { enabled: false, hasNonce: false, hasSri: false }
  }

  if (globalCsp) {
    warnUnsafeCspOptions(nuxt, 'csp', globalCsp)
  }
  for (const entry of entries) {
    if (entry.rule && typeof entry.rule === 'object') {
      warnUnsafeCspOptions(nuxt, `routeRules['${entry.pattern}'].csp`, entry.rule)
    }
  }

  const spaHashes = extra.spaTemplate
    ? extractStaticHtmlHashes(extra.spaTemplate, globalCsp?.hashAlgorithm || 'sha256')
    : undefined
  const moduleSources = moduleCspSources.get(nuxt)

  return {
    enabled: true,
    // a rule that does not set `nonce` inherits it from the global policy, or the nonce-enabled default
    hasNonce: (globalCsp ? globalCsp.nonce !== false : hasTruthyRouteCsp)
      || entries.some(e => typeof e.rule === 'object' && e.rule.nonce !== undefined && e.rule.nonce !== false),
    hasSri: !nuxt.options.dev && (!globalCsp || globalCsp.sri !== false),
    input: {
      ...globalCsp && { global: globalCsp },
      ...entries.length && { rules: Object.fromEntries(entries.map(e => [e.id, e.rule])) },
      context: {
        dev: Boolean(nuxt.options.dev),
        https: Boolean(nuxt.options.devServer?.https),
        cdnOrigin: parseOrigin(nuxt.options.app?.cdnURL),
        ...moduleSources?.size && { moduleSources: Object.fromEntries([...moduleSources].map(([key, set]) => [key, [...set]])) },
        ...spaHashes?.scriptHashes.length && { staticScriptHashes: spaHashes.scriptHashes },
        ...spaHashes?.styleHashes.length && { staticStyleHashes: spaHashes.styleHashes },
      },
    },
  }
}
