import ignore from 'ignore'
import type { Nuxt } from '@nuxt/schema'
import { createIsIgnored, matchesIgnore, resolveIgnorePatterns } from '../ignore.ts'

// only `.d.ts`: the `#imports` barrel drops the extension, and `.d.mts` or `.d.cts` files can't be resolved without it
const DTS_RE = /\.d\.ts$/

/**
 * Whether an auto-import scan should skip `file`. Type declarations are in the default `ignore`
 * patterns, but their type exports can be auto-imported, so only the other patterns apply to them.
 */
export function createIsScanIgnored (nuxt: Nuxt): (file: string) => boolean {
  const isIgnored = createIsIgnored(nuxt)
  const patterns = resolveIgnorePatterns()
  // only the default pattern, which comes first: the same pattern set by the user still applies
  const defaultIndex = patterns.indexOf('**/*.d.ts')
  const dtsMatcher = ignore(nuxt.options.ignoreOptions).add(patterns.filter((_, index) => index !== defaultIndex))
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
