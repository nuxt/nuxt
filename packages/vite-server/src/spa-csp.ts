import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'pathe'
import { withLeadingSlash, withoutTrailingSlash } from 'ufo'
import type { Plugin } from 'vite'
import { compileCspRendererConfig, extractStaticHtmlHashes } from '@nuxt/kit/internal'
import type { CompiledCspRendererConfig } from '@nuxt/kit/internal'
import type { CSPHashAlgorithm, CompiledHashTemplate, Nuxt } from '@nuxt/schema'

const SRI_ASSET_RE = /\.(?:[cm]?js|css)$/i
const CHARSET_META_RE = /<meta\s[^>]*\bcharset\s*=[^>]*>/i
const SCRIPT_TAG_OPEN_RE = /<script(\s[^>]*)?>/gi
const LINK_TAG_RE = /<link(\s[^>]*)>/gi
const STYLE_TAG_OPEN_RE = /<style(\s[^>]*)?>/gi
const SRC_ATTR_RE = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const HREF_ATTR_RE = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const REL_ATTR_RE = /\brel\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const AS_ATTR_RE = /\bas\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const TYPE_ATTR_RE = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const INTEGRITY_ATTR_RE = /\bintegrity\s*=/i
const CROSSORIGIN_ATTR_RE = /\bcrossorigin(?:\s*=|[\s>/])/i
const NONCE_ATTR_RE = /\bnonce\s*=/i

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

const compiledSpaCspCache = new WeakMap<Nuxt, CompiledCspRendererConfig>()

