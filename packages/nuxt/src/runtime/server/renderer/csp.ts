import type { CSPHashAlgorithm, CompiledCSPPolicy, CompiledHashTemplate } from '@nuxt/schema'
import type { HeadTag } from 'unhead/types'
import type { NuxtSSRContext } from '#app/types'
import {
  NUXT_CSP_CONFIG,
  NUXT_CSP_HAS_ROUTE_RULES,
  NUXT_CSP_NONCE,
  NUXT_CSP_ROUTE_POLICIES,
  NUXT_CSP_RUNTIME_HASH,
  NUXT_CSP_SRI,
  NUXT_CSP_SSG_META,
} from 'nuxt/internal/renderer-config'
import sriHashes from 'nuxt/internal/sri-hashes'
import { getNonceableLinkKind, isExecutableScriptType } from '../../../csp/runtime/tags'
import type { NuxtRequestState, RendererEvent, RendererRouteRules } from './runtime'

const CHARSET_META_RE = /<meta\s[^>]*\bcharset\s*=[^>]*>/i
const CLOSE_SCRIPT_RE = /<\/script/gi
const CLOSE_STYLE_RE = /<\/style/gi
const NEWLINE_RE = /\r\n?/g
const QUERY_OR_HASH_RE = /[?#]/
const WHITESPACE_RE = /\s+/
const STATIC_ERROR_STYLE_RE = /<style>([\s\S]*?)<\/style>/
const LINK_HEADER_ENTRY_RE = /<([^>]+)>([^,]*)/g
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const NONCE_BYTES = 16
const TEXT_ENCODER = new TextEncoder()

const nodeHash = ((globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process?.getBuiltinModule?.('node:crypto') as Partial<typeof import('node:crypto')> | undefined)?.hash

export interface CspRenderState {
  policy: CompiledCSPPolicy
  nonce?: string
  useNonce: boolean
  needsHashes: boolean
  skipHeader: boolean
  runtimeCdnUrl?: string
  inlineScripts: string[]
  inlineStyles: string[]
  externalScriptHashes: Set<string>
}

interface SriLookup {
  assetsPrefix: string
  hashes: Record<string, string>
}

function toBase64 (bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = ''
  let i = start
  for (; i + 2 < end; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out += BASE64[n >> 18]! + BASE64[(n >> 12) & 63]! + BASE64[(n >> 6) & 63]! + BASE64[n & 63]!
  }
  if (i < end) {
    const n = (bytes[i]! << 16) | (i + 1 < end ? bytes[i + 1]! << 8 : 0)
    out += BASE64[n >> 18]! + BASE64[(n >> 12) & 63]! + (i + 1 < end ? BASE64[(n >> 6) & 63]! : '=') + '='
  }
  return out
}

const noncePool = new Uint8Array(NONCE_BYTES * 256)
let noncePoolOffset = noncePool.length

// `getRandomValues` has a high fixed cost per call, so nonces draw from a pool refilled 256 at a time
export function generateCspNonce (): string {
  if (noncePoolOffset === noncePool.length) {
    crypto.getRandomValues(noncePool)
    noncePoolOffset = 0
  }
  const start = noncePoolOffset
  noncePoolOffset += NONCE_BYTES
  return toBase64(noncePool, start, noncePoolOffset)
}

export function computeContentHash (content: string, algorithm: CSPHashAlgorithm): string | Promise<string> {
  if (nodeHash) {
    return `'${algorithm}-${nodeHash(algorithm, content, 'base64')}'`
  }
  return crypto.subtle.digest(`SHA-${algorithm.slice(3)}`, TEXT_ENCODER.encode(content))
    .then(digest => `'${algorithm}-${toBase64(new Uint8Array(digest))}'`)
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
  if (hashes[clean]) {
    return hashes[clean]
  }
  const key = assetsPrefix && clean.startsWith(assetsPrefix)
    ? clean.slice(assetsPrefix.length)
    : clean.startsWith('/') ? clean.slice(1) : clean
  return hashes[key] || undefined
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

export function resolveRouteCspPolicy (routeOptions?: RendererRouteRules): CompiledCSPPolicy | undefined {
  const matched = NUXT_CSP_HAS_ROUTE_RULES ? routeOptions?.['~cspRules'] : undefined
  if (!matched || !NUXT_CSP_ROUTE_POLICIES) {
    return NUXT_CSP_CONFIG
  }
  const ids = Object.keys(matched).map(Number).filter(Number.isInteger).sort((a, b) => ((matched[a] ?? 0) - (matched[b] ?? 0)) || (a - b))
  for (let start = 0; start < ids.length; start++) {
    const key = ids.slice(start).join(',')
    if (key in NUXT_CSP_ROUTE_POLICIES) {
      return NUXT_CSP_ROUTE_POLICIES[key] ?? undefined
    }
  }
  return NUXT_CSP_CONFIG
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

function collectIntegrityTokens (integrity: unknown, target: Set<string>): void {
  if (typeof integrity !== 'string') { return }
  for (const token of integrity.split(WHITESPACE_RE)) {
    if (token) {
      target.add(`'${token}'`)
    }
  }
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
    if ((name === 'script-src' && tokens.includes('\'strict-dynamic\'')) || tokens.includes(origin)) {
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
  const policy = resolveRouteCspPolicy(routeOptions)
  if (!policy) {
    return undefined
  }

  const isCachedRoute = !!(routeOptions.cache || routeOptions.isr || (routeOptions as { swr?: unknown }).swr)
  const useNonce = NUXT_CSP_NONCE && !import.meta.prerender && !isCachedRoute && policy.nonce
  const needsHashes = !useNonce && (import.meta.prerender
    ? !!(policy.metaTemplate || policy.hashHeaderTemplate)
    : NUXT_CSP_RUNTIME_HASH && !!policy.hashHeaderTemplate)

  const state: CspRenderState = {
    policy,
    useNonce,
    needsHashes,
    skipHeader: routeHasHeader(routeOptions, policy.headerName),
    runtimeCdnUrl: ssrContext.runtimeConfig.app?.cdnURL || undefined,
    inlineScripts: [],
    inlineStyles: [],
    externalScriptHashes: new Set(),
  }

  if (NUXT_CSP_NONCE && useNonce) {
    const nonce = generateCspNonce()
    state.nonce = nonce
    ssrContext['~cspNonce'] = nonce
    ;((event.context as { nuxt?: NuxtRequestState }).nuxt ||= {})['~cspNonce'] = nonce
  }

  if (useNonce || needsHashes || NUXT_CSP_SRI) {
    attachCspHeadPlugin(ssrContext.head, state, NUXT_CSP_SRI ? buildAssetsURL('') : '', NUXT_CSP_SRI ? sriHashes : {})
  }

  return state
}

function canWriteCspHeader (headers: Headers, headerName: string, event?: Pick<RendererEvent, 'context'>): boolean {
  if (!headers.has(headerName)) { return true }
  const written = (event?.context as { nuxt?: NuxtRequestState } | undefined)?.nuxt?.['~cspHeaderWritten']
  return !!written && written[0] === headerName && headers.get(headerName) === written[1]
}

function writeCspHeader (headers: Headers, event: Pick<RendererEvent, 'context'> | undefined, policy: CompiledCSPPolicy, value: string): void {
  headers.set(policy.headerName, value)
  if (event?.context) {
    ((event.context as { nuxt?: NuxtRequestState }).nuxt ||= {})['~cspHeaderWritten'] = [policy.headerName, value]
  }
  if (policy.reportingEndpoints && !headers.has('reporting-endpoints')) {
    headers.set('reporting-endpoints', policy.reportingEndpoints)
  }
}

function storePrerenderHeader (event: RendererEvent, policy: CompiledCSPPolicy, headerValue: string): void {
  ((event.context as { nuxt?: NuxtRequestState }).nuxt ||= {})['~cspPrerender'] = {
    headerName: policy.headerName,
    headerValue,
    ...(policy.reportingEndpoints && { reportingEndpoints: policy.reportingEndpoints }),
  }
}

export function applyCspHeader (state: CspRenderState | undefined, event: RendererEvent): void {
  if (!state || import.meta.prerender || state.skipHeader) { return }
  const { policy, nonce } = state
  const value = NUXT_CSP_NONCE && state.useNonce && nonce && policy.nonceParts
    ? policy.nonceParts.join(nonce)
    : policy.staticHeader
  if (value && canWriteCspHeader(event.res.headers, policy.headerName, event)) {
    writeCspHeader(event.res.headers, event, policy, withRuntimeCdnOrigin(value, state.runtimeCdnUrl, policy))
  }
}

export function finalizeCspBuffered (
  state: CspRenderState,
  event: RendererEvent,
  headTags: string,
): string | Promise<string> {
  const { policy } = state
  if (!state.needsHashes || !(NUXT_CSP_RUNTIME_HASH || import.meta.prerender)) {
    if (import.meta.prerender) {
      if (policy.staticHeader) {
        storePrerenderHeader(event, policy, policy.staticHeader)
      }
    } else {
      applyCspHeader(state, event)
    }
    return headTags
  }

  const hashes = [
    ...state.inlineScripts.map(code => computeContentHash(code, policy.hashAlgorithm)),
    ...state.inlineStyles.map(css => computeContentHash(css, policy.hashAlgorithm)),
  ]
  const finalize = (resolved: string[]): string => {
    const scriptHashes = [...new Set([...resolved.slice(0, state.inlineScripts.length), ...state.externalScriptHashes])]
    const styleHashes = [...new Set(resolved.slice(state.inlineScripts.length))]

    if (import.meta.prerender) {
      const httpPolicy = policy.hashHeaderTemplate
        ? renderHashTemplate(policy.hashHeaderTemplate, scriptHashes, styleHashes)
        : policy.staticHeader
      if (httpPolicy) {
        storePrerenderHeader(event, policy, httpPolicy)
      }
      return NUXT_CSP_SSG_META && policy.ssgMeta && policy.metaTemplate
        ? insertMetaCspTag(headTags, renderHashTemplate(policy.metaTemplate, scriptHashes, styleHashes))
        : headTags
    }

    if (!state.skipHeader && policy.hashHeaderTemplate && canWriteCspHeader(event.res.headers, policy.headerName, event)) {
      writeCspHeader(event.res.headers, event, policy, withRuntimeCdnOrigin(renderHashTemplate(policy.hashHeaderTemplate, scriptHashes, styleHashes), state.runtimeCdnUrl, policy))
    }
    return headTags
  }
  return nodeHash ? finalize(hashes as string[]) : Promise.all(hashes).then(finalize)
}

export async function applyCspToStaticError (html: string, headers: Headers, event?: Pick<RendererEvent, 'url' | 'context'>, routeOptions?: RendererRouteRules): Promise<string> {
  const policy = resolveRouteCspPolicy(routeOptions)
  if (!policy || import.meta.prerender) {
    const written = (event?.context as { nuxt?: NuxtRequestState } | undefined)?.nuxt?.['~cspHeaderWritten']
    if (written && headers.get(written[0]) === written[1]) {
      headers.delete(written[0])
    }
    return html
  }
  if (!canWriteCspHeader(headers, policy.headerName, event)) {
    return html
  }
  if (NUXT_CSP_NONCE && policy.nonce && policy.nonceParts) {
    const nonce = generateCspNonce()
    writeCspHeader(headers, event, policy, policy.nonceParts.join(nonce))
    return html.replace('<style>', `<style nonce="${nonce}">`)
  }
  if (NUXT_CSP_RUNTIME_HASH && policy.hashHeaderTemplate) {
    const styleContent = STATIC_ERROR_STYLE_RE.exec(html)?.[1]?.replace(NEWLINE_RE, '\n')
    const styleHashes = styleContent ? [await computeContentHash(styleContent, policy.hashAlgorithm)] : []
    writeCspHeader(headers, event, policy, renderHashTemplate(policy.hashHeaderTemplate, [], styleHashes))
  } else if (policy.staticHeader) {
    writeCspHeader(headers, event, policy, policy.staticHeader)
  }
  return html
}
