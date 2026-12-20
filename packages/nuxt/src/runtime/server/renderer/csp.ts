import type { CompiledCSPPolicy, CompiledHashTemplate } from '@nuxt/schema'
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
import type { NuxtRequestState, RendererEvent, RendererRouteRules } from './runtime'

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

const CHARSET_META_RE = /<meta\s[^>]*\bcharset\s*=[^>]*>/i
const CLOSE_SCRIPT_RE = /<\/script/gi
const CLOSE_STYLE_RE = /<\/style/gi
const TEXT_ENCODER = new TextEncoder()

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

export function isExecutableScriptType (type: unknown): boolean {
  if (type === undefined || type === null || type === '') {
    return true
  }
  const normalized = String(type).trim().toLowerCase().split(';')[0]!.trim()
  return normalized === ''
    || normalized === 'module'
    || normalized === 'importmap'
    || normalized === 'speculationrules'
    || JS_MIME_TYPES.has(normalized)
}

export function isNonceableLinkTag (props: Record<string, unknown>): boolean {
  const rel = typeof props.rel === 'string' ? props.rel.trim().toLowerCase() : ''
  if (!rel) { return false }
  const tokens = rel.split(/\s+/)
  if (tokens.includes('stylesheet') || tokens.includes('modulepreload')) {
    return true
  }
  if (tokens.includes('preload')) {
    const asAttr = typeof props.as === 'string' ? props.as.trim().toLowerCase() : ''
    return asAttr === 'script' || asAttr === 'style'
  }
  return false
}

export function generateCspNonce (): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

