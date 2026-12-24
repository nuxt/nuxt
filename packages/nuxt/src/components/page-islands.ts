import { hash } from 'ohash'
import { relative } from 'pathe'

/** Identifies a server page in island URLs, which cannot contain the characters of a route name. */
export function getPageIslandKey (rootDir: string, file: string): string {
  return hash(relative(rootDir, file))
}
