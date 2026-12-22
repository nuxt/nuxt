import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'pathe'
import { withTrailingSlash } from 'ufo'
import type { Plugin } from 'vite'
import { extractStaticHtmlHashes, isExecutableScriptType, isWithinDir, parseHtmlAttributes, resolveCspRendererConfig, resolveSriHashKey } from '@nuxt/kit/internal'
import type { CSPHashAlgorithm, CompiledCSPPolicy, Nuxt } from '@nuxt/schema'
import { collectIntegrityTokens, compileCspPolicy, renderHashTemplate } from 'nuxt/internal/renderer/csp-compiler'

const SRI_ASSET_RE = /\.(?:[cm]?js|css)$/i
const CHARSET_META_RE = /<meta\s[^>]*\bcharset\s*=[^>]*>/i
// also matches quoted values, so that text inside one is kept when `$1` replaces each match
const NONCE_ATTR_RE = /("[^"]*"|'[^']*')|\snonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi

interface CompiledSpaCsp {
  enabled: boolean
  hasSri: boolean
  policy?: CompiledCSPPolicy
}

const compiledSpaCspCache = new WeakMap<Nuxt, CompiledSpaCsp>()

export function getCompiledSpaCsp (nuxt: Nuxt): CompiledSpaCsp {
  let compiled = compiledSpaCspCache.get(nuxt)
  if (!compiled) {
    const { enabled, hasSri, input } = resolveCspRendererConfig(nuxt)
    compiled = { enabled, hasSri, policy: input?.global && compileCspPolicy(input.global, input.context) }
    compiledSpaCspCache.set(nuxt, compiled)
  }
  return compiled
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

function isEligibleLinkAttrs (attrs: Map<string, string>): { eligible: boolean, isScript: boolean } {
  const tokens = (attrs.get('rel') ?? '').toLowerCase().split(/[\t\n\f\r ]+/)
  if (tokens.includes('modulepreload')) {
    return { eligible: true, isScript: true }
  }
  if (tokens.includes('stylesheet')) {
    return { eligible: true, isScript: false }
  }
  if (tokens.includes('preload')) {
    const asAttr = (attrs.get('as') ?? '').trim().toLowerCase()
    if (asAttr === 'script') { return { eligible: true, isScript: true } }
    if (asAttr === 'style') { return { eligible: true, isScript: false } }
  }
  return { eligible: false, isScript: false }
}

const SCHEME_RE = /^[a-z][a-z\d+.-]*:/i

/** The digest for a URL in a document in `docDir`, preferring one registered for the URL itself. */
function lookupSriHash (nuxt: Nuxt, sriHashes: Record<string, string>, url: string, docDir = ''): string | undefined {
  const { baseURL, cdnURL } = nuxt.options.app
  const base = withTrailingSlash(join('/', baseURL || '/'))
  let clean = url.split(/[?#]/, 1)[0]!
  if (!clean.startsWith('/') && !SCHEME_RE.test(clean)) {
    clean = join(base, docDir, clean)
  }
  if (sriHashes[clean]) {
    return sriHashes[clean]
  }
  for (const prefix of [cdnURL && withTrailingSlash(cdnURL), base]) {
    if (prefix && isWithinDir(clean, prefix)) {
      return sriHashes[resolveSriHashKey(nuxt, clean.slice(prefix.length))]
    }
  }
}

/** Find the closing `>` of an opening tag starting at `start`, respecting quoted attribute values. */
function findTagEnd (html: string, start: number): number {
  let quote = 0
  for (let i = start; i < html.length; i++) {
    const c = html.charCodeAt(i)
    if (quote) {
      if (c === quote) { quote = 0 }
    } else if (c === 34 || c === 39) {
      quote = c
    } else if (c === 62) {
      return i
    }
  }
  return -1
}

/**
 * Transform `<script>`, `<style>`, `<link>`, and `<meta>` opening tags while skipping raw text
 * inside `<script>`, `<style>`, `<textarea>`, `<title>`, and HTML comments so tag-like text inside
 * them is never rewritten.
 */
function transformHtmlElements (
  html: string,
  transform: (tagName: 'script' | 'style' | 'link' | 'meta', fullTag: string, attrs: string) => string,
): string {
  let out = ''
  let pos = 0
  const len = html.length

  while (pos < len) {
    const lt = html.indexOf('<', pos)
    if (lt === -1) {
      out += html.slice(pos)
      break
    }
    out += html.slice(pos, lt)

    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4)
      const next = endComment === -1 ? len : endComment + 3
      out += html.slice(lt, next)
      pos = next
      continue
    }

    const nameMatch = /^<(script|style|link|meta|textarea|title)(?=[\s>/])/i.exec(html.slice(lt, lt + 10))
    if (!nameMatch) {
      out += '<'
      pos = lt + 1
      continue
    }

    const tagName = nameMatch[1]!.toLowerCase() as 'script' | 'style' | 'link' | 'meta' | 'textarea' | 'title'
    const tagEnd = findTagEnd(html, lt + 1 + tagName.length)
    if (tagEnd === -1) {
      out += html.slice(lt)
      break
    }

    const fullTag = html.slice(lt, tagEnd + 1)
    const attrs = html.slice(lt + 1 + tagName.length, tagEnd)
    out += tagName === 'textarea' || tagName === 'title' ? fullTag : transform(tagName, fullTag, attrs)
    pos = tagEnd + 1

    if (tagName !== 'link' && tagName !== 'meta') {
      const closeRe = new RegExp(`</${tagName}(?:[\\s/][^>]*)?>`, 'gi')
      closeRe.lastIndex = pos
      const closeMatch = closeRe.exec(html)
      if (!closeMatch) {
        out += html.slice(pos)
        break
      }
      const afterClose = closeMatch.index + closeMatch[0].length
      out += html.slice(pos, afterClose)
      pos = afterClose
    }
  }

  return out
}

export function applyStaticSpaCsp (
  html: string,
  nuxt: Nuxt,
  sriHashes: Record<string, string>,
  docDir = '',
): string {
  const csp = getCompiledSpaCsp(nuxt)
  const policy = csp.policy
  if (!csp.enabled || !policy) {
    return html
  }

  const externalScriptHashes = new Set<string>()
  const hasHashes = csp.hasSri && Object.keys(sriHashes).length > 0

  let result = transformHtmlElements(html, (tagName, fullTag, attrs) => {
    const parsed = parseHtmlAttributes(attrs)
    if (tagName === 'script') {
      if (parsed.has('integrity')) {
        collectIntegrityTokens(parsed.get('integrity'), externalScriptHashes)
        return fullTag
      }
      if (!hasHashes) { return fullTag }
      const src = parsed.get('src')
      if (!src) { return fullTag }
      const hash = lookupSriHash(nuxt, sriHashes, src, docDir)
      if (!hash) { return fullTag }
      collectIntegrityTokens(hash, externalScriptHashes)
      const extra = ` integrity="${hash}"${parsed.has('crossorigin') ? '' : ' crossorigin'}`
      return `<script${attrs}${extra}>`
    }

    if (tagName === 'link') {
      const { eligible, isScript } = isEligibleLinkAttrs(parsed)
      if (!eligible) { return fullTag }
      if (parsed.has('integrity')) {
        if (isScript) {
          collectIntegrityTokens(parsed.get('integrity'), externalScriptHashes)
        }
        return fullTag
      }
      if (!hasHashes) { return fullTag }
      const href = parsed.get('href')
      if (!href) { return fullTag }
      const hash = lookupSriHash(nuxt, sriHashes, href, docDir)
      if (!hash) { return fullTag }
      if (isScript) {
        collectIntegrityTokens(hash, externalScriptHashes)
      }
      const extra = ` integrity="${hash}"${parsed.has('crossorigin') ? '' : ' crossorigin'}`
      return `<link${attrs}${extra}>`
    }

    return fullTag
  })

  if (policy.ssgMeta && policy.metaTemplate) {
    const { scriptHashes: inlineScripts, styleHashes } = extractStaticHtmlHashes(result, policy.hashAlgorithm)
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
  const policy = csp.policy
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
    let stamped = transformHtmlElements(html, (tagName, fullTag, attrs) => {
      const parsed = parseHtmlAttributes(attrs)
      if (tagName === 'meta' && parsed.get('property') === 'csp-nonce') {
        return ''
      }
      if (tagName === 'script') {
        if (!isExecutableScriptType(parsed.get('type'))) { return fullTag }
        const cleanAttrs = attrs.replace(NONCE_ATTR_RE, '$1')
        return `<script${cleanAttrs} nonce="${nonce}">`
      }
      if (tagName === 'style') {
        const cleanAttrs = attrs.replace(NONCE_ATTR_RE, '$1')
        return `<style${cleanAttrs} nonce="${nonce}">`
      }
      if (tagName === 'link') {
        if (!isEligibleLinkAttrs(parsed).eligible) { return fullTag }
        const cleanAttrs = attrs.replace(NONCE_ATTR_RE, '$1')
        return `<link${cleanAttrs} nonce="${nonce}">`
      }
      return fullTag
    })
    stamped = insertMetaTag(stamped, `<meta property="csp-nonce" nonce="${nonce}">`)
    setHeaders(policy.nonceParts.join(nonce))
    return { html: stamped, nonce }
  }

  if (policy.staticHeader) {
    setHeaders(policy.staticHeader)
  } else if (policy.hashHeaderTemplate) {
    const { scriptHashes, styleHashes } = extractStaticHtmlHashes(html, policy.hashAlgorithm)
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
      const htmlEntries = Object.values(bundle).filter(item => item.type === 'asset' && item.fileName.endsWith('.html'))
      if (!htmlEntries.length) { return }

      const sriHashes: Record<string, string> = {}
      const { hasSri } = getCompiledSpaCsp(nuxt)
      for (const item of Object.values(bundle)) {
        if (!hasSri || !SRI_ASSET_RE.test(item.fileName)) { continue }
        const content = item.type === 'chunk' ? item.code : item.source
        sriHashes[resolveSriHashKey(nuxt, item.fileName)] = `${algorithm}-${createHash(algorithm).update(content).digest('base64')}`
      }

      await nuxt.callHook('csp:sriHashes', sriHashes)
      for (const htmlEntry of htmlEntries) {
        const htmlPath = resolve(getPublicDir(), htmlEntry.fileName)
        const current = await readFile(htmlPath, 'utf-8').catch(() => undefined)
        if (!current) { continue }
        const docDir = dirname(htmlEntry.fileName)
        const updated = applyStaticSpaCsp(current, nuxt, sriHashes, docDir === '.' ? '' : docDir)
        if (updated !== current) {
          await writeFile(htmlPath, updated, 'utf-8')
        }
      }
    },
  }
}
