import type { SerializableHead } from '@unhead/vue'
import { PROTOTYPE_KEYS } from './markers'

// A root-relative path, not protocol-relative (`//host`), without `\`, a query or a fragment.
const CHUNK_PATH_RE = /^\/(?!\/)[\w\-.~@:+%/]*$/
const CHUNK_PATH_DOT_SEGMENT_RE = /(?:^|\/)\.{1,2}(?:\/|$)/
const ENCODED_SEPARATOR_RE = /%(?:2e|2f|5c)/i
const REMOTE_LINK_ATTRS = ['rel', 'href', 'as', 'type', 'media', 'crossorigin', 'integrity', 'fetchpriority', 'hreflang', 'sizes', 'imagesrcset', 'imagesizes']
const REMOTE_STYLE_ATTRS = ['textContent', 'innerHTML', 'media']
const REMOTE_PRELOAD_TYPES: ReadonlySet<string> = new Set(['style', 'font', 'image'])

/**
 * Keep only the chunk paths of a remote island response that pass `isChunkPath`.
 */
export function readChunkPaths (chunks: unknown): Record<string, string> | undefined {
  if (!chunks || typeof chunks !== 'object') { return }
  return Object.fromEntries(Object.entries(chunks).filter(([ref, path]) => !PROTOTYPE_KEYS.has(ref) && isChunkPath(path)))
}

/**
 * Keep only the head entries of a remote island response that cannot run script or rewrite
 * the page: styles, and links that load a stylesheet or preload a style, font or image,
 * without event handlers.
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
 * Read a response body as text, or `undefined` as soon as it grows past `maxBytes`,
 * in which case the rest of the body is not read.
 */
export async function readBoundedText (body: ReadableStream<Uint8Array> | null | undefined, maxBytes: number): Promise<string | undefined> {
  if (!body) { return '' }
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let size = 0
  let text = ''
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      return
    }
    text += decoder.decode(chunk.value, { stream: true })
  }
  return text + decoder.decode()
}

/**
 * Whether a chunk path from a remote island response is root-relative, with no `//` prefix,
 * `.` or `..` segment, or encoded `.`, `/` or `\`. Otherwise a remote server could make
 * the host page import a script from outside the island's source URL.
 */
export function isChunkPath (value: unknown): value is string {
  return (
    typeof value === 'string' &&
    CHUNK_PATH_RE.test(value) &&
    !CHUNK_PATH_DOT_SEGMENT_RE.test(value) &&
    !ENCODED_SEPARATOR_RE.test(value)
  )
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
