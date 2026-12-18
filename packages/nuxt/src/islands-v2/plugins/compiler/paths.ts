import { parseNodeModulePath } from '@nuxt/kit/internal'
import { hash } from 'ohash'
import { isAbsolute, normalize, relative } from 'pathe'

const HASHED_CHUNK_REF_LENGTH = 10

/**
 * Readable chunk ref of a component file, the source path that `hashChunkRef` hashes in production:
 * a `/`-prefixed path inside `root`, `<package>/<subpath>` inside `node_modules`, else relative to `root`.
 */
export function toChunkRef (filePath: string, root: string): string {
  const { name, subpath } = parseNodeModulePath(filePath)
  if (name && subpath) { return name + subpath.slice(1) }
  const rel = relative(root, normalize(filePath))
  return rel.startsWith('../') || isAbsolute(rel) ? rel : `/${rel}`
}

/**
 * Opaque chunk ref used in production, so the HTML and the client bundle do not disclose source paths.
 * It hashes the root-relative ref, so every build of the same project layout agrees on it.
 */
export function hashChunkRef (ref: string): string {
  return hash(ref).slice(0, HASHED_CHUNK_REF_LENGTH)
}
