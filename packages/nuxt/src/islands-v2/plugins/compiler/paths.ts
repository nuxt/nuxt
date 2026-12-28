import { parseNodeModulePath } from '@nuxt/kit/internal'
import { hash } from 'ohash'
import { isAbsolute, normalize, relative } from 'pathe'

const HASHED_CHUNK_REF_LENGTH = 10

/**
 * Return the readable chunk ref of a component file, the source path `hashChunkRef` hashes in production.
 * It is `/`-prefixed inside `root`, `<package>/<subpath>` inside `node_modules`, else relative to `root`.
 */
export function toChunkRef (filePath: string, root: string): string {
  const { name, subpath } = parseNodeModulePath(filePath)
  if (name && subpath) { return name + subpath.slice(1) }
  const rel = relative(root, normalize(filePath))
  return rel.startsWith('../') || isAbsolute(rel) ? rel : `/${rel}`
}

/**
 * Return the opaque chunk ref used in production, so the HTML and client bundle hide source paths.
 * It hashes the root-relative ref, so every build of the same project layout agrees on it.
 */
export function hashChunkRef (ref: string): string {
  return hash(ref).slice(0, HASHED_CHUNK_REF_LENGTH)
}