function bytesToBase64 (bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

export async function computeContentHash (
  content: string,
  algorithm: CompiledCSPPolicy['hashAlgorithm'],
  prefix: CompiledCSPPolicy['hashPrefix'],
): Promise<string> {
  const digest = await crypto.subtle.digest(algorithm, TEXT_ENCODER.encode(content))
  return `'${prefix}${bytesToBase64(new Uint8Array(digest))}'`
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
  const content = String(raw).replace(/\r\n?/g, '\n')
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
  const clean = url.split(/[?#]/, 1)[0]!
  if (hashes[clean]) {
    return hashes[clean]
  }
  let key: string
  if (assetsPrefix && clean.startsWith(assetsPrefix)) {
    key = clean.slice(assetsPrefix.length)
  } else if (clean.startsWith('/')) {
    key = clean.slice(1)
  } else {
    key = clean
  }
  return hashes[key] || undefined
}

export function getSriAttributes (file: string): string {
  if (!NUXT_CSP_SRI) { return '' }
  const integrity = sriHashes[file]
  return integrity ? ` integrity="${integrity}" crossorigin` : ''
}

const LINK_HEADER_ENTRY_RE = /<([^>]+)>([^,]*)/g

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
  if (!NUXT_CSP_HAS_ROUTE_RULES) {
    return NUXT_CSP_CONFIG
  }
  const matched = routeOptions?.['~cspRules']
  if (!matched) {
    return NUXT_CSP_CONFIG
  }
  const ids = Object.keys(matched).map(Number).filter(Number.isInteger).sort((a, b) => ((matched[String(a)] ?? 0) - (matched[String(b)] ?? 0)) || (a - b))
  if (!ids.length) {
    return NUXT_CSP_CONFIG
  }
  const key = ids.join(',')
  if (NUXT_CSP_ROUTE_POLICIES && key in NUXT_CSP_ROUTE_POLICIES) {
    return NUXT_CSP_ROUTE_POLICIES[key] ?? undefined
  }
  for (let start = 1; start < ids.length; start++) {
    const subKey = ids.slice(start).join(',')
    if (NUXT_CSP_ROUTE_POLICIES && subKey in NUXT_CSP_ROUTE_POLICIES) {
      return NUXT_CSP_ROUTE_POLICIES[subKey] ?? undefined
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

function collectIntegrityTokens (integrity: string, target: Set<string>): void {
  for (const token of integrity.trim().split(/\s+/)) {
    if (token) {
      target.add(`'${token}'`)
    }
  }
}

function stampStreamInput (
  input: unknown,
  nonce: string | undefined,
  enableSri: boolean,
  assetsPrefix: string,
  hashes: Record<string, string>,
): unknown {
  if (!input || typeof input !== 'object') { return input }
  const record = input as Record<string, unknown>
  let cloned: Record<string, unknown> | undefined

  if (nonce && Array.isArray(record.style)) {
    const next = record.style.map((item) => {
      if (typeof item === 'string') { return { innerHTML: item, nonce } }
      if (item && typeof item === 'object' && (item as Record<string, unknown>).nonce === undefined) {
        return { ...item, nonce }
      }
      return item
    })
    ;(cloned ||= { ...record }).style = next
  }

  if (Array.isArray(record.script)) {
    const next = record.script.map((item) => {
      const obj: Record<string, unknown> | undefined = typeof item === 'string'
        ? { src: item }
        : (item && typeof item === 'object' ? item as Record<string, unknown> : undefined)
      if (!obj) { return item }
      let patched: Record<string, unknown> | undefined
      if (enableSri && obj.src && !obj.integrity) {
        const integrity = lookupSriHash(obj.src, assetsPrefix, hashes)
        if (integrity) {
          patched = { ...obj, integrity }
          if (patched.crossorigin === undefined || patched.crossorigin === null || patched.crossorigin === false) {
            patched.crossorigin = ''
          }
        }
      }
      if (nonce && obj.nonce === undefined && isExecutableScriptType(obj.type)) {
        patched = { ...(patched ?? obj), nonce }
      }
      return patched ?? item
    })
    ;(cloned ||= { ...record }).script = next
  }

  if (Array.isArray(record.link)) {
    const next = record.link.map((item) => {
      if (!item || typeof item !== 'object') { return item }
      const obj = item as Record<string, unknown>
      if (!isNonceableLinkTag(obj)) { return item }
      let patched: Record<string, unknown> | undefined
      if (enableSri && obj.href && !obj.integrity) {
        const integrity = lookupSriHash(obj.href, assetsPrefix, hashes)
        if (integrity) {
          patched = { ...obj, integrity }
          if (patched.crossorigin === undefined || patched.crossorigin === null || patched.crossorigin === false) {
            patched.crossorigin = ''
          }
        }
      }
      if (nonce && obj.nonce === undefined) {
        patched = { ...(patched ?? obj), nonce }
      }
      return patched ?? item
    })
    ;(cloned ||= { ...record }).link = next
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
  const { useNonce, nonce, needsHashes } = state
  let nonceMetaEmitted = false

  head.use({
    key: 'nuxt:csp',
    hooks: {
      ...((useNonce && nonce) || enableSri
        ? {
            'ssr:streamChunk' () {
              const activeNonce = useNonce ? nonce : undefined
              for (const entry of head.entries.values()) {
                const raw = entry.input
                if (typeof raw === 'function') {
                  entry.input = (() => stampStreamInput((raw as () => unknown)(), activeNonce, enableSri, assetsPrefix, hashes)) as typeof entry.input
                } else {
                  const updated = stampStreamInput(raw, activeNonce, enableSri, assetsPrefix, hashes)
                  if (updated !== raw) {
                    entry.input = updated as typeof entry.input
                  }
                }
              }
            },
          }
        : {}),
      'ssr:render' ({ tags }) {
        if (useNonce && nonce && !nonceMetaEmitted) {
          nonceMetaEmitted = true
          const metaTag: HeadTag = {
            tag: 'meta',
            props: { property: 'csp-nonce', nonce },
            tagPosition: 'head',
            _p: -1,
          }
          const charsetIdx = tags.findIndex((t: HeadTag) => t.tag === 'meta' && 'charset' in t.props)
          tags.splice(charsetIdx >= 0 ? charsetIdx + 1 : 0, 0, metaTag)
        }
        for (const tag of tags) {
          if (tag.tag === 'script') {
            if (enableSri && tag.props.src && !tag.props.integrity) {
              const integrity = lookupSriHash(tag.props.src, assetsPrefix, hashes)
              if (integrity) {
                tag.props.integrity = integrity
                if (tag.props.crossorigin === undefined || tag.props.crossorigin === null || tag.props.crossorigin === false) {
                  tag.props.crossorigin = ''
                }
              }
            }
            if (useNonce && nonce && tag.props.nonce === undefined && isExecutableScriptType(tag.props.type)) {
              tag.props.nonce = nonce
            }
            if (needsHashes) {
              if (tag.props.src) {
                if (typeof tag.props.integrity === 'string') {
                  collectIntegrityTokens(tag.props.integrity, state.externalScriptHashes)
                }
              } else if (isExecutableScriptType(tag.props.type)) {
                const content = getRenderedTagContent(tag)
                if (content) {
                  state.inlineScripts.push(content)
                }
              }
            }
          } else if (tag.tag === 'style') {
            if (useNonce && nonce && tag.props.nonce === undefined) {
              tag.props.nonce = nonce
            }
            if (needsHashes) {
              const content = getRenderedTagContent(tag)
              if (content) {
                state.inlineStyles.push(content)
              }
            }
          } else if (tag.tag === 'link') {
            const linkEligible = isNonceableLinkTag(tag.props)
            if (enableSri && linkEligible && tag.props.href && !tag.props.integrity) {
              const integrity = lookupSriHash(tag.props.href, assetsPrefix, hashes)
              if (integrity) {
                tag.props.integrity = integrity
                if (tag.props.crossorigin === undefined || tag.props.crossorigin === null || tag.props.crossorigin === false) {
                  tag.props.crossorigin = ''
                }
              }
            }
            if (useNonce && nonce && linkEligible && tag.props.nonce === undefined) {
              tag.props.nonce = nonce
            }
            if (needsHashes && typeof tag.props.integrity === 'string') {
              const rel = typeof tag.props.rel === 'string' ? tag.props.rel.trim().toLowerCase() : ''
              const tokens = rel.split(/\s+/)
              const asAttr = typeof tag.props.as === 'string' ? tag.props.as.trim().toLowerCase() : ''
              if (tokens.includes('modulepreload') || (tokens.includes('preload') && asAttr === 'script')) {
                collectIntegrityTokens(tag.props.integrity, state.externalScriptHashes)
              }
            }
          }
        }
      },
    },
  })
}

function parseHttpOrigin (url: string | undefined): string | undefined {
  if (!url) { return undefined }
  try {
    const parsed = new URL(url)
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin
    }
  } catch {
    return undefined
  }
  return undefined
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
  const seen = new Set<string>()
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]!
    const spaceIdx = entry.indexOf(' ')
    const name = spaceIdx === -1 ? entry : entry.slice(0, spaceIdx)
    if (targets.has(name)) {
      seen.add(name)
      const tokens = entry.split(/\s+/).slice(1)
      if (name === 'script-src' && tokens.includes('\'strict-dynamic\'')) {
        continue
      }
      if (!tokens.includes(origin)) {
        parts[i] = `${entry} ${origin}`
      }
    }
  }
  if (targets.has('connect-src') && !seen.has('connect-src')) {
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
  const needsHashes = !useNonce && (
    (import.meta.prerender && Boolean(policy.metaTemplate || policy.hashHeaderTemplate))
    || (!import.meta.prerender && NUXT_CSP_RUNTIME_HASH && !!policy.hashHeaderTemplate)
  )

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
    const reqContext = event.context as { nuxt?: NuxtRequestState }
    ;(reqContext.nuxt ||= {})['~cspNonce'] = nonce
  }

  if (useNonce || needsHashes || NUXT_CSP_SRI) {
    const assetsPrefix = NUXT_CSP_SRI ? buildAssetsURL('') : ''
    attachCspHeadPlugin(ssrContext.head, state, assetsPrefix, NUXT_CSP_SRI ? sriHashes : {})
  }

  return state
}

function isNuxtWrittenHeader (headers: Headers, headerName: string, event?: Pick<RendererEvent, 'context'>): boolean {
  const written = (event?.context as { nuxt?: NuxtRequestState } | undefined)?.nuxt?.['~cspHeaderWritten']
  return !!written && written[0] === headerName && headers.get(headerName) === written[1]
}

function canWriteCspHeader (headers: Headers, headerName: string, event?: Pick<RendererEvent, 'context'>): boolean {
  if (!headers.has(headerName)) { return true }
  return isNuxtWrittenHeader(headers, headerName, event)
}

function recordCspHeaderWritten (event: Pick<RendererEvent, 'context'> | undefined, headerName: string, value: string): void {
  if (!event?.context) { return }
  const reqContext = event.context as { nuxt?: NuxtRequestState }
  ;(reqContext.nuxt ||= {})['~cspHeaderWritten'] = [headerName, value]
}

function setReportingEndpointsHeader (policy: CompiledCSPPolicy, headers: Headers): void {
  if (policy.reportingEndpoints && !headers.has('reporting-endpoints')) {
    headers.set('reporting-endpoints', policy.reportingEndpoints)
  }
}

export function applyCspHeader (state: CspRenderState | undefined, event: RendererEvent): void {
  if (!state || import.meta.prerender || state.skipHeader) { return }
  const { policy, nonce } = state
  if (!canWriteCspHeader(event.res.headers, policy.headerName, event)) { return }
  let value: string | undefined
  if (NUXT_CSP_NONCE && state.useNonce && nonce && policy.nonceParts) {
    value = policy.nonceParts.join(nonce)
  } else if (policy.staticHeader) {
    value = policy.staticHeader
  }
  if (value) {
    const finalValue = withRuntimeCdnOrigin(value, state.runtimeCdnUrl, policy)
    event.res.headers.set(policy.headerName, finalValue)
    recordCspHeaderWritten(event, policy.headerName, finalValue)
    setReportingEndpointsHeader(policy, event.res.headers)
  }
}

export async function finalizeCspBuffered (
  state: CspRenderState | undefined,
  event: RendererEvent,
  headTags: string,
): Promise<string> {
  if (!state) { return headTags }
  const { policy } = state

  if (NUXT_CSP_RUNTIME_HASH || import.meta.prerender) {
    if (state.needsHashes) {
      const [inlineScriptHashes, inlineStyleHashes] = await Promise.all([
        Promise.all(state.inlineScripts.map(code => computeContentHash(code, policy.hashAlgorithm, policy.hashPrefix))),
        Promise.all(state.inlineStyles.map(css => computeContentHash(css, policy.hashAlgorithm, policy.hashPrefix))),
      ])
      const scriptHashes = [...new Set([...inlineScriptHashes, ...state.externalScriptHashes])]
      const styleHashes = [...new Set(inlineStyleHashes)]

      if (import.meta.prerender) {
        const httpPolicy = policy.hashHeaderTemplate
          ? renderHashTemplate(policy.hashHeaderTemplate, scriptHashes, styleHashes)
          : policy.staticHeader
        if (httpPolicy) {
          const reqContext = event.context as { nuxt?: NuxtRequestState }
          const nuxtState = (reqContext.nuxt ||= {})
          nuxtState['~cspHeader'] = httpPolicy
          nuxtState['~cspHeaderName'] = policy.headerName
          if (policy.reportingEndpoints) {
            nuxtState['~cspReportingEndpoints'] = policy.reportingEndpoints
          }
        }
        if (NUXT_CSP_SSG_META && policy.ssgMeta && policy.metaTemplate) {
          const metaPolicy = renderHashTemplate(policy.metaTemplate, scriptHashes, styleHashes)
          return insertMetaCspTag(headTags, metaPolicy)
        }
        return headTags
      }

      if (!import.meta.prerender && NUXT_CSP_RUNTIME_HASH && !state.skipHeader && policy.hashHeaderTemplate && canWriteCspHeader(event.res.headers, policy.headerName, event)) {
        const value = withRuntimeCdnOrigin(renderHashTemplate(policy.hashHeaderTemplate, scriptHashes, styleHashes), state.runtimeCdnUrl, policy)
        event.res.headers.set(policy.headerName, value)
        recordCspHeaderWritten(event, policy.headerName, value)
        setReportingEndpointsHeader(policy, event.res.headers)
      }
      return headTags
    }
    if (import.meta.prerender && policy.staticHeader) {
      const reqContext = event.context as { nuxt?: NuxtRequestState }
      const nuxtState = (reqContext.nuxt ||= {})
      nuxtState['~cspHeader'] = policy.staticHeader
      nuxtState['~cspHeaderName'] = policy.headerName
      if (policy.reportingEndpoints) {
        nuxtState['~cspReportingEndpoints'] = policy.reportingEndpoints
      }
      return headTags
    }
  }

  applyCspHeader(state, event)
  return headTags
}

const STATIC_ERROR_STYLE_RE = /<style>([\s\S]*?)<\/style>/

export async function applyCspToStaticError (html: string, headers: Headers, event?: Pick<RendererEvent, 'url' | 'context'>, routeOptions?: RendererRouteRules): Promise<string> {
  const policy = resolveRouteCspPolicy(routeOptions)
  if (!policy || import.meta.prerender) {
    for (const name of ['content-security-policy', 'content-security-policy-report-only'] as const) {
      if (isNuxtWrittenHeader(headers, name, event)) {
        headers.delete(name)
      }
    }
    return html
  }
  if (!canWriteCspHeader(headers, policy.headerName, event)) {
    return html
  }
  if (NUXT_CSP_NONCE && policy.nonce && policy.nonceParts) {
    const nonce = generateCspNonce()
    const value = policy.nonceParts.join(nonce)
    headers.set(policy.headerName, value)
    recordCspHeaderWritten(event, policy.headerName, value)
    setReportingEndpointsHeader(policy, headers)
    return html.replace('<style>', `<style nonce="${nonce}">`)
  }
  if (NUXT_CSP_RUNTIME_HASH && policy.hashHeaderTemplate) {
    const styleContent = STATIC_ERROR_STYLE_RE.exec(html)?.[1]?.replace(/\r\n?/g, '\n')
    const styleHashes = styleContent
      ? [await computeContentHash(styleContent, policy.hashAlgorithm, policy.hashPrefix)]
      : []
    const value = renderHashTemplate(policy.hashHeaderTemplate, [], styleHashes)
    headers.set(policy.headerName, value)
    recordCspHeaderWritten(event, policy.headerName, value)
    setReportingEndpointsHeader(policy, headers)
    return html
  }
  if (policy.staticHeader) {
    headers.set(policy.headerName, policy.staticHeader)
    recordCspHeaderWritten(event, policy.headerName, policy.staticHeader)
    setReportingEndpointsHeader(policy, headers)
  }
  return html
}
