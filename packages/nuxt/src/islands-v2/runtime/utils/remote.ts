import type { SerializableHead } from '@unhead/vue'
import { joinURL } from 'ufo'
import type { NuxtIslandResponse } from '#app/types'
import { createError } from '#app/composables/error'
import { normalizeRemoteSource } from '#app/components/island-shared'
import { PROTOTYPE_KEYS, readMarkerNonces } from './marker-nonces'
import { isChunkPath, readChunkPaths } from './chunk-paths'

export { isChunkPath, readChunkPaths }

const REMOTE_LINK_ATTRS = ['rel', 'href', 'as', 'type', 'media', 'crossorigin', 'integrity', 'fetchpriority', 'hreflang', 'sizes', 'imagesrcset', 'imagesizes']
const REMOTE_STYLE_ATTRS = ['textContent', 'innerHTML', 'media']
const REMOTE_PRELOAD_TYPES: ReadonlySet<string> = /* @__PURE__ */ new Set(['style', 'font', 'image'])
const REMOTE_MAX_BYTES = 5 * 1024 * 1024
const REMOTE_MAX_HEAD_DEPTH = 32
const REMOTE_MAX_NONCES = 256
const REMOTE_MAX_NONCE_LENGTH = 64
const HEAD_CONTENT_KEYS: ReadonlySet<string> = /* @__PURE__ */ new Set(['textContent', 'innerHTML'])
const PRIMITIVE_CONVERSION_KEYS: ReadonlySet<string> = /* @__PURE__ */ new Set(['toString', 'valueOf'])
const URL_SCHEME_RE = /^[a-z][a-z\d+\-.]*:/i
const TRAILING_SLASHES_RE = /\/+$/

/**
 * Read the response of a remote island fetch.
 * Refuse redirects, oversized or malformed bodies, and heads that cannot be rendered.
 * Only the island keys are kept, with the head filtered unless `trustHead` is set.
 */
export async function readRemoteResponse (r: Response, name: string, trustHead: boolean, signal?: AbortSignal, source?: string): Promise<NuxtIslandResponse | undefined> {
  const refuse = (reason: string) => {
    r.body?.cancel().catch(() => {})
    return createError({ status: 502, statusText: `Remote island ${name} ${reason}` })
  }
  // In a browser a refused redirect is an opaque response with status 0.
  if (r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400)) {
    throw refuse('was refused: its response redirects')
  }
  if (!r.ok) {
    r.body?.cancel().catch(() => {})
    return
  }
  const text = Number(r.headers.get('content-length')) > REMOTE_MAX_BYTES ? undefined : await readBoundedText(r.body, REMOTE_MAX_BYTES, signal)
  if (text === undefined) {
    throw refuse(`was refused: its response is larger than ${REMOTE_MAX_BYTES} bytes`)
  }
  let result
  try {
    result = JSON.parse(text)
  } catch {
    throw refuse('was refused: its response is not JSON')
  }
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw refuse('was refused: its response is not a JSON object')
  }
  if (typeof result.html !== 'string') {
    throw refuse('was refused: its response is not an island response')
  }
  // The payload serializer and the head renderer run outside the island's error handling.
  // A head that either would fail on must fail the island here, not the whole page.
  if (trustHead && !isRenderableHead(result.head)) {
    throw refuse('was refused: its head cannot be rendered')
  }
  // Other keys would reach the payload, where `__nuxt_island` would override the host's entry.
  const markerNonces = readMarkerNonces(result, false)
  const ownNonces = markerNonces ? [markerNonces.nonce, ...markerNonces.nonces ?? []] : []
  const keepNonces = ownNonces.length <= REMOTE_MAX_NONCES && ownNonces.every(nonce => nonce.length <= REMOTE_MAX_NONCE_LENGTH)
  return {
    html: result.html,
    ...keepNonces ? markerNonces : {},
    chunks: readChunkPaths(result.chunks),
    head: trustHead ? result.head : readRemoteHead(result.head, source),
  }
}

/**
 * Return a safe subset of the remote head containing only non-executable entries.
 * Those are styles (as `textContent`), and links that load a stylesheet or preload a style, font or image.
 * Relative `href` values are resolved against `source` when provided.
 */
export function readRemoteHead (head: unknown, source?: string): SerializableHead {
  const { link, style } = (head && typeof head === 'object' ? head : {}) as Record<string, unknown>
  const normalizedSource = normalizeRemoteSource(source)
  const safe: { link?: Record<string, string | boolean>[], style?: Record<string, string | boolean>[] } = {}
  const links: Record<string, string | boolean>[] = []
  for (const entry of toArray(link)) {
    const picked = pickAttrs(entry, REMOTE_LINK_ATTRS)
    if (!isRemoteLink(picked)) { continue }
    const href = sanitizeRemoteHref(picked.href as string, normalizedSource)
    if (!href) { continue }
    picked.href = href
    links.push(picked)
  }
  const styles: Record<string, string | boolean>[] = []
  for (const entry of toArray(style)) {
    const picked = pickAttrs(typeof entry === 'string' ? { textContent: entry } : entry, REMOTE_STYLE_ATTRS)
    const css = typeof picked.textContent === 'string' ? picked.textContent : typeof picked.innerHTML === 'string' ? picked.innerHTML : undefined
    if (css === undefined) { continue }
    const normalized: Record<string, string | boolean> = { textContent: css }
    if (picked.media !== undefined) { normalized.media = picked.media }
    styles.push(normalized)
  }
  if (links.length) { safe.link = links }
  if (styles.length) { safe.style = styles }
  return safe as SerializableHead
}

