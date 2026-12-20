import { createHash, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, normalize, resolve } from 'pathe'
import { withLeadingSlash, withoutTrailingSlash } from 'ufo'
import type { Plugin } from 'vite'
import { compileCspRendererConfig, extractStaticHtmlHashes } from '@nuxt/kit/internal'
import type { CompiledCspRendererConfig } from '@nuxt/kit/internal'
import type { CSPHashAlgorithm, CompiledHashTemplate, Nuxt } from '@nuxt/schema'

const SRI_ASSET_RE = /\.(?:[cm]?js|css)$/i
const CHARSET_META_RE = /<meta\s[^>]*\bcharset\s*=[^>]*>/i
const SRC_ATTR_RE = /(?:^|\s)src\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const HREF_ATTR_RE = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const REL_ATTR_RE = /(?:^|\s)rel\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const AS_ATTR_RE = /(?:^|\s)as\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const TYPE_ATTR_RE = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)')/i
const INTEGRITY_ATTR_RE = /(?:^|\s)integrity\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i
const CROSSORIGIN_ATTR_RE = /(?:^|\s)crossorigin(?:\s*=|[\s>/]|$)/i
const NONCE_ATTR_RE = /(?:^|\s)nonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi
const PROPERTY_CSP_NONCE_RE = /(?:^|\s)property\s*=\s*(?:"csp-nonce"|'csp-nonce')/i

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

