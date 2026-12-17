import ignore from 'ignore'
import type { Nuxt } from '@nuxt/schema'
import { createIsIgnored, matchesIgnore, resolveGroupSyntax, resolveIgnorePatterns } from '../ignore.ts'

const DTS_RE = /\.d\.[cm]?ts$/
const DEFAULT_DTS_PATTERNS = new Set(resolveGroupSyntax('**/*.d.{cts,mts,ts}'))

/**
 * Whether an auto-import scan should skip `file`. Type declarations are in the default `ignore`
 * patterns, but their type exports can be auto-imported, so only the other patterns apply to them.
 */
export function createIsScanIgnored (nuxt: Nuxt): (file: string) => boolean {
  const isIgnored = createIsIgnored(nuxt)
  const dtsMatcher = ignore(nuxt.options.ignoreOptions).add(resolveIgnorePatterns().filter(p => !DEFAULT_DTS_PATTERNS.has(p)))
  return file => DTS_RE.test(file) ? matchesIgnore(nuxt, dtsMatcher, file) : isIgnored(file)
}

/** Marks the exports scanned from type declarations as types, as they have no runtime value to import. */
export function markDeclarationImportsAsTypes<T extends { from: string, type?: boolean }> (imports: T[]): T[] {
  for (const i of imports) {
    if (!i.type && DTS_RE.test(i.from)) {
      i.type = true
    }
  }
  return imports
}