function getCompiledSpaCsp (nuxt: Nuxt): CompiledCspRendererConfig {
  let compiled = compiledSpaCspCache.get(nuxt)
  if (!compiled) {
    compiled = compileCspRendererConfig(nuxt)
    compiledSpaCspCache.set(nuxt, compiled)
  }
  return compiled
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

function renderHashTemplate (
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

function insertMetaTag (html: string, tag: string): string {
  const match = CHARSET_META_RE.exec(html)
  if (match) {
    const idx = match.index + match[0].length
    return `${html.slice(0, idx)}${tag}${html.slice(idx)}`
  }
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(html)
  if (headMatch) {
    const idx = headMatch.index + headMatch[0].length
    return `${html.slice(0, idx)}${tag}${html.slice(idx)}`
  }
  return `${tag}${html}`
}

function isEligibleLinkAttrs (attrs: string): { eligible: boolean, isScript: boolean } {
  const relMatch = REL_ATTR_RE.exec(attrs)
  const rel = (relMatch?.[1] ?? relMatch?.[2] ?? '').trim().toLowerCase()
  if (!rel) { return { eligible: false, isScript: false } }
  const tokens = rel.split(/\s+/)
  if (tokens.includes('modulepreload')) {
    return { eligible: true, isScript: true }
  }
  if (tokens.includes('stylesheet')) {
    return { eligible: true, isScript: false }
  }
  if (tokens.includes('preload')) {
    const asMatch = AS_ATTR_RE.exec(attrs)
    const asAttr = (asMatch?.[1] ?? asMatch?.[2] ?? '').trim().toLowerCase()
    if (asAttr === 'script') { return { eligible: true, isScript: true } }
    if (asAttr === 'style') { return { eligible: true, isScript: false } }
  }
  return { eligible: false, isScript: false }
}

function resolveAssetKey (url: string, basePrefix: string, cdnPrefix: string): string {
  const clean = url.split(/[?#]/, 1)[0]!
  let rel = clean
  if (cdnPrefix && rel.startsWith(cdnPrefix)) {
    rel = rel.slice(cdnPrefix.length)
  } else if (basePrefix && rel.startsWith(basePrefix)) {
    rel = rel.slice(basePrefix.length)
  }
  return rel.replace(/^(?:\.\/|\/)+/, '')
}

export function applyStaticSpaCsp (
  html: string,
  nuxt: Nuxt,
  sriHashes: Record<string, string>,
): string {
  const csp = getCompiledSpaCsp(nuxt)
  const policy = csp.policy ?? csp.routePolicies?.true
  if (!csp.enabled || !policy) {
    return html
  }

  const basePrefix = withoutTrailingSlash(withLeadingSlash(nuxt.options.app.baseURL || '/'))
  const cdnPrefix = nuxt.options.app.cdnURL ? withoutTrailingSlash(nuxt.options.app.cdnURL) : ''
  const externalScriptHashes = new Set<string>()
  let result = html

  if (csp.hasSri && Object.keys(sriHashes).length > 0) {
    result = result.replace(SCRIPT_TAG_OPEN_RE, (full, attrs = '') => {
      const srcMatch = SRC_ATTR_RE.exec(attrs)
      const src = srcMatch?.[1] ?? srcMatch?.[2]
      if (!src || INTEGRITY_ATTR_RE.test(attrs)) { return full }
      const cleanSrc = src.split(/[?#]/, 1)[0]!
      const hash = sriHashes[cleanSrc] ?? sriHashes[resolveAssetKey(src, basePrefix, cdnPrefix)]
      if (!hash) { return full }
      externalScriptHashes.add(`'${hash}'`)
      const extra = ` integrity="${hash}"${CROSSORIGIN_ATTR_RE.test(attrs) ? '' : ' crossorigin'}`
      return `<script${attrs}${extra}>`
    })

    result = result.replace(LINK_TAG_RE, (full, attrs = '') => {
      const { eligible, isScript } = isEligibleLinkAttrs(attrs)
      if (!eligible || INTEGRITY_ATTR_RE.test(attrs)) { return full }
      const hrefMatch = HREF_ATTR_RE.exec(attrs)
      const href = hrefMatch?.[1] ?? hrefMatch?.[2]
      if (!href) { return full }
      const cleanHref = href.split(/[?#]/, 1)[0]!
      const hash = sriHashes[cleanHref] ?? sriHashes[resolveAssetKey(href, basePrefix, cdnPrefix)]
      if (!hash) { return full }
      if (isScript) {
        externalScriptHashes.add(`'${hash}'`)
      }
      const extra = ` integrity="${hash}"${CROSSORIGIN_ATTR_RE.test(attrs) ? '' : ' crossorigin'}`
      return `<link${attrs}${extra}>`
    })
  }

  if (policy.ssgMeta && policy.metaTemplate) {
    const hashAlgorithm: CSPHashAlgorithm = (nuxt.options.csp && nuxt.options.csp.hashAlgorithm) || 'sha256'
    const { scriptHashes: inlineScripts, styleHashes } = extractStaticHtmlHashes(result, hashAlgorithm)
    const allScriptHashes = [...new Set([...inlineScripts, ...externalScriptHashes])]
    const metaPolicy = renderHashTemplate(policy.metaTemplate, allScriptHashes, styleHashes)
    if (metaPolicy) {
      const escaped = metaPolicy.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
      result = insertMetaTag(result, `<meta http-equiv="Content-Security-Policy" content="${escaped}">`)
    }
  }

  return result
}

export function applyDevSpaCsp (
  html: string,
  nuxt: Nuxt,
  headers: Headers,
): { html: string, nonce?: string } {
  const csp = getCompiledSpaCsp(nuxt)
  const policy = csp.policy ?? csp.routePolicies?.true
  if (!csp.enabled || !policy) {
    return { html }
  }

  const setHeaders = (value: string) => {
    if (!headers.has(policy.headerName)) {
      headers.set(policy.headerName, value)
    }
    if (policy.reportingEndpoints && !headers.has('reporting-endpoints')) {
      headers.set('reporting-endpoints', policy.reportingEndpoints)
    }
  }

  if (policy.nonce && policy.nonceParts) {
    const nonce = randomBytes(16).toString('base64')
    let stamped = insertMetaTag(html, `<meta property="csp-nonce" nonce="${nonce}">`)
    stamped = stamped.replace(SCRIPT_TAG_OPEN_RE, (full, attrs = '') => {
      if (NONCE_ATTR_RE.test(attrs)) { return full }
      const typeMatch = TYPE_ATTR_RE.exec(attrs)
      const type = typeMatch?.[1] ?? typeMatch?.[2]
      if (!isExecutableScriptType(type)) { return full }
      return `<script${attrs} nonce="${nonce}">`
    })
    stamped = stamped.replace(STYLE_TAG_OPEN_RE, (full, attrs = '') =>
      NONCE_ATTR_RE.test(attrs) ? full : `<style${attrs} nonce="${nonce}">`)
    stamped = stamped.replace(LINK_TAG_RE, (full, attrs = '') => {
      if (NONCE_ATTR_RE.test(attrs) || !isEligibleLinkAttrs(attrs).eligible) { return full }
      return `<link${attrs} nonce="${nonce}">`
    })
    setHeaders(policy.nonceParts.join(nonce))
    return { html: stamped, nonce }
  }

  if (policy.staticHeader) {
    setHeaders(policy.staticHeader)
  } else if (policy.hashHeaderTemplate) {
    const hashAlgorithm: CSPHashAlgorithm = (nuxt.options.csp && nuxt.options.csp.hashAlgorithm) || 'sha256'
    const { scriptHashes, styleHashes } = extractStaticHtmlHashes(html, hashAlgorithm)
    setHeaders(renderHashTemplate(policy.hashHeaderTemplate, scriptHashes, styleHashes))
  }
  return { html }
}

export function SpaCspPlugin (nuxt: Nuxt, getPublicDir: () => string): Plugin {
  const algorithm: CSPHashAlgorithm = (nuxt.options.csp && nuxt.options.csp.sri)
    ? nuxt.options.csp.sri.algorithm
    : 'sha384'

  return {
    name: 'nuxt:vite-server:spa-csp',
    apply: 'build',
    applyToEnvironment: env => env.name === 'client',
    async writeBundle (_options, bundle) {
      const htmlEntry = Object.values(bundle).find(item => item.type === 'asset' && item.fileName.endsWith('.html'))
      if (!htmlEntry) { return }

      const sriHashes: Record<string, string> = {}
      for (const item of Object.values(bundle)) {
        if (!SRI_ASSET_RE.test(item.fileName)) { continue }
        const content = item.type === 'chunk' ? item.code : item.source
        sriHashes[item.fileName] = `${algorithm}-${createHash(algorithm).update(content).digest('base64')}`
      }

      await nuxt.callHook('csp:sriHashes', sriHashes)
      const htmlPath = resolve(getPublicDir(), htmlEntry.fileName)
      const current = await readFile(htmlPath, 'utf-8').catch(() => undefined)
      if (!current) { return }
      const updated = applyStaticSpaCsp(current, nuxt, sriHashes)
      if (updated !== current) {
        await writeFile(htmlPath, updated, 'utf-8')
      }
    },
  }
}
