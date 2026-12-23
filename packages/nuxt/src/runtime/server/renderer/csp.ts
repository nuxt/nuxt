import type { CSPHashAlgorithm, CompiledCSPPolicy } from '@nuxt/schema'
import type { HeadTag } from 'unhead/types'
import type { NuxtSSRContext } from '#app/types'
import { NUXT_CSP_INPUT, NUXT_CSP_SRI } from 'nuxt/internal/renderer-config'
import sriHashes from 'nuxt/internal/sri-hashes'
import { getNonceableLinkKind, isExecutableScriptType } from '../../../csp/runtime/tags'
import { collectIntegrityTokens, createCspPolicyResolver, renderHashTemplate } from './csp-compiler'
import type { NuxtRequestState, RendererEvent, RendererRouteRules } from './runtime'

const CHARSET_META_RE = /<meta\s[^>]*\bcharset\s*=[^>]*>/i
const CLOSE_SCRIPT_RE = /<\/script/gi
const CLOSE_STYLE_RE = /<\/style/gi
const NEWLINE_RE = /\r\n?/g
const QUERY_OR_HASH_RE = /[?#]/
const URL_KEY_RE = /^(?:\/|[a-z][a-z\d+.-]*:)/i
const WHITESPACE_RE = /\s+/
const STATIC_ERROR_STYLE_RE = /<style>([\s\S]*?)<\/style>/
const LINK_HEADER_ENTRY_RE = /<([^>]+)>([^,]*)/g
const INLINE_TAG_RE = /<(script|style)(\s[^>]*)?>([\s\S]*?)<\/\1>/gi
const SRC_ATTR_RE = /\ssrc=/i
const TYPE_ATTR_RE = /\stype="([^"]*)"/i
const NONCE_BYTES = 16
const NONCE_POOL_BYTES = NONCE_BYTES * 256

type NodeHash = typeof import('node:crypto').hash

let nodeHash: NodeHash | null | undefined

