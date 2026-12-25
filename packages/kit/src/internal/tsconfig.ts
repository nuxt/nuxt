import { createDefu } from 'defu'

const ES_VERSION_LIB_RE = /^es(?:\d+|next)$/i

export const APP_ONLY_COMPILER_OPTIONS = ['lib', 'libReplacement', 'jsx', 'jsxImportSource', 'noUncheckedSideEffectImports', 'experimentalDecorators'] as const

export function isCompilerOptionsNamespace (namespace: string) {
  return namespace === 'compilerOptions' || namespace.endsWith('.compilerOptions')
}

/**
 * Merges TypeScript's `compilerOptions.lib`: a higher-priority ES version replaces lower-priority
 * ES versions, while the remaining lib entries are merged and deduplicated.
 */
export function mergeCompilerOptionsLib (higher: string[], lower: string[]) {
  const merged = dedupeLibs(higher)
  const higherHasEsVersion = higher.some(lib => ES_VERSION_LIB_RE.test(lib))
  const seen = new Set(merged.map(lib => lib.toLowerCase()))

  for (const lib of lower) {
    const normalized = lib.toLowerCase()
    if (seen.has(normalized) || (higherHasEsVersion && ES_VERSION_LIB_RE.test(lib))) {
      continue
    }
    seen.add(normalized)
    merged.push(lib)
  }

  return merged
}

/**
 * Merges config objects like `defu`, but applies {@link mergeCompilerOptionsLib} to
 * `compilerOptions.lib`.
 */
export const mergeTsConfig = createDefu((object, key, value, namespace) => {
  if (key === 'lib' && isCompilerOptionsNamespace(namespace) && Array.isArray(object[key]) && Array.isArray(value)) {
    object[key] = mergeCompilerOptionsLib(value, object[key]) as typeof object[typeof key]
    return true
  }
})

function dedupeLibs (libs: string[]) {
  const seen = new Set<string>()
  return libs.filter((lib) => {
    const normalized = lib.toLowerCase()
    if (seen.has(normalized)) {
      return false
    }
    seen.add(normalized)
    return true
  })
}