export function getCompiledSpaCsp (nuxt: Nuxt): CompiledCspRendererConfig {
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

const SCHEME_RE = /^[a-z][a-z\d+.-]*:/i

function resolveAssetKey (url: string, basePrefix: string, cdnPrefix: string, docDir = ''): string {
  const clean = url.split(/[?#]/, 1)[0]!
  if (!clean.startsWith('/') && !SCHEME_RE.test(clean)) {
    const resolved = docDir && docDir !== '.' ? normalize(join(docDir, clean)) : normalize(clean)
    return resolved.replace(/^(?:\.\/|\/)+/, '')
  }
  let rel = clean
  if (cdnPrefix && rel.startsWith(cdnPrefix)) {
    rel = rel.slice(cdnPrefix.length)
  } else if (basePrefix && rel.startsWith(basePrefix)) {
    rel = rel.slice(basePrefix.length)
  }
  return rel.replace(/^(?:\.\/|\/)+/, '')
}

function collectIntegrityTokens (integrity: string, target: Set<string>): void {
  for (const token of integrity.trim().split(/\s+/)) {
    if (token) {
      target.add(`'${token}'`)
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
 * inside `<script>...</script>`, `<style>...</style>`, and HTML comments so tag-like text inside
 * inline scripts is never rewritten.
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

    const nameMatch = /^<(script|style|link|meta)(?=[\s>/])/i.exec(html.slice(lt, lt + 10))
    if (!nameMatch) {
      out += '<'
      pos = lt + 1
      continue
    }

    const tagName = nameMatch[1]!.toLowerCase() as 'script' | 'style' | 'link' | 'meta'
    const tagEnd = findTagEnd(html, lt + 1 + tagName.length)
    if (tagEnd === -1) {
      out += html.slice(lt)
      break
    }

    const fullTag = html.slice(lt, tagEnd + 1)
    const attrs = html.slice(lt + 1 + tagName.length, tagEnd)
    out += transform(tagName, fullTag, attrs)
    pos = tagEnd + 1

    if (tagName === 'script' || tagName === 'style') {
      const closeRe = tagName === 'script' ? /<\/script(?:[\s/][^>]*)?>/gi : /<\/style(?:[\s/][^>]*)?>/gi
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

  const basePrefix = withoutTrailingSlash(withLeadingSlash(nuxt.options.app.baseURL || '/'))
  const cdnPrefix = nuxt.options.app.cdnURL ? withoutTrailingSlash(nuxt.options.app.cdnURL) : ''
  const externalScriptHashes = new Set<string>()
  const hasHashes = csp.hasSri && Object.keys(sriHashes).length > 0

  let result = transformHtmlElements(html, (tagName, fullTag, attrs) => {
    if (tagName === 'script') {
      const existingIntegrity = INTEGRITY_ATTR_RE.exec(attrs)
      if (existingIntegrity) {
        collectIntegrityTokens(existingIntegrity[1] ?? existingIntegrity[2] ?? existingIntegrity[3] ?? '', externalScriptHashes)
        return fullTag
      }
      if (!hasHashes) { return fullTag }
      const srcMatch = SRC_ATTR_RE.exec(attrs)
      const src = srcMatch?.[1] ?? srcMatch?.[2]
      if (!src) { return fullTag }
      const cleanSrc = src.split(/[?#]/, 1)[0]!
      const hash = sriHashes[cleanSrc] ?? sriHashes[resolveAssetKey(src, basePrefix, cdnPrefix, docDir)]
      if (!hash) { return fullTag }
      externalScriptHashes.add(`'${hash}'`)
      const extra = ` integrity="${hash}"${CROSSORIGIN_ATTR_RE.test(attrs) ? '' : ' crossorigin'}`
      return `<script${attrs}${extra}>`
    }

    if (tagName === 'link') {
      const { eligible, isScript } = isEligibleLinkAttrs(attrs)
      if (!eligible) { return fullTag }
      const existingIntegrity = INTEGRITY_ATTR_RE.exec(attrs)
      if (existingIntegrity) {
        if (isScript) {
          collectIntegrityTokens(existingIntegrity[1] ?? existingIntegrity[2] ?? existingIntegrity[3] ?? '', externalScriptHashes)
        }
        return fullTag
      }
      if (!hasHashes) { return fullTag }
      const hrefMatch = HREF_ATTR_RE.exec(attrs)
      const href = hrefMatch?.[1] ?? hrefMatch?.[2]
      if (!href) { return fullTag }
      const cleanHref = href.split(/[?#]/, 1)[0]!
      const hash = sriHashes[cleanHref] ?? sriHashes[resolveAssetKey(href, basePrefix, cdnPrefix, docDir)]
      if (!hash) { return fullTag }
      if (isScript) {
        externalScriptHashes.add(`'${hash}'`)
      }
      const extra = ` integrity="${hash}"${CROSSORIGIN_ATTR_RE.test(attrs) ? '' : ' crossorigin'}`
      return `<link${attrs}${extra}>`
    }

    return fullTag
  })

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
      if (tagName === 'meta' && PROPERTY_CSP_NONCE_RE.test(attrs)) {
        return ''
      }
      if (tagName === 'script') {
        const typeMatch = TYPE_ATTR_RE.exec(attrs)
        const type = typeMatch?.[1] ?? typeMatch?.[2]
        if (!isExecutableScriptType(type)) { return fullTag }
        const cleanAttrs = attrs.replace(NONCE_ATTR_RE, '')
        return `<script${cleanAttrs} nonce="${nonce}">`
      }
      if (tagName === 'style') {
        const cleanAttrs = attrs.replace(NONCE_ATTR_RE, '')
        return `<style${cleanAttrs} nonce="${nonce}">`
      }
      if (tagName === 'link') {
        if (!isEligibleLinkAttrs(attrs).eligible) { return fullTag }
        const cleanAttrs = attrs.replace(NONCE_ATTR_RE, '')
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
      const htmlEntries = Object.values(bundle).filter(item => item.type === 'asset' && item.fileName.endsWith('.html'))
      if (!htmlEntries.length) { return }

      const sriHashes: Record<string, string> = {}
      for (const item of Object.values(bundle)) {
        if (!SRI_ASSET_RE.test(item.fileName)) { continue }
        const content = item.type === 'chunk' ? item.code : item.source
        sriHashes[item.fileName] = `${algorithm}-${createHash(algorithm).update(content).digest('base64')}`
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
