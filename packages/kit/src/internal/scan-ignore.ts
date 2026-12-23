import ignore from 'ignore'
import { basename, dirname } from 'pathe'
import { camelCase } from 'scule'
import type { Nuxt } from '@nuxt/schema'
import { createIsIgnored, matchesIgnore, readNuxtIgnorePatterns, resolveGroupSyntax } from '../ignore.ts'

const DEFAULT_DECLARATION_IGNORE = '**/*.d.{cts,mts,ts}'
const DTS_RE = /\.d\.[cm]?ts$/
const RE_NAME_SEPARATOR = /[-_.]/

/**
 * `nuxt.options.ignore` with only the built-in declaration pattern removed, preserving any
 * explicit declaration ignore rules added by the user or modules.
 */
export function getScanIgnorePatterns (nuxt: Nuxt): string[] {
  const patterns = nuxt.options.ignore ?? []
  const defaultIndex = patterns.indexOf(DEFAULT_DECLARATION_IGNORE)
  return defaultIndex === -1
    ? patterns
    : patterns.filter((_, index) => index !== defaultIndex)
}

/**
 * Whether an auto-import scan or file watcher should skip `file`. Type declarations are in the
 * default `ignore` patterns, but their type exports can be auto-imported, so only the other
 * patterns apply to them.
 */
export function createIsScanIgnored (nuxt: Nuxt): (file: string) => boolean {
  const isIgnored = createIsIgnored(nuxt)
  let cachedIgnore: Nuxt['_ignore']
  let cachedDtsMatcher: Nuxt['_ignore']
  return (file) => {
    if (!DTS_RE.test(file)) {
      return isIgnored(file)
    }
    if (!nuxt._ignore) {
      isIgnored(file)
    }
    if (!cachedDtsMatcher || cachedIgnore !== nuxt._ignore) {
      cachedIgnore = nuxt._ignore
      cachedDtsMatcher = ignore(nuxt.options.ignoreOptions).add([
        ...getScanIgnorePatterns(nuxt).flatMap(s => resolveGroupSyntax(s)),
        ...readNuxtIgnorePatterns(nuxt),
      ])
    }
    return matchesIgnore(nuxt, cachedDtsMatcher, file)
  }
}

/** Whether `file` is a type declaration (`.d.ts`, `.d.mts` or `.d.cts`). */
export function isTypeDeclaration (file: string): boolean {
  return DTS_RE.test(file)
}

/**
 * Marks the exports scanned from type declarations as types, fixes default-export aliases that
 * retain a trailing `.d` segment, and drops declaration entries shadowed by runtime exports.
 */
export function markDeclarationImportsAsTypes<T extends { from: string, name?: string, as?: string, type?: boolean, declarationType?: string }> (imports: T[]): T[] {
  for (const i of imports) {
    if (!DTS_RE.test(i.from)) {
      continue
    }
    i.type ||= true
    if (i.name === 'default') {
      const base = i.from.replace(DTS_RE, '')
      let name = basename(base)
      if (name === 'index') {
        name = basename(dirname(base))
      }
      i.as = RE_NAME_SEPARATOR.test(name) ? camelCase(name) : name
    }
  }
  return imports.filter((i) => {
    if (!i.type || !DTS_RE.test(i.from)) {
      return true
    }
    if (i.declarationType === 'enum' || i.declarationType === 'const enum' || i.declarationType === 'class') {
      return !imports.some(e => e.as === i.as && e.name === i.name && e.type && e.declarationType === i.declarationType && !DTS_RE.test(e.from))
    }
    return !imports.some(e => e.as === i.as && e.name === i.name && !e.type)
  })
}
