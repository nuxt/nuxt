import type { Nuxt } from '@nuxt/schema'

/** Wrap an SFC compiler so production builds reuse its parses until the build is done. */
export function cacheSfcParse<T> (nuxt: Nuxt, compiler: T): T {
  const original = compiler as { parse?: (source: string, options?: Record<string, unknown>) => unknown } | undefined
  if (nuxt.options.dev || !original?.parse) {
    return compiler
  }
  const parseCache = new Map<string, { templateParseOptions: unknown, customCompiler: unknown, result: unknown }>()
  nuxt.hook('build:done', () => { parseCache.clear() })
  return {
    ...original,
    parse (source: string, parseOptions?: Record<string, unknown>) {
      const filename = typeof parseOptions?.filename === 'string' ? parseOptions.filename : 'anonymous.vue'
      const sourceMap = parseOptions?.sourceMap === false ? 0 : 1
      const pad = parseOptions?.pad ?? false
      const ignoreEmpty = parseOptions?.ignoreEmpty ?? true
      const sourceRoot = typeof parseOptions?.sourceRoot === 'string' ? parseOptions.sourceRoot : ''
      const key = `${sourceMap}\0${pad}\0${ignoreEmpty ? 1 : 0}\0${sourceRoot}\0${filename}\0${source}`
      const cached = parseCache.get(key)
      if (cached && cached.templateParseOptions === parseOptions?.templateParseOptions && cached.customCompiler === parseOptions?.compiler) {
        return cached.result
      }
      const result = original.parse!(source, parseOptions)
      parseCache.set(key, {
        templateParseOptions: parseOptions?.templateParseOptions,
        customCompiler: parseOptions?.compiler,
        result,
      })
      return result
    },
  } as T
}
