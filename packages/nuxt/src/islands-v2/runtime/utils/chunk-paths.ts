import { PROTOTYPE_KEYS } from './marker-nonces'

// A root-relative path, not protocol-relative (`//host`), without `\`, a query or a fragment.
const CHUNK_PATH_RE = /^\/(?!\/)[\w\-.~@:+%/ ()[\]$]*$/
const CHUNK_PATH_DOT_SEGMENT_RE = /(?:^|\/)\.{1,2}(?:\/|$)/
const ENCODED_SEPARATOR_RE = /%(?:2e|2f|5c)/i

export function isChunkPath (value: unknown): value is string {
  return (
    typeof value === 'string' &&
    CHUNK_PATH_RE.test(value) &&
    !CHUNK_PATH_DOT_SEGMENT_RE.test(value) &&
    !ENCODED_SEPARATOR_RE.test(value)
  )
}

/**
 * Keep only the chunk paths of a remote island response that pass `isChunkPath`.
 */
export function readChunkPaths (chunks: unknown): Record<string, string> | undefined {
  if (!chunks || typeof chunks !== 'object') { return }
  return Object.fromEntries(Object.entries(chunks).filter(([ref, path]) => !PROTOTYPE_KEYS.has(ref) && isChunkPath(path)))
}
