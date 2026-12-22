import { realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { minifySync, parseSync as rolldownParseSync, transformSync } from 'rolldown/utils'
import type { MinifyResult, ParseResult, ParserOptions, TransformOptions, TransformResult } from 'rolldown/utils'
import { ScopeTracker, walk } from 'oxc-walker'

const LANG_RE = /\.(?:c|m)?(jsx?|tsx?)$/

type RawParseSync = (filename: string, code: string, options?: ParserOptions & { experimentalRawTransfer?: boolean }) => ParseResult

let fastParseSync: RawParseSync | undefined
let fastParseChecked = false

function getFastParseSync (): RawParseSync | undefined {
  if (!fastParseChecked) {
    fastParseChecked = true
    try {
      const walkerPath = realpathSync(fileURLToPath(import.meta.resolve('oxc-walker')))
      const oxc = createRequire(walkerPath)('oxc-parser') as {
        parseSync?: RawParseSync
        rawTransferSupported?: () => boolean
      }
      if (oxc.parseSync && oxc.rawTransferSupported?.()) {
        fastParseSync = oxc.parseSync
      }
    } catch {
      // `oxc-parser` is optional, fall back to `rolldown/utils`
    }
  }
  return fastParseSync
}

interface CachedParseWithScope {
  result: ParseResult
  scopeTracker: ScopeTracker
}

const PARSE_CACHE_SIZE = 512
const parseResultCache = new Map<string, ParseResult>()
const parseScopeCache = new Map<string, CachedParseWithScope>()

export function clearParseCache () {
  parseResultCache.clear()
  parseScopeCache.clear()
}

/**
 * Parse a module, inferring the language from `filename`.
 *
 * `code` may be a `<script>` block extracted from an SFC, in which case `filename` still ends in
 * `.vue`; TypeScript is assumed for any extension no language can be inferred from.
 */
export function parseModule (code: string, filename: string, options?: ParserOptions): ParseResult {
  const cleanFilename = filename.replace(/\?.*$/, '')
  const lang = options?.lang ?? (LANG_RE.exec(cleanFilename)?.[1] as ParserOptions['lang']) ?? 'ts'
  const hasExtraOptions = options !== undefined && Object.keys(options).some(k => k !== 'lang')
  const key = hasExtraOptions ? undefined : `${lang}\0${code}`
  if (key !== undefined) {
    const cached = parseResultCache.get(key)
    if (cached) {
      return cached
    }
  }
  let result: ParseResult | undefined
  const rawParse = getFastParseSync()
  if (rawParse) {
    try {
      result = rawParse(cleanFilename, code, { sourceType: 'module', lang, ...options, experimentalRawTransfer: true })
    } catch (error) {
      if (!(error instanceof RangeError)) { throw error }
      fastParseSync = undefined
    }
  }
  result ??= rolldownParseSync(cleanFilename, code, { sourceType: 'module', lang, ...options })
  if (key !== undefined) {
    if (parseResultCache.size >= PARSE_CACHE_SIZE) {
      parseResultCache.delete(parseResultCache.keys().next().value!)
    }
    parseResultCache.set(key, result)
  }
  return result
}

/**
 * Parse a module and build a frozen `ScopeTracker`, reusing the result across consecutive
 * transforms that receive the same unmodified source.
 */
export function parseWithScope (code: string, filename: string, options?: ParserOptions, preParsed?: ParseResult): CachedParseWithScope {
  const cleanFilename = filename.replace(/\?.*$/, '')
  const lang = options?.lang ?? (LANG_RE.exec(cleanFilename)?.[1] as ParserOptions['lang']) ?? 'ts'
  const key = options ? undefined : `${lang}\0${code}`
  if (key !== undefined) {
    const cached = parseScopeCache.get(key)
    if (cached) {
      return cached
    }
  }
  const result = preParsed ?? parseModule(code, cleanFilename, options)
  const scopeTracker = new ScopeTracker({ preserveExitedScopes: true })
  walk(result.program, { scopeTracker })
  scopeTracker.freeze()
  const entry = { result, scopeTracker }
  if (key !== undefined) {
    if (parseScopeCache.size >= PARSE_CACHE_SIZE) {
      parseScopeCache.delete(parseScopeCache.keys().next().value!)
    }
    parseScopeCache.set(key, entry)
  }
  return entry
}

export function transformAndMinify (input: string, options?: TransformOptions): TransformResult | MinifyResult {
  const transformResult = transformSync('', input, { tsconfig: false, ...options })
  const minifyResult = minifySync('', transformResult.code, { compress: { target: options?.target || 'esnext' } })

  return {
    ...transformResult,
    ...minifyResult,
  }
}
