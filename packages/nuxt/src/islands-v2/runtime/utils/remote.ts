import type { SerializableHead } from '@unhead/vue'
import type { NuxtIslandResponse } from '#app/types'
import { createError } from '#app/composables/error'
import { PROTOTYPE_KEYS, readMarkerNonces } from './markers'

// A root-relative path, not protocol-relative (`//host`), without `\`, a query or a fragment.
const CHUNK_PATH_RE = /^\/(?!\/)[\w\-.~@:+%/]*$/
const CHUNK_PATH_DOT_SEGMENT_RE = /(?:^|\/)\.{1,2}(?:\/|$)/
const ENCODED_SEPARATOR_RE = /%(?:2e|2f|5c)/i
const REMOTE_LINK_ATTRS = ['rel', 'href', 'as', 'type', 'media', 'crossorigin', 'integrity', 'fetchpriority', 'hreflang', 'sizes', 'imagesrcset', 'imagesizes']
const REMOTE_STYLE_ATTRS = ['textContent', 'innerHTML', 'media']
const REMOTE_PRELOAD_TYPES: ReadonlySet<string> = /* @__PURE__ */ new Set(['style', 'font', 'image'])
const REMOTE_MAX_BYTES = 5 * 1024 * 1024
const REMOTE_MAX_HEAD_DEPTH = 32
const REMOTE_MAX_NONCES = 256
const REMOTE_MAX_NONCE_LENGTH = 64
const HEAD_CONTENT_KEYS: ReadonlySet<string> = /* @__PURE__ */ new Set(['textContent', 'innerHTML'])

/**
 * Read the response of a remote island fetch.
 * Refuse redirects, oversized or malformed bodies, and heads that cannot be rendered.
 * Only the island keys are kept, with the head filtered unless `trustHead` is set.
 */
export async function readRemoteResponse (r: Response, name: string, trustHead: boolean, signal?: AbortSignal): Promise<NuxtIslandResponse | undefined> {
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
    head: trustHead ? result.head : readRemoteHead(result.head),
  }
}

/**
 * Keep only the chunk paths of a remote island response that pass `isChunkPath`.
 */
export function readChunkPaths (chunks: unknown): Record<string, string> | undefined {
  if (!chunks || typeof chunks !== 'object') { return }
  return Object.fromEntries(Object.entries(chunks).filter(([ref, path]) => !PROTOTYPE_KEYS.has(ref) && isChunkPath(path)))
}

/**
 * Return a safe subset of the remote head containing only non-executable entries.
 * Those are styles, and links that load a stylesheet or preload a style, font or image.
 */
export function readRemoteHead (head: unknown): SerializableHead {
  const { link, style } = (head && typeof head === 'object' ? head : {}) as Record<string, unknown>
  const safe: { link?: Record<string, string | boolean>[], style?: Record<string, string | boolean>[] } = {}
  const links = toArray(link).map(entry => pickAttrs(entry, REMOTE_LINK_ATTRS)).filter(isRemoteLink)
  const styles = toArray(style)
    .map(entry => pickAttrs(typeof entry === 'string' ? { textContent: entry } : entry, REMOTE_STYLE_ATTRS))
    .filter(entry => typeof (entry.textContent ?? entry.innerHTML) === 'string')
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

export function isChunkPath (value: unknown): value is string {
  return (
    typeof value === 'string' &&
    CHUNK_PATH_RE.test(value) &&
    !CHUNK_PATH_DOT_SEGMENT_RE.test(value) &&
    !ENCODED_SEPARATOR_RE.test(value)
  )
}

function isRenderableHead (head: unknown): boolean {
  if (head === undefined) { return true }
  if (!head || typeof head !== 'object' || Array.isArray(head)) { return false }
  return Object.entries(head).every(([key, tags]) =>
    !PROTOTYPE_KEYS.has(key) && (Array.isArray(tags) ? tags : [tags]).every(tag => isRenderableTag(tag, REMOTE_MAX_HEAD_DEPTH)))
}

// unhead throws on an attribute array holding objects, such as `class: [{}]`.
function isRenderableTag (value: unknown, depth: number): boolean {
  if (!value || typeof value !== 'object') { return true }
  if (Array.isArray(value)) { return value.every(item => !item || typeof item !== 'object') }
  return depth > 0 && Object.entries(value).every(([key, child]) =>
    !PROTOTYPE_KEYS.has(key) && (HEAD_CONTENT_KEYS.has(key) ? isPlainJSON(child, depth - 1) : isRenderableTag(child, depth - 1)))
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