/**
 * Read a response body as text, or `undefined` as soon as it grows past `maxBytes`.
 * The rest of the body is then not read.
 */
export async function readBoundedText (body: ReadableStream<Uint8Array> | null | undefined, maxBytes: number, signal?: AbortSignal): Promise<string | undefined> {
  if (signal?.aborted) {
    body?.cancel(signal.reason).catch(() => {})
    throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
  }
  if (!body) { return '' }
  const reader = body.getReader()
  const onAbort = () => { reader.cancel(signal?.reason).catch(() => {}) }
  signal?.addEventListener('abort', onAbort, { once: true })
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      size += chunk.value.byteLength
      if (size > maxBytes) {
        await reader.cancel()
        return
      }
      text += decoder.decode(chunk.value, { stream: true })
    }
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException('The operation was aborted.', 'AbortError')
    }
    return text + decoder.decode()
  } finally {
    signal?.removeEventListener('abort', onAbort)
    reader.releaseLock()
  }
}

function isRenderableHead (head: unknown): boolean {
  if (head === undefined) { return true }
  if (!head || typeof head !== 'object' || Array.isArray(head)) { return false }
  return Object.entries(head).every(([key, tags]) =>
    !PROTOTYPE_KEYS.has(key) && (Array.isArray(tags) ? tags : [tags]).every(tag => isRenderableTag(tag, REMOTE_MAX_HEAD_DEPTH)))
}

// unhead throws on an attribute array holding objects, such as `class: [{}]`,
// and on an object it cannot convert to a string, such as `{ toString: 1 }`.
function isRenderableTag (value: unknown, depth: number): boolean {
  if (!value || typeof value !== 'object') { return true }
  if (Array.isArray(value)) { return value.every(item => !item || typeof item !== 'object') }
  return depth > 0 && Object.entries(value).every(([key, child]) =>
    !PROTOTYPE_KEYS.has(key) && !PRIMITIVE_CONVERSION_KEYS.has(key) && (HEAD_CONTENT_KEYS.has(key) ? isPlainJSON(child, depth - 1) : isRenderableTag(child, depth - 1)))
}

// The payload serializer refuses `__proto__` keys and overflows the stack on deep nesting.
function isPlainJSON (value: unknown, depth: number): boolean {
  if (!value || typeof value !== 'object') { return true }
  return depth > 0 && Object.entries(value).every(([key, child]) => !PROTOTYPE_KEYS.has(key) && isPlainJSON(child, depth - 1))
}

function toArray (value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function pickAttrs (entry: unknown, names: string[]): Record<string, string | boolean> {
  const attrs: Record<string, string | boolean> = {}
  if (!entry || typeof entry !== 'object') { return attrs }
  for (const name of names) {
    const value = Object.hasOwn(entry, name) ? (entry as Record<string, unknown>)[name] : undefined
    if (typeof value === 'string' || typeof value === 'boolean') { attrs[name] = value }
  }
  return attrs
}

function isRemoteLink (link: Record<string, string | boolean>): boolean {
  const rel = typeof link.rel === 'string' ? link.rel.trim().toLowerCase() : ''
  if (typeof link.href !== 'string') { return false }
  if (rel === 'stylesheet') { return true }
  return (rel === 'preload' || rel === 'prefetch') && typeof link.as === 'string' && REMOTE_PRELOAD_TYPES.has(link.as.toLowerCase())
}

function sanitizeRemoteHref (raw: string, source: string | undefined): string | undefined {
  const href = raw.trim()
  if (!href || href.startsWith('//') || href.includes('\\')) { return }
  if (URL_SCHEME_RE.test(href)) {
    try {
      const parsed = new URL(href)
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? href : undefined
    } catch {
      return
    }
  }
  if (!source) { return href }
  if (href.startsWith('/')) {
    // The remote app's own asset URLs already start with its base path, which `source` ends with.
    const { origin, pathname } = new URL(source)
    const base = pathname.replace(TRAILING_SLASHES_RE, '')
    return base && (href === base || href.startsWith(`${base}/`)) ? origin + href : joinURL(source, href)
  }
  try {
    const resolved = new URL(href, `${source}/`)
    return resolved.protocol === 'http:' || resolved.protocol === 'https:' ? resolved.href : undefined
  } catch {
    return
  }
}
