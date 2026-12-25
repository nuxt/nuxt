import { createDefu } from 'defu'

const ES_VERSION_LIB_RE = /^es(?:\d+|next)$/i

export const APP_ONLY_COMPILER_OPTIONS = ['lib', 'libReplacement', 'jsx', 'jsxImportSource', 'noUncheckedSideEffectImports', 'experimentalDecorators'] as const

/**
 * Merges config objects like `defu`, except that it recognises TypeScript's runtime `lib`
 * option: a user-supplied ES version replaces the default one instead of being appended after it.
 */
export const mergeTsConfig = createDefu((object, key, value, namespace) => {
  if (key === 'lib' && (namespace === 'compilerOptions' || namespace.endsWith('.compilerOptions')) && Array.isArray(object[key]) && Array.isArray(value)) {
    object[key] = mergeLibs(value, object[key]) as typeof object[typeof key]
    return true
  }
})

function mergeLibs (higher: string[], lower: string[]) {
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
