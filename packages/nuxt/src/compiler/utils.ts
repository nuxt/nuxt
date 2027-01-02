import { isAbsolute, join, parse } from 'pathe'
import { resolveAlias } from '@nuxt/kit'
import { parseAndWalk, walk } from 'oxc-walker'
import { getStaticImports, parseStaticImports } from '../core/utils/static-imports.ts'
import type { ParsedStaticImport } from '../core/utils/static-imports.ts'
import type { ScanPlugin } from './types.ts'
import type { ParseResult } from 'rolldown/utils'

/**
 * Creates a context object for scan plugins scoped to a specific file being scanned.
 * All plugins scanning this file will share the same context instance.
 */
export function createScanPluginContext (code: string, filePath: string) {
  // create the context for sharing the parse result between plugins
  let parseResult: ParseResult | null = null
  let parsedStaticImports: ParsedStaticImport[] | null = null

  const pluginScanThisContext: ThisParameterType<ScanPlugin['scan']> = {
    walkParsed: (...args) => {
      if (parseResult) {
        const options: Parameters<typeof walk>[1] = typeof args[0] === 'function' ? { enter: args[0] } : args[0]
        walk(parseResult.program, options)
        return parseResult
      }

      // `oxc-walker` types this with `oxc-parser`, which may be a different oxc version than `rolldown`
      parseResult = parseAndWalk.call(null, code, filePath, args[0]) as ParseResult
      return parseResult
    },
    getParsedStaticImports: () => {
      if (parsedStaticImports) {
        return parsedStaticImports
      }

      parsedStaticImports = parseResult
        ? getStaticImports(code, parseResult.module.staticImports)
        : parseStaticImports(code, filePath)
      return parsedStaticImports
    },
  }
  return pluginScanThisContext
}

/**
 * Resolve an import specifier against `alias`, or relative to the directory of `importer`.
 */
// TODO: use async walker or create sync version of `resolvePath` from kit
export function resolveImportPath (path: string, alias: Record<string, string>, importer: string) {
  if (isAbsolute(path)) { return path }
  const resolved = resolveAlias(path, alias)
  return /^\.{1,2}(?:\/|$)/.test(resolved) ? join(parse(importer).dir, resolved) : resolved
}

export function matchWithStringOrRegex (value: string, matcher: string | RegExp) {
  if (typeof matcher === 'string') {
    return value === matcher
  } else if (matcher instanceof RegExp) {
    return matcher.test(value)
  }

  return false
}