// resolved on first use, so that a bundle that never hashes has no module-level side effect
function getNodeHash (): NodeHash | null {
  return nodeHash ??= ((globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule?.('node:crypto') as Partial<typeof import('node:crypto')> | undefined)?.hash ?? null
}

export interface CspRenderState {
  /** The policies to enforce together: one, or one for each reading of an ambiguous request path. */
  policies: CompiledCSPPolicy[]
  nonce?: string
  useNonce: boolean
  needsHashes: boolean
  /** CSP header names that a `headers` route rule sets itself. */
  skipHeaders: string[]
  runtimeCdnUrl?: string
  inlineScripts: string[]
  inlineStyles: string[]
  externalScriptHashes: Set<string>
}

interface SriLookup {
  assetsPrefix: string
  hashes: Record<string, string>
}

function toBase64 (bytes: Uint8Array): string {
  // spreading a typed array into `fromCharCode` is several times slower than `apply`
  return btoa(String.fromCharCode.apply(null, bytes as unknown as number[]))
}

let noncePool: Uint8Array<ArrayBuffer> | undefined
let noncePoolOffset = NONCE_POOL_BYTES

// `getRandomValues` has a high fixed cost per call, so nonces draw from a pool refilled 256 at a time
export function generateCspNonce (): string {
  if (!noncePool || noncePoolOffset === NONCE_POOL_BYTES) {
    crypto.getRandomValues(noncePool ||= new Uint8Array(NONCE_POOL_BYTES))
    noncePoolOffset = 0
  }
  const start = noncePoolOffset
  noncePoolOffset += NONCE_BYTES
  return toBase64(noncePool.subarray(start, noncePoolOffset))
}

export function computeContentHash (content: string, algorithm: CSPHashAlgorithm): string | Promise<string> {
  const hash = getNodeHash()
  if (hash) {
    return `'${algorithm}-${hash(algorithm, content, 'base64')}'`
  }
  return crypto.subtle.digest(`SHA-${algorithm.slice(3)}`, new TextEncoder().encode(content))
    .then(digest => `'${algorithm}-${toBase64(new Uint8Array(digest))}'`)
}

/** Collect the inline scripts and styles of markup the renderer adds to the head itself, so that a hash-based policy lists them. */
export function collectCspInlineContent (state: CspRenderState, html: string): void {
  if (!state.needsHashes) { return }
  for (const [, tag, attrs = '', content] of html.matchAll(INLINE_TAG_RE)) {
    if (!content) { continue }
    if (tag!.toLowerCase() === 'style') {
      state.inlineStyles.push(content.replace(NEWLINE_RE, '\n'))
    } else if (!SRC_ATTR_RE.test(attrs) && isExecutableScriptType(TYPE_ATTR_RE.exec(attrs)?.[1])) {
      state.inlineScripts.push(content.replace(NEWLINE_RE, '\n'))
    }
  }
}

export function getRenderedTagContent (tag: Pick<HeadTag, 'tag' | 'innerHTML' | 'textContent'>): string {
  const raw = tag.textContent ?? tag.innerHTML
  if (raw === undefined || raw === null) { return '' }
  const content = String(raw).replace(NEWLINE_RE, '\n')
  if (!content.includes('</')) { return content }
  if (tag.tag === 'script') {
    return content.replace(CLOSE_SCRIPT_RE, '<\\/script')
  }
  if (tag.tag === 'style') {
    return content.replace(CLOSE_STYLE_RE, '<\\/style')
  }
  return content
}

export function lookupSriHash (url: unknown, assetsPrefix: string, hashes: Record<string, string>): string | undefined {
  if (typeof url !== 'string' || !url) { return undefined }
  const clean = url.split(QUERY_OR_HASH_RE, 1)[0]!
  // a key that is not a URL names a file in `buildAssetsDir`
  if (URL_KEY_RE.test(clean) && hashes[clean]) {
    return hashes[clean]
  }
  return assetsPrefix && clean.startsWith(assetsPrefix) ? hashes[clean.slice(assetsPrefix.length)] || undefined : undefined
}

export function getSriAttributes (file: string): string {
  if (!NUXT_CSP_SRI) { return '' }
  const integrity = sriHashes[file]
  return integrity ? ` integrity="${integrity}" crossorigin` : ''
}

export function attachSriToLinkHeader (
  linkHeader: string,
  assetsPrefix: string,
  hashes: Record<string, string> = sriHashes,
): string {
  if (!linkHeader) { return linkHeader }
  return linkHeader.replace(LINK_HEADER_ENTRY_RE, (full, url: string, params: string) => {
    if (params.includes('integrity=')) { return full }
    const integrity = lookupSriHash(url, assetsPrefix, hashes)
    return integrity ? `<${url}>${params}; integrity="${integrity}"` : full
  })
}

export function insertMetaCspTag (headTags: string, policy: string): string {
  if (!policy) { return headTags }
  const escaped = policy.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  const metaTag = `<meta http-equiv="Content-Security-Policy" content="${escaped}">`
  const match = CHARSET_META_RE.exec(headTags)
  if (match) {
    const insertAt = match.index + match[0].length
    return `${headTags.slice(0, insertAt)}${metaTag}${headTags.slice(insertAt)}`
  }
  return `${metaTag}${headTags}`
}

let resolvePolicy: ReturnType<typeof createCspPolicyResolver> | undefined

/**
 * The policies for a request: the one its matched CSP rules resolve to or, when the readings of its
 * path match different CSP rules, the policy of each reading that has CSP enabled.
 */
export function resolveRouteCspPolicies (routeOptions?: RendererRouteRules): CompiledCSPPolicy[] {
  if (!NUXT_CSP_INPUT) { return [] }
  resolvePolicy ||= createCspPolicyResolver(NUXT_CSP_INPUT)
  const policies: CompiledCSPPolicy[] = []
  for (const matched of routeOptions?.['~cspReadings'] ?? [routeOptions?.['~cspRules']]) {
    const policy = resolvePolicy(matched)
    if (policy && !policies.includes(policy)) {
      policies.push(policy)
    }
  }
  return policies
}

function routeHasHeader (routeOptions: RendererRouteRules, headerName: string): boolean {
  const headers = (routeOptions as { headers?: Record<string, string> }).headers
  if (!headers) { return false }
  for (const key in headers) {
    if (key.toLowerCase() === headerName) {
      return true
    }
  }
  return false
}

function stampProps (tag: string, props: Record<string, any>, nonce: string | undefined, sri: SriLookup | undefined): boolean {
  if (tag === 'link' ? !getNonceableLinkKind(props) : tag !== 'script' && tag !== 'style') {
    return false
  }
  let changed = false
  const url = tag === 'script' ? props.src : props.href
  if (sri && url && !props.integrity) {
    const integrity = lookupSriHash(url, sri.assetsPrefix, sri.hashes)
    if (integrity) {
      props.integrity = integrity
      if (props.crossorigin === undefined || props.crossorigin === null || props.crossorigin === false) {
        props.crossorigin = ''
      }
      changed = true
    }
  }
  if (nonce && props.nonce === undefined && (tag !== 'script' || isExecutableScriptType(props.type))) {
    props.nonce = nonce
    changed = true
  }
  return changed
}

const STREAM_TAG_KEYS = ['script', 'style', 'link'] as const

function stampStreamInput (input: unknown, nonce: string | undefined, sri: SriLookup | undefined): unknown {
  if (!input || typeof input !== 'object') { return input }
  const record = input as Record<string, unknown>
  let cloned: Record<string, unknown> | undefined
  for (const key of STREAM_TAG_KEYS) {
    const items = record[key]
    if (!Array.isArray(items)) { continue }
    let next: unknown[] | undefined
    for (let i = 0; i < items.length; i++) {
      const item = items[i]
      const props = typeof item === 'string'
        ? key === 'script' ? { src: item } : key === 'style' ? { innerHTML: item } : undefined
        : item && typeof item === 'object' ? { ...item } : undefined
      if (props && stampProps(key, props, nonce, sri)) {
        (next ||= [...items])[i] = props
      }
    }
    if (next) {
      (cloned ||= { ...record })[key] = next
    }
  }
  return cloned ?? input
}

export function attachCspHeadPlugin (
  head: NuxtSSRContext['head'],
  state: CspRenderState,
  assetsPrefix: string,
  hashes: Record<string, string>,
  enableSri: boolean = NUXT_CSP_SRI,
): void {
  const nonce = state.useNonce ? state.nonce : undefined
  const sri = enableSri ? { assetsPrefix, hashes } : undefined
  let nonceMetaEmitted = false

  head.use({
    key: 'nuxt:csp',
    hooks: {
      ...(nonce || sri) && {
        'ssr:streamChunk' () {
          for (const entry of head.entries.values()) {
            const raw = entry.input
            if (typeof raw === 'function') {
              entry.input = (() => stampStreamInput((raw as () => unknown)(), nonce, sri)) as typeof entry.input
            } else {
              entry.input = stampStreamInput(raw, nonce, sri) as typeof entry.input
            }
          }
        },
      },
      'ssr:render' ({ tags }) {
        if (nonce && !nonceMetaEmitted) {
          nonceMetaEmitted = true
          const charsetIdx = tags.findIndex((t: HeadTag) => t.tag === 'meta' && 'charset' in t.props)
          tags.splice(charsetIdx + 1, 0, { tag: 'meta', props: { property: 'csp-nonce', nonce }, tagPosition: 'head', _p: -1 } as HeadTag)
        }
        for (const tag of tags) {
          stampProps(tag.tag, tag.props, nonce, sri)
          if (!state.needsHashes) { continue }
          if (tag.tag === 'script') {
            if (tag.props.src) {
              collectIntegrityTokens(tag.props.integrity, state.externalScriptHashes)
            } else if (isExecutableScriptType(tag.props.type)) {
              const content = getRenderedTagContent(tag)
              if (content) { state.inlineScripts.push(content) }
            }
          } else if (tag.tag === 'style') {
            const content = getRenderedTagContent(tag)
            if (content) { state.inlineStyles.push(content) }
          } else if (tag.tag === 'link' && getNonceableLinkKind(tag.props) === 'script') {
            collectIntegrityTokens(tag.props.integrity, state.externalScriptHashes)
          }
        }
      },
    },
  })
}

let cachedCdnUrl: string | undefined
let cachedCdnOrigin: string | undefined

function parseHttpOrigin (url: string): string | undefined {
  if (url !== cachedCdnUrl) {
    cachedCdnUrl = url
    const parsed = URL.canParse(url) ? new URL(url) : undefined
    cachedCdnOrigin = parsed?.protocol === 'http:' || parsed?.protocol === 'https:' ? parsed.origin : undefined
  }
  return cachedCdnOrigin
}

export function withRuntimeCdnOrigin (
  header: string,
  runtimeCdnUrl: string | undefined,
  policy: Pick<CompiledCSPPolicy, 'buildCdnOrigin' | 'runtimeCdnDirectives'>,
): string {
  if (!runtimeCdnUrl || !policy.runtimeCdnDirectives?.length) {
    return header
  }
  const origin = parseHttpOrigin(runtimeCdnUrl)
  if (!origin || origin === policy.buildCdnOrigin) {
    return header
  }
  const targets = new Set(policy.runtimeCdnDirectives)
  const parts = header.split('; ')
  let hasConnectSrc = false
  for (let i = 0; i < parts.length; i++) {
    const tokens = parts[i]!.split(WHITESPACE_RE)
    const name = tokens[0]!
    if (!targets.has(name)) { continue }
    hasConnectSrc ||= name === 'connect-src'
    if ((name.startsWith('script-src') && tokens.includes('\'strict-dynamic\'')) || tokens.includes(origin)) {
      continue
    }
    parts[i] += ` ${origin}`
  }
  if (targets.has('connect-src') && !hasConnectSrc) {
    parts.push(`connect-src 'self' ${origin}`)
  }
  return parts.join('; ')
}

export function createCspRenderState (
  event: RendererEvent,
  ssrContext: NuxtSSRContext,
  routeOptions: RendererRouteRules,
  buildAssetsURL: (...path: string[]) => string,
): CspRenderState | undefined {
  const policies = resolveRouteCspPolicies(routeOptions)
  if (!policies.length) {
    return undefined
  }

  const useNonce = !import.meta.prerender && !isCachedRoute(routeOptions) && policies.some(policy => policy.nonce)

  const state: CspRenderState = {
    policies,
    useNonce,
    needsHashes: policies.some(policy => needsHashes(policy, useNonce)),
    skipHeaders: policies.map(policy => policy.headerName).filter(name => routeHasHeader(routeOptions, name)),
    runtimeCdnUrl: ssrContext.runtimeConfig.app?.cdnURL || undefined,
    inlineScripts: [],
    inlineStyles: [],
    externalScriptHashes: new Set(),
  }

  if (useNonce) {
    const requestState = ((event.context as { nuxt?: NuxtRequestState }).nuxt ||= {})
    // an error page rendered on the same event keeps the nonce a policy already sent may carry
    const nonce = requestState['~cspNonce'] ||= generateCspNonce()
    state.nonce = nonce
    ssrContext['~cspNonce'] = nonce
  }

  if (useNonce || state.needsHashes || NUXT_CSP_SRI) {
    attachCspHeadPlugin(ssrContext.head, state, NUXT_CSP_SRI ? buildAssetsURL('') : '', NUXT_CSP_SRI ? sriHashes : {})
  }

  return state
}

/** Whether responses for the route can be stored and sent again, which rules out a nonce. */
function isCachedRoute (routeOptions: RendererRouteRules | undefined): boolean {
  return !!(routeOptions?.cache || routeOptions?.isr || (routeOptions as { swr?: unknown } | undefined)?.swr)
}

/** Whether `policy` lists the hashes of inline tags, rather than the request nonce. */
function needsHashes (policy: CompiledCSPPolicy, useNonce: boolean): boolean {
  if (useNonce && policy.nonce) { return false }
  return import.meta.prerender ? !!(policy.metaTemplate || policy.hashHeaderTemplate) : !!policy.hashHeaderTemplate
}

/** Script and style hash sources, by hash algorithm. */
type TagHashes = Map<CSPHashAlgorithm, [scripts: string[], styles: string[]]>

function renderPolicyHeader (policy: CompiledCSPPolicy, nonce: string | undefined, hashes?: TagHashes): string | undefined {
  if (nonce && policy.nonceParts) {
    return policy.nonceParts.join(nonce)
  }
  if (policy.hashHeaderTemplate) {
    const tagHashes = hashes?.get(policy.hashAlgorithm)
    return tagHashes && renderHashTemplate(policy.hashHeaderTemplate, ...tagHashes)
  }
  return policy.staticHeader
}

/** The value of each CSP header for `policies`, with the policies for one header joined as a list, which a browser enforces together. */
function collectCspHeaders (policies: CompiledCSPPolicy[], render: (policy: CompiledCSPPolicy) => string | undefined, runtimeCdnUrl?: string, skipHeaders: string[] = []): { values: Map<string, string>, reportingEndpoints?: string } {
  const values = new Map<string, string>()
  const endpoints = new Set<string>()
  for (const policy of policies) {
    const value = !skipHeaders.includes(policy.headerName) && render(policy)
    if (!value) { continue }
    const header = withRuntimeCdnOrigin(value, runtimeCdnUrl, policy)
    const previous = values.get(policy.headerName)
    values.set(policy.headerName, previous ? `${previous}, ${header}` : header)
    if (policy.reportingEndpoints) {
      endpoints.add(policy.reportingEndpoints)
    }
  }
  return { values, ...endpoints.size && { reportingEndpoints: [...endpoints].join(', ') } }
}

function writeCspHeaders (headers: Headers, event: Pick<RendererEvent, 'context'> | undefined, csp: ReturnType<typeof collectCspHeaders>): void {
  const nuxt = event?.context ? ((event.context as { nuxt?: NuxtRequestState }).nuxt ||= {}) : undefined
  let written = false
  for (const [name, value] of csp.values) {
    if (headers.has(name) && nuxt?.['~cspHeaderWritten']?.[name] !== headers.get(name)) { continue }
    headers.set(name, value)
    if (nuxt) {
      (nuxt['~cspHeaderWritten'] ||= {})[name] = value
    }
    written = true
  }
  if (written && csp.reportingEndpoints && !headers.has('reporting-endpoints')) {
    headers.set('reporting-endpoints', csp.reportingEndpoints)
  }
}

function storePrerenderHeaders (event: RendererEvent, csp: ReturnType<typeof collectCspHeaders>): void {
  const [entry] = csp.values
  if (entry) {
    ((event.context as { nuxt?: NuxtRequestState }).nuxt ||= {})['~cspPrerender'] = {
      headerName: entry[0] as 'content-security-policy' | 'content-security-policy-report-only',
      headerValue: entry[1],
      ...(csp.reportingEndpoints && { reportingEndpoints: csp.reportingEndpoints }),
    }
  }
}

export function applyCspHeader (state: CspRenderState | undefined, event: RendererEvent, hashes?: TagHashes): void {
  if (!state || import.meta.prerender) { return }
  const nonce = state.useNonce ? state.nonce : undefined
  writeCspHeaders(event.res.headers, event, collectCspHeaders(state.policies, policy => renderPolicyHeader(policy, policy.nonce ? nonce : undefined, hashes), state.runtimeCdnUrl, state.skipHeaders))
}

export function finalizeCspBuffered (
  state: CspRenderState,
  event: RendererEvent,
  headTags: string,
): string | Promise<string> {
  if (!state.needsHashes) {
    if (import.meta.prerender) {
      storePrerenderHeaders(event, collectCspHeaders(state.policies, policy => policy.staticHeader))
    } else {
      applyCspHeader(state, event)
    }
    return headTags
  }

  const algorithms = [...new Set(state.policies.filter(policy => needsHashes(policy, state.useNonce)).map(policy => policy.hashAlgorithm))]
  const pending = algorithms.flatMap(algorithm => [...state.inlineScripts, ...state.inlineStyles].map(content => computeContentHash(content, algorithm)))
  const finalize = (resolved: string[]): string => {
    const perAlgorithm = state.inlineScripts.length + state.inlineStyles.length
    const hashes: TagHashes = new Map(algorithms.map((algorithm, i) => {
      const own = resolved.slice(i * perAlgorithm, (i + 1) * perAlgorithm)
      return [algorithm, [[...new Set([...own.slice(0, state.inlineScripts.length), ...state.externalScriptHashes])], [...new Set(own.slice(state.inlineScripts.length))]]]
    }))

    if (!import.meta.prerender) {
      applyCspHeader(state, event, hashes)
      return headTags
    }
    storePrerenderHeaders(event, collectCspHeaders(state.policies, policy => renderPolicyHeader(policy, undefined, hashes)))
    let tags = headTags
    for (const policy of state.policies) {
      const tagHashes = hashes.get(policy.hashAlgorithm)
      if (policy.ssgMeta && policy.metaTemplate && tagHashes) {
        tags = insertMetaCspTag(tags, renderHashTemplate(policy.metaTemplate, ...tagHashes))
      }
    }
    return tags
  }
  return getNodeHash() ? finalize(pending as string[]) : Promise.all(pending).then(finalize)
}

export async function applyCspToStaticError (html: string, headers: Headers, event?: Pick<RendererEvent, 'url' | 'context'>, routeOptions?: RendererRouteRules): Promise<string> {
  const policies = resolveRouteCspPolicies(routeOptions)
  if (!policies.length || import.meta.prerender) {
    const written = (event?.context as { nuxt?: NuxtRequestState } | undefined)?.nuxt?.['~cspHeaderWritten']
    for (const name in written) {
      if (headers.get(name) === written[name]) {
        headers.delete(name)
      }
    }
    return html
  }
  const nonce = !isCachedRoute(routeOptions) && policies.some(policy => policy.nonce)
    ? (event?.context as { nuxt?: NuxtRequestState } | undefined)?.nuxt?.['~cspNonce'] || generateCspNonce()
    : undefined
  const styleContent = STATIC_ERROR_STYLE_RE.exec(html)?.[1]?.replace(NEWLINE_RE, '\n')
  const hashes: TagHashes = new Map()
  for (const policy of policies) {
    if (needsHashes(policy, !!nonce) && !hashes.has(policy.hashAlgorithm)) {
      hashes.set(policy.hashAlgorithm, [[], styleContent ? [await computeContentHash(styleContent, policy.hashAlgorithm)] : []])
    }
  }
  writeCspHeaders(headers, event, collectCspHeaders(policies, policy => renderPolicyHeader(policy, policy.nonce ? nonce : undefined, hashes)))
  return nonce ? html.replace('<style>', `<style nonce="${nonce}">`) : html
}
