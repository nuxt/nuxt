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
const TAG_RE = /<!--(?:-?>|[\s\S]*?(?:--!?>|$))|<([a-z][^\s/>]*)/gi
const ATTR_RE = /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|((?!["'])[^\s>]*)))?/y
const TEXT_ELEMENT_RE = /^(?:script|style|title|textarea)$/
/** The `type` of a script that runs. Others are data blocks, whose contents must not be allowed to run elsewhere. */
const SCRIPT_TYPE_RE = /^(?:(?:application|text)\/(?:x-)?(?:ecma|java)script(?:;.*)?|module|importmap|speculationrules)?$/i

/** The elements of a document, with the content of those that only contain text. */
function* scanElements (html: string): Generator<{ name: string, attrs: Map<string, string>, content: string, end: number }> {
  const tagRe = new RegExp(TAG_RE)
  for (let tag = tagRe.exec(html); tag; tag = tagRe.exec(html)) {
    if (!tag[1]) { continue }
    const name = tag[1].toLowerCase()
    const attrs = new Map<string, string>()
    const attrRe = new RegExp(ATTR_RE)
    let end = attrRe.lastIndex = tagRe.lastIndex
    for (let attr = attrRe.exec(html); attr; attr = attrRe.exec(html)) {
      const key = attr[1]!.toLowerCase()
      if (!attrs.has(key)) { attrs.set(key, attr[2] ?? attr[3] ?? attr[4] ?? '') }
      end = attrRe.lastIndex
    }
    end = html.indexOf('>', end) + 1 || html.length
    const isText = TEXT_ELEMENT_RE.test(name)
    const endTag = isText ? new RegExp(`</${name}(?:[\\s/][^>]*)?>`, 'i').exec(html.slice(end)) : undefined
    yield { name, attrs, content: endTag ? html.slice(end, end + endTag.index) : '', end }
    // the rest of the document is the text of an element that is not closed
    if (isText && !endTag) { return }
    tagRe.lastIndex = endTag ? end + endTag.index + endTag[0].length : end
  }
}

function hashInlineTags (html: string, tag: 'script' | 'style'): string[] {
  return Array.from(scanElements(html))
    .filter(({ name, attrs, content }) => name === tag && content && (tag === 'style' || (!attrs.has('src') && SCRIPT_TYPE_RE.test((attrs.get('type') ?? '').trim()))))
    .map(({ content }) => `'sha256-${createHash('sha256').update(content.replace(/\r\n?/g, '\n')).digest('base64')}'`)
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
  const elements = Array.from(scanElements(html))
  const target = elements.find(({ name, attrs }) => name === 'meta' && (attrs.has('charset') || attrs.get('http-equiv')?.trim().toLowerCase() === 'content-type'))
    ?? elements.find(({ name }) => name === 'head')
  const index = target?.end ?? 0
  return `${html.slice(0, index)}<meta http-equiv="Content-Security-Policy" content="${policy}">${html.slice(index)}`
}
