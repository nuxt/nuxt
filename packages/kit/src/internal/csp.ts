import { createHash } from 'node:crypto'
import type { CSPDirective, CompiledCSP, Nuxt } from '@nuxt/schema'

import { buildDiagnostics } from '../diagnostics/build.ts'

/** Stand for the nonce or hashes of a response in a compiled policy. */
const PLACEHOLDERS = { script: '\'nuxt-script\'', style: '\'nuxt-style\'' }
const META_UNSUPPORTED = ['frame-ancestors', 'report-uri', 'sandbox']
// `;` ends a directive and `,` starts another policy
const UNSAFE_SOURCE_RE = /[^\x21-\x7E]|[;,]/
/** Keywords, which match in any case, unlike the value of a nonce or hash. */
const KEYWORD_RE = /^'(?!nonce-)[a-z-]+'$/i
/** Sources that `'strict-dynamic'` turns off, which allow any script. */
const BROAD_SOURCE_RE = /^(?:'unsafe-inline'|[a-z][a-z\d+.-]*:|(?:[a-z][a-z\d+.-]*:\/\/)?\*(?:[:/].*)?)$/i
/** The hash of an empty string: unhead empties a `<style>` before it removes it. */
const EMPTY_HASH = '\'sha256-47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=\''
/** A comment, an element that only contains text, or another opening tag. Only a quote after `=` starts a quoted value. */
const HTML_RE = /<!--[\s\S]*?-->|<(script|style|title|textarea)((?:[\s/](?:[^>=]|=\s*(?:"[^"]*"|'[^']*'|(?!["'\s])))*)?)>([\s\S]*?)<\/\1(?:[\s/][^>]*)?>|<([a-z][^\s/>]*)((?:[\s/](?:[^>=]|=\s*(?:"[^"]*"|'[^']*'|(?!["'\s])))*)?)>/gi
/** Attributes of a `<meta>` that declares the encoding, skipping what is inside quoted values. */
const CHARSET_RE = /^(?:[^>=]|=\s*(?:"[^"]*"|'[^']*'|(?!["'\s])))*?\s(?:charset\s*=|http-equiv\s*=\s*["']?content-type)/i
/** Attributes that include `src`, skipping what is inside quoted values. */
const SRC_RE = /^(?:[^>=]|=\s*(?:"[^"]*"|'[^']*'|(?!["'\s])))*?\ssrc\s*=/i
/** Attributes with a `type` that makes a script a data block, which must not be allowed to run elsewhere. */
const DATA_TYPE_RE = /^(?:[^>=]|=\s*(?:"[^"]*"|'[^']*'|(?!["'\s])))*?\stype\s*=\s*(?:["']\s*)?(?!["'\s]|(?:(?:application|text)\/(?:x-)?(?:ecma|java)script|module|importmap|speculationrules)(?:["'\s;]|$))/i

function hashInlineTags (html: string, tag: 'script' | 'style'): string[] {
  return Array.from(html.matchAll(HTML_RE))
    .filter(([, name, attrs, content]) => name?.toLowerCase() === tag && content && (tag === 'style' || (!SRC_RE.test(attrs!) && !DATA_TYPE_RE.test(attrs!))))
    .map(([, , , content]) => `'sha256-${createHash('sha256').update(content!.replace(/\r\n?/g, '\n')).digest('base64')}'`)
}

function httpOrigin (url: string | undefined): string | undefined {
  return url && /^https?:/i.test(url) && URL.canParse(url) ? new URL(url).origin : undefined
}

function serialize (directives: Map<string, string[]>): string {
  return Array.from(directives, ([name, sources]) => [name, ...sources].join(' ')).join('; ')
}

/**
 * Compile `csp` into the policies a server sends, or `undefined` when it is disabled.
 * @internal
 */
export function compileCsp (nuxt: Nuxt, spaTemplate = ''): CompiledCSP | undefined {
  const { app, builder, csp, dev, devServer } = nuxt.options
  if (!csp) { return }

  const directives = new Map<string, string[]>()
  for (const [name, value] of Object.entries(csp.directives) as Array<[CSPDirective, string[] | boolean | undefined]>) {
    if (!value || (name === 'upgrade-insecure-requests' && dev && !devServer.https)) { continue }
    const sources = (value === true ? [] : value).filter((source) => {
      const isSafe = typeof source === 'string' && !!source && !UNSAFE_SOURCE_RE.test(source)
      if (!isSafe) { buildDiagnostics.NUXT_B1043({ directive: name, value: String(source) }) }
      return isSafe
    })
    if (value !== true) { csp.directives[name] = sources }
    if (!sources.length && name.includes('-src')) { sources.push('\'none\'') }
    const normalized = [...new Set(sources.map(source => KEYWORD_RE.test(source) ? source.toLowerCase() : source))]
    // browsers ignore `'none'` in a list with other sources, such as one merged from two layers
    directives.set(name, normalized.length > 1 ? normalized.filter(source => source !== '\'none\'') : normalized)
  }

  const allow = (name: string, ...sources: string[]) => {
    if (csp.directives[name as CSPDirective] === false) { return }
    const current = directives.get(name) ?? directives.get('default-src')
    if (current && !current.includes('\'none\'')) {
      directives.set(name, [...new Set([...current, ...sources])])
    }
  }
  const cdnOrigin = httpOrigin(app.cdnURL)
  if (cdnOrigin) {
    for (const name of ['style-src', 'img-src', 'font-src', 'connect-src']) { allow(name, cdnOrigin) }
  }
  const targets = {
    script: directives.has('script-src-elem') ? 'script-src-elem' : 'script-src',
    style: directives.has('style-src-elem') ? 'style-src-elem' : 'style-src',
  }
  if (dev) {
    allow('connect-src', 'ws:', 'wss:')
    // the default devtool of the other builders runs every module through `eval()`
    if (builder !== '@nuxt/vite-builder') { allow('script-src', '\'unsafe-eval\'') }
  }

  const withNonce = new Map(directives)
  for (const tag of ['script', 'style'] as const) {
    const sources = directives.get(targets[tag])
    const isStrict = sources?.includes('\'strict-dynamic\'')
    if (!sources || sources.includes('\'none\'')) { continue }
    // a nonce allows the scripts on the CDN, but hashes do not
    const withCdn = cdnOrigin && tag === 'script' ? [...new Set([...sources, cdnOrigin])] : sources
    if (sources.includes('\'unsafe-inline\'') && !isStrict) {
      directives.set(targets[tag], withCdn)
      withNonce.set(targets[tag], withCdn)
      continue
    }
    const inline = [...hashInlineTags(spaTemplate, tag), PLACEHOLDERS[tag]]
    withNonce.set(targets[tag], [...sources, ...inline])
    if (dev && tag === 'style') {
      // builders add styles in development, which only a nonce could allow
      directives.set(targets[tag], [...sources, '\'unsafe-inline\''])
      continue
    }
    // trust from `'strict-dynamic'` does not reach the static imports of a module allowed by its hash
    const hosts = isStrict ? ['\'self\'', ...withCdn.filter(source => source !== '\'strict-dynamic\'' && !BROAD_SOURCE_RE.test(source))] : withCdn
    directives.set(targets[tag], [...hosts, ...tag === 'style' ? [EMPTY_HASH] : [], ...inline])
  }
  const hash = serialize(directives)
  for (const name of META_UNSUPPORTED) { directives.delete(name) }

  return {
    headerName: csp.reportOnly ? 'content-security-policy-report-only' : 'content-security-policy',
    nonce: csp.nonce ? serialize(withNonce) : undefined,
    hash,
    meta: csp.reportOnly ? undefined : serialize(directives).replaceAll('&', '&amp;').replaceAll('"', '&quot;'),
  }
}

/**
 * The policies for a static HTML document, with the hashes of its inline tags.
 * @internal
 */
export function getStaticCsp (html: string, nuxt: Nuxt): CompiledCSP | undefined {
  const csp = compileCsp(nuxt)
  if (!csp) { return }
  const fill = (policy: string) => (['script', 'style'] as const).reduce((policy, tag) => policy.replace(PLACEHOLDERS[tag], hashInlineTags(html, tag).join(' ')), policy)
  return { ...csp, hash: fill(csp.hash), meta: csp.meta && fill(csp.meta) }
}

/**
 * Add the policy to a static HTML document as a `<meta>` tag.
 * @internal
 */
export function insertStaticCsp (html: string, nuxt: Nuxt): string {
  const policy = getStaticCsp(html, nuxt)?.meta
  if (!policy) { return html }
  const tags = Array.from(html.matchAll(HTML_RE))
  const target = tags.find(([, , , , name, attrs]) => name?.toLowerCase() === 'meta' && CHARSET_RE.test(attrs!)) ?? tags.find(([, , , , name]) => name?.toLowerCase() === 'head')
  const index = target ? target.index + target[0].length : 0
  return `${html.slice(0, index)}<meta http-equiv="Content-Security-Policy" content="${policy}">${html.slice(index)}`
}
