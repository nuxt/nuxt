import { createUnplugin } from 'unplugin'
import { generateTransform, rolldownString } from 'rolldown-string'
import { hash } from 'ohash'

import { isAbsolute, parse, relative } from 'pathe'
import { camelCase } from 'scule'
import escapeRE from 'escape-string-regexp'
import { type ScopeTrackerNode, walk } from 'oxc-walker'
import { resolveAlias } from '@nuxt/kit'
import { buildDiagnostics } from '@nuxt/kit/internal'
import type { KeyedFunction } from '@nuxt/schema'
import type { ESTree } from 'rolldown/utils'

import { vitestCacheKey } from '../../core/utils/index.ts'
import { parseModule, parseWithScope } from '../../core/utils/parse.ts'
import { MACRO_QUERY_RE, NUXT_LIB_RE, STYLE_QUERY_RE, SUPPORTED_EXT_RE, isWhitespace, stripExtension } from '../../utils.ts'
import { type FunctionCallMetadata, parseStaticExportIdentifiers, parseStaticFunctionCall } from '../../core/utils/parse-utils.ts'
import { resolveImportPath } from '../utils.ts'

interface KeyedFunctionsOptions {
  keyedFunctions: KeyedFunction[]
  getKeyedFunctions?: () => KeyedFunction[]
  alias: Record<string, string>
  rootDir: string
  dev?: boolean
}

const stringTypes: Array<string | undefined> = ['Literal', 'TemplateLiteral']
const NUXT_INJECTED_MARKER = '/* nuxt-injected */'
const SIMPLE_IDENT_RE = /^\w+$/

function patternBindsCandidate (pattern: any, candidates: Set<string>): boolean {
  if (!pattern) { return false }
  switch (pattern.type) {
    case 'Identifier':
      return candidates.has(pattern.name)
    case 'ObjectPattern':
      for (let i = 0; i < pattern.properties.length; i++) {
        const prop = pattern.properties[i]
        if (patternBindsCandidate(prop.type === 'Property' ? prop.value : prop.argument, candidates)) {
          return true
        }
      }
      return false
    case 'ArrayPattern':
      for (let i = 0; i < pattern.elements.length; i++) {
        const elem = pattern.elements[i]
        if (elem && patternBindsCandidate(elem, candidates)) {
          return true
        }
      }
      return false
    case 'AssignmentPattern':
      return patternBindsCandidate(pattern.left, candidates)
    case 'RestElement':
      return patternBindsCandidate(pattern.argument, candidates)
    default:
      return false
  }
}

function hasStringLiteralArgAtZero (code: string, openParenIdx: number): boolean {
  let i = openParenIdx + 1
  while (i < code.length && isWhitespace(code[i])) {
    i++
  }
  const quote = code[i]
  if (quote !== '\'' && quote !== '"' && quote !== '`') {
    return false
  }
  i++
  let closed = false
  while (i < code.length) {
    const c = code[i]
    if (c === '\\') {
      i += 2
      continue
    }
    if (quote === '`' && c === '$' && code[i + 1] === '{') {
      return false
    }
    if (c === quote) {
      i++
      closed = true
      break
    }
    i++
  }
  if (!closed) {
    return false
  }
  while (i < code.length && isWhitespace(code[i])) {
    i++
  }
  return code[i] === ',' || code[i] === ')'
}

function allCallsHaveZeroIndexExplicitKey (
  code: string,
  names: string[],
  importRanges: Array<[number, number]>,
): boolean {
  if (code.includes('\\u')) {
    return false
  }
  for (let i = 0; i < names.length; i++) {
    if (!SIMPLE_IDENT_RE.test(names[i]!)) {
      return false
    }
  }
  const re = new RegExp(`\\b(?:${names.join('|')})\\b`, 'g')
  let match: RegExpExecArray | null
  let rangeIdx = 0
  while ((match = re.exec(code)) !== null) {
    const pos = match.index
    while (rangeIdx < importRanges.length && importRanges[rangeIdx]![1] <= pos) {
      rangeIdx++
    }
    if (rangeIdx < importRanges.length && pos >= importRanges[rangeIdx]![0] && pos < importRanges[rangeIdx]![1]) {
      continue
    }
    let i = pos + match[0].length
    while (i < code.length && isWhitespace(code[i])) {
      i++
    }
    if (code[i] !== '(' || !hasStringLiteralArgAtZero(code, i)) {
      return false
    }
  }
  return true
}

/** Core composables that take an explicit string key, by the position of that key */
const explicitKeyArguments: Record<string, { index: number, source: string }> = {
  useState: { index: 0, source: '#app/composables/state' },
  useFetch: { index: 1, source: '#app/composables/fetch' },
  useLazyFetch: { index: 1, source: '#app/composables/fetch' },
  useAsyncData: { index: 0, source: '#app/composables/asyncData' },
  useLazyAsyncData: { index: 0, source: '#app/composables/asyncData' },
  useAsyncRouteData: { index: 0, source: '#app/composables/asyncRouteData' },
}

const appExports = new Map<string, string>([
  ...Object.entries(explicitKeyArguments).map(([name, { source }]) => [name, source] as const),
  ['callOnce', '#app/composables/once'],
  ['defineNuxtComponent', '#app/composables/component'],
])

/**
 * Builds the lookup state from a list of keyed functions.
 *
 * Note: `namesToSourcesToFunctionMeta` is a global copy that maps exported names to sources.
 * It does NOT include local import renames — the transform handler builds per-file local
 * name mappings separately. The `source`s have resolved aliases and are without extensions.
 */
function buildKeyedFunctionsState (keyedFunctions: KeyedFunction[], { alias, dev }: KeyedFunctionsOptions) {
  const namesToSourcesToFunctionMeta = new Map<string, Map<string, KeyedFunction>>()
  // filenames (without extension) of files that have a `default` keyed function export
  const defaultExportSources = new Set<string>()

  for (const f of keyedFunctions) {
    let functionName = f.name
    const fnSource = stripExtension(f.source)

    if (f.name === 'default') {
      const parsedSource = parse(f.source)
      defaultExportSources.add(parsedSource.name)
      functionName = camelCase(parsedSource.name)
    }

    if (dev) {
      const sourcesToFunctionMeta = namesToSourcesToFunctionMeta.get(functionName)
      const existingEntry = sourcesToFunctionMeta?.get(fnSource)
      if (existingEntry?.source && existingEntry.source === fnSource) {
        buildDiagnostics.NUXT_B1009({ functionName, name: f.name, source: f.source })
      }
    }

    let sourcesToFunctionMeta = namesToSourcesToFunctionMeta.get(functionName)
    if (!sourcesToFunctionMeta) {
      sourcesToFunctionMeta = new Map<string, KeyedFunction>()
      namesToSourcesToFunctionMeta.set(functionName, sourcesToFunctionMeta)
    }

    sourcesToFunctionMeta.set(fnSource, {
      ...f,
      source: fnSource,
    })
  }

  const barrels = new Set(['#app', 'nuxt/app', '#app/composables'].map(source => stripExtension(resolveAlias(source, alias))))
  for (const [name, sources] of namesToSourcesToFunctionMeta) {
    const source = appExports.get(name)
    if (!source) { continue }
    const meta = sources.get(stripExtension(resolveAlias(source, alias)))
    if (!meta) { continue }
    for (const barrel of barrels) {
      if (!sources.has(barrel)) { sources.set(barrel, meta) }
    }
  }

  // resolved paths of all the sources WITHOUT EXTENSIONS
  const sources = new Set<string>()
  const importSources = new Set<string>()
  for (const sourcesToFunctionMeta of namesToSourcesToFunctionMeta.values()) {
    for (const [sourceKey, f] of sourcesToFunctionMeta) {
      sources.add(f.source)
      importSources.add(sourceKey)
    }
  }

  // TODO: come up with a better way to include files importing a `default` export (imported name can be arbitrary)
  const codeIncludeRE = new RegExp(`\\b(${[...namesToSourcesToFunctionMeta.keys(), ...defaultExportSources].map(f => escapeRE(f)).join('|')})\\b`)
  const codeIncludeGlobalRE = new RegExp(`\\b(${[...namesToSourcesToFunctionMeta.keys(), ...defaultExportSources].map(f => escapeRE(f)).join('|')})\\b`, 'g')
  const baseLocalFunctionNamesRE = new RegExp(`\\b(${[...namesToSourcesToFunctionMeta.keys()].map(f => escapeRE(f)).join('|')})\\b`)
  const explicitKeySources = new Map<string, { index: number, source: string }>()
  for (const [name, meta] of Object.entries(explicitKeyArguments)) {
    explicitKeySources.set(name, { index: meta.index, source: stripExtension(resolveAlias(meta.source, alias)) })
  }
  const zeroIndexExplicitOnlyNames = new Set<string>()
  for (const [name, sourcesMap] of namesToSourcesToFunctionMeta) {
    const explicitKey = explicitKeySources.get(name)
    if (!explicitKey || explicitKey.index !== 0) { continue }
    let allMatch = true
    for (const fnMeta of sourcesMap.values()) {
      if (stripExtension(fnMeta.source) !== explicitKey.source) {
        allMatch = false
        break
      }
    }
    if (allMatch) {
      zeroIndexExplicitOnlyNames.add(name)
    }
  }

  return { namesToSourcesToFunctionMeta, defaultExportSources, sources, importSources, codeIncludeRE, codeIncludeGlobalRE, baseLocalFunctionNamesRE, explicitKeySources, zeroIndexExplicitOnlyNames }
}

const NAMESPACE_IMPORT_RE = /\*\s+as\b/

function canSkipWithoutParse (
  code: string,
  codeIncludeGlobalRE: RegExp,
  zeroIndexExplicitOnlyNames: Set<string>,
): boolean {
  if (code.includes('\\u') || NAMESPACE_IMPORT_RE.test(code)) {
    return false
  }
  codeIncludeGlobalRE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = codeIncludeGlobalRE.exec(code)) !== null) {
    const name = match[0]
    if (!zeroIndexExplicitOnlyNames.has(name)) {
      return false
    }
    let i = match.index + name.length
    while (i < code.length && isWhitespace(code[i])) {
      i++
    }
    const ch = code[i]
    if (ch === '(') {
      if (!hasStringLiteralArgAtZero(code, i)) {
        return false
      }
    } else if (ch !== ',' && ch !== '}') {
      return false
    }
  }
  return true
}

export const KeyedFunctionsPlugin = (options: KeyedFunctionsOptions) => createUnplugin(() => {
  // Build initial state from the static keyedFunctions list
  let state = buildKeyedFunctionsState(options.keyedFunctions, options)
  let keyedFunctionsKey = JSON.stringify(options.keyedFunctions)
  const resolvedAliasCache = new Map<string, string>()
  const resolvedNonRelativePathCache = new Map<string, string>()

  function resolveAliasedSource (specifier: string): string {
    let cached = resolvedAliasCache.get(specifier)
    if (cached === undefined) {
      cached = resolveAlias(specifier, options.alias)
      resolvedAliasCache.set(specifier, cached)
    }
    return cached
  }

  // In dev mode with a reactive getter, rebuild state when data changes
  function getState () {
    if (options.dev && options.getKeyedFunctions) {
      const current = options.getKeyedFunctions()
      const currentKey = JSON.stringify(current)
      if (currentKey !== keyedFunctionsKey) {
        state = buildKeyedFunctionsState(current, options)
        keyedFunctionsKey = currentKey
        resolvedAliasCache.clear()
        resolvedNonRelativePathCache.clear()
      }
    }
    return state
  }

  return {
    name: 'nuxt:compiler:keyed-functions',
    enforce: 'post',
    vite: vitestCacheKey(() => {
      getState()
      return keyedFunctionsKey
    }),
    transform: {
      filter: {
        id: {
          include: SUPPORTED_EXT_RE,
          exclude: [NUXT_LIB_RE, STYLE_QUERY_RE, MACRO_QUERY_RE],
        },
        // In dev mode, skip the static code filter to allow HMR-added composables to be processed.
        // In production, use the static regex for performance.
        ...(!options.dev && { code: { include: state.codeIncludeRE } }),
      },
      handler (code, _id, meta?: unknown) {
        const { namesToSourcesToFunctionMeta, defaultExportSources, sources, importSources, codeIncludeGlobalRE, baseLocalFunctionNamesRE, explicitKeySources, zeroIndexExplicitOnlyNames } = getState()

        // In dev mode, do an early return if no known composable names appear in the code
        if (options.dev) {
          const { codeIncludeRE } = getState()
          if (!codeIncludeRE.test(code)) { return }
        }

        const id = stripExtension(_id)

        // consider exports when processing a file that exports a keyed function
        const shouldConsiderExports = sources.has(id)

        if (!shouldConsiderExports && defaultExportSources.size === 0 && zeroIndexExplicitOnlyNames.size > 0) {
          if (canSkipWithoutParse(code, codeIncludeGlobalRE, zeroIndexExplicitOnlyNames)) {
            return
          }
        }
        const _resolvePath = (path: string) => {
          if (!path.startsWith('.')) {
            let cached = resolvedNonRelativePathCache.get(path)
            if (cached === undefined) {
              cached = stripExtension(resolveImportPath(path, options.alias, id))
              resolvedNonRelativePathCache.set(path, cached)
            }
            return cached
          }
          return stripExtension(resolveImportPath(path, options.alias, id))
        }

        const parsed = parseModule(code, _id)
        const directImports = new Map<string, { originalName: string, functionName: string, source: string }>()
        const namespaces = new Map<string, { namespaces: Set<string> }>()
        let hasCandidateImport = false

        for (const imp of parsed.module.staticImports) {
          let resolvedSource: string | undefined
          let resolvedFull: string | undefined
          for (const entry of imp.entries) {
            if (entry.isType) { continue }
            const kind = entry.importName.kind
            if (kind === 'Name') {
              const originalName = entry.importName.name
              if (!originalName) { continue }
              if (originalName === 'default') {
                if (defaultExportSources.size === 0 && !shouldConsiderExports) { continue }
                resolvedSource ??= resolveAliasedSource(imp.moduleRequest.value)
                resolvedFull ??= _resolvePath(resolvedSource)
                const fnName = camelCase(parse(resolvedSource).name)
                if (namesToSourcesToFunctionMeta.get(fnName)?.get(resolvedFull)?.name === 'default') {
                  directImports.set(entry.localName.value, { originalName: 'default', functionName: fnName, source: resolvedFull })
                  hasCandidateImport = true
                }
                continue
              }
              if (!namesToSourcesToFunctionMeta.has(originalName)) { continue }
              resolvedSource ??= resolveAliasedSource(imp.moduleRequest.value)
              resolvedFull ??= _resolvePath(resolvedSource)
              if (namesToSourcesToFunctionMeta.get(originalName)!.has(resolvedFull)) {
                directImports.set(entry.localName.value, { originalName, functionName: originalName, source: resolvedFull })
                hasCandidateImport = true
              }
            } else if (kind === 'Default') {
              if (defaultExportSources.size === 0 && !shouldConsiderExports) { continue }
              resolvedSource ??= resolveAliasedSource(imp.moduleRequest.value)
              resolvedFull ??= _resolvePath(resolvedSource)
              const fnName = camelCase(parse(resolvedSource).name)
              if (namesToSourcesToFunctionMeta.get(fnName)?.get(resolvedFull)?.name === 'default') {
                directImports.set(entry.localName.value, { originalName: 'default', functionName: fnName, source: resolvedFull })
                hasCandidateImport = true
              }
            } else if (kind === 'NamespaceObject') {
              resolvedSource ??= resolveAliasedSource(imp.moduleRequest.value)
              resolvedFull ??= _resolvePath(resolvedSource)
              if (importSources.has(resolvedFull)) {
                let nsEntry = namespaces.get(resolvedFull)
                if (!nsEntry) {
                  nsEntry = { namespaces: new Set() }
                  namespaces.set(resolvedFull, nsEntry)
                }
                nsEntry.namespaces.add(entry.localName.value)
                hasCandidateImport = true
              }
            }
          }
        }

        if (!shouldConsiderExports && !hasCandidateImport) {
          return
        }

        if (!shouldConsiderExports && namespaces.size === 0 && directImports.size > 0) {
          let allZeroIndexExplicit = true
          const localNames: string[] = []
          for (const [localName, directImport] of directImports) {
            const fnMeta = namesToSourcesToFunctionMeta.get(directImport.functionName)?.get(directImport.source)
            if (!fnMeta) { continue }
            const explicitKey = explicitKeySources.get(fnMeta.name)
            if (!explicitKey || explicitKey.index !== 0 || stripExtension(fnMeta.source) !== explicitKey.source) {
              allZeroIndexExplicit = false
              break
            }
            localNames.push(localName)
          }
          if (allZeroIndexExplicit && localNames.length > 0) {
            const importRanges: Array<[number, number]> = parsed.module.staticImports.map(imp => [imp.start, imp.end])
            if (allCallsHaveZeroIndexExplicitKey(code, localNames, importRanges)) {
              return
            }
          }
        }

        const { program } = parsed
        const exportNodes: Array<ESTree.ExportNamedDeclaration | ESTree.ExportDefaultDeclaration> = shouldConsiderExports
          ? program.body.filter((node): node is ESTree.ExportNamedDeclaration | ESTree.ExportDefaultDeclaration =>
              node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration',
            )
          : []

        // all local names that refer to a keyed function
        // mapped to their exported names
        const localNamesToExportedName = new Map<string, string>()

        let extraLocalNames: Set<string> | undefined
        for (const [localName, directImport] of directImports) {
          if (namesToSourcesToFunctionMeta.has(directImport.functionName) && !namesToSourcesToFunctionMeta.has(localName)) {
            (extraLocalNames ??= new Set()).add(localName)
          }
        }

        /**
         * @param localName the local name of the function to get the meta for
         * @param source the resolved source of the function to get the meta for (needs to be WITHOUT EXTENSION)
         */
        function getFunctionMetaByLocalName (localName: string, source: string): KeyedFunction | undefined {
          if (!localName) { return }
          // check exports (higher priority)
          const exportedName = localNamesToExportedName.get(localName)
          if (exportedName) {
            return namesToSourcesToFunctionMeta.get(exportedName)?.get(source)
          }
          // check static direct imports
          const directImport = directImports.get(localName)
          if (directImport) {
            return namesToSourcesToFunctionMeta.get(directImport.functionName)?.get(source)
          }

          // check local names
          return namesToSourcesToFunctionMeta.get(localName)?.get(source)
        }

        for (const node of exportNodes) {
          for (const { localName, exportedName } of parseStaticExportIdentifiers(node)) {
            const functionName = exportedName === 'default'
              ? camelCase(parse(id).name)
              // the function cannot look up function meta by local names yet,
              // so we need to use the `exportedName` instead because that is the one
              // that's used in the keyed functions definition
              : getFunctionMetaByLocalName(exportedName, id)?.name
            if (!functionName) { continue }
            localNamesToExportedName.set(localName, functionName)
            if (!namesToSourcesToFunctionMeta.has(localName)) {
              (extraLocalNames ??= new Set()).add(localName)
            }
          }
        }

        const LOCAL_FUNCTION_NAMES_RE = extraLocalNames
          ? new RegExp(`\\b(${[...namesToSourcesToFunctionMeta.keys(), ...extraLocalNames].map(f => escapeRE(f)).join('|')})\\b`)
          : baseLocalFunctionNamesRE

        function hasInjectedKey (callExpression: FunctionCallMetadata['callExpression']): boolean {
          const lastArgument = callExpression.arguments[callExpression.arguments.length - 1]
          if (
            lastArgument?.type === 'Literal' && typeof lastArgument.value === 'string'
            && lastArgument.end + NUXT_INJECTED_MARKER.length + 1 < callExpression.end
          ) {
            for (let i = 0; i < NUXT_INJECTED_MARKER.length; i++) {
              if (code[lastArgument.end + 1 + i] !== NUXT_INJECTED_MARKER[i]) {
                return false
              }
            }
            return true
          }
          return false
        }

        function hasExplicitKey (callExpression: FunctionCallMetadata['callExpression'], fnMeta: KeyedFunction): boolean {
          const explicitKey = explicitKeySources.get(fnMeta.name)
          return !!(
            explicitKey
            && stringTypes.includes(callExpression.arguments[explicitKey.index]?.type)
            && stripExtension(fnMeta.source) === explicitKey.source
          )
        }

        function maybeNeedsKey (parsedCall: FunctionCallMetadata): boolean {
          if (hasInjectedKey(parsedCall.callExpression)) {
            return false
          }
          if (parsedCall.namespace) {
            return true
          }
          const directImport = directImports.get(parsedCall.name)
          const source = localNamesToExportedName.has(parsedCall.name)
            ? id
            : directImport?.source
          const fnMeta = source ? getFunctionMetaByLocalName(parsedCall.name, source) : undefined
          if (!fnMeta) {
            return false
          }
          if (
            parsedCall.callExpression.arguments.length >= fnMeta.argumentLength
            && !parsedCall.callExpression.arguments.some(a => a.type === 'SpreadElement')
          ) {
            return false
          }
          return !hasExplicitKey(parsedCall.callExpression, fnMeta)
        }

        const candidateNames = new Set<string>([
          ...directImports.keys(),
          ...localNamesToExportedName.keys(),
        ])
        const namespaceToSource = new Map<string, string>()
        for (const [resolvedFull, { namespaces: nsSet }] of namespaces) {
          for (const ns of nsSet) {
            candidateNames.add(ns)
            namespaceToSource.set(ns, resolvedFull)
          }
        }

        let hasLocalShadow = shouldConsiderExports
        const candidateCalls: FunctionCallMetadata[] = []
        walk(program, {
          enter (node: any) {
            if (hasLocalShadow && candidateCalls.length > 0) {
              this.skip()
              return
            }
            switch (node.type) {
              case 'CallExpression': {
                const parsedCall = parseStaticFunctionCall(node, LOCAL_FUNCTION_NAMES_RE)
                if (parsedCall && maybeNeedsKey(parsedCall)) {
                  candidateCalls.push(parsedCall)
                }
                break
              }
              case 'VariableDeclarator':
                if (!hasLocalShadow && patternBindsCandidate(node.id, candidateNames)) {
                  hasLocalShadow = true
                }
                break
              case 'FunctionDeclaration':
              case 'FunctionExpression':
              case 'ArrowFunctionExpression':
                if (!hasLocalShadow) {
                  if (node.id && candidateNames.has(node.id.name)) {
                    hasLocalShadow = true
                  } else if (node.params) {
                    for (const param of node.params) {
                      if (patternBindsCandidate(param, candidateNames)) {
                        hasLocalShadow = true
                        break
                      }
                    }
                  }
                }
                break
              case 'ClassDeclaration':
              case 'ClassExpression':
                if (!hasLocalShadow && node.id && candidateNames.has(node.id.name)) {
                  hasLocalShadow = true
                }
                break
              case 'CatchClause':
                if (!hasLocalShadow && node.param && patternBindsCandidate(node.param, candidateNames)) {
                  hasLocalShadow = true
                }
                break
              case 'TSModuleDeclaration':
              case 'TSImportEqualsDeclaration':
                if (!hasLocalShadow && node.id?.type === 'Identifier' && candidateNames.has(node.id.name)) {
                  hasLocalShadow = true
                }
                break
            }
          },
        })

        if (candidateCalls.length === 0) {
          return
        }

        let s: ReturnType<typeof rolldownString> | undefined
        let count = 0
        const relativeID = isAbsolute(_id) ? relative(options.rootDir, _id) : _id

        const injectKey = ({ parsedCall, fnMeta }: { parsedCall: FunctionCallMetadata, fnMeta: KeyedFunction }) => {
          if (hasInjectedKey(parsedCall.callExpression)) {
            return
          }
          if (hasExplicitKey(parsedCall.callExpression, fnMeta)) {
            return
          }

          let i = parsedCall.callExpression.end - 2
          while (i >= parsedCall.callExpression.start && isWhitespace(code[i])) {
            i--
          }
          const endsWithComma = code[i] === ','

          s ||= rolldownString(code, _id, meta)
          s.appendLeft(
            parsedCall.callExpression.end - 1,
            (parsedCall.callExpression.arguments.length && !endsWithComma ? ', ' : '') + '\'$' + hash(`${relativeID}-${++count}`).slice(0, 10) + `' ${NUXT_INJECTED_MARKER}`,
          )
        }

        if (!hasLocalShadow) {
          for (let i = 0; i < candidateCalls.length; i++) {
            const parsedCall = candidateCalls[i]!
            if (!parsedCall.namespace) {
              const directImport = directImports.get(parsedCall.name)
              if (!directImport) { continue }
              const fnMeta = getFunctionMetaByLocalName(parsedCall.name, directImport.source)
              if (!fnMeta) { continue }
              if (
                parsedCall.callExpression.arguments.length >= fnMeta.argumentLength
                && !parsedCall.callExpression.arguments.some(a => a.type === 'SpreadElement')
              ) {
                continue
              }
              injectKey({ parsedCall, fnMeta })
            } else {
              const importSourceResolved = namespaceToSource.get(parsedCall.namespace)
              if (!importSourceResolved) { continue }
              const fnMeta = getFunctionMetaByLocalName(parsedCall.name, importSourceResolved)
              if (!fnMeta) { continue }
              injectKey({ parsedCall, fnMeta })
            }
          }
          return s ? generateTransform(s, _id) : undefined
        }

        const { scopeTracker } = parseWithScope(code, _id, undefined, parsed)

        function processKeyedFunction (
          node: ESTree.Node,
          handler: (ctx: { parsedCall: FunctionCallMetadata, fnMeta: KeyedFunction }) => void,
        ) {
          if (node.type !== 'CallExpression') { return }
          const parsedCall = parseStaticFunctionCall(node, LOCAL_FUNCTION_NAMES_RE)
          if (!parsedCall) { return }

          const functionScopeTrackerNode = scopeTracker.getDeclaration(!parsedCall.namespace ? parsedCall.name : parsedCall.namespace)

          function isKeyedFunctionImport (node: ScopeTrackerNode | null): node is ScopeTrackerNode & { type: 'Import' } {
            return node?.type === 'Import' && node.importNode.importKind !== 'type'
          }

          // import source WITHOUT EXTENSION and with resolved aliases
          let importSourceResolved: string | undefined

          // check for exports with a higher priority
          if (localNamesToExportedName.has(parsedCall.name) && functionScopeTrackerNode?.scope === '') { // TODO: add support for checking root scope in `oxc-walker`
            importSourceResolved = id
          } else if (isKeyedFunctionImport(functionScopeTrackerNode)) {
            importSourceResolved = _resolvePath(functionScopeTrackerNode.importNode.source.value)
          }

          if (!importSourceResolved) {
            return
          }

          const fnMeta = getFunctionMetaByLocalName(parsedCall.name, importSourceResolved)

          if (!fnMeta) {
            return
          }

          // the function is called directly
          // `useKeyed()`
          if (!parsedCall.namespace) {
            // skip if there are more arguments than allowed
            if (
              parsedCall.callExpression.arguments.length >= fnMeta.argumentLength
              // do not skip when there is a spread element (we don't know how many arguments there are)
              && !parsedCall.callExpression.arguments.some(a => a.type === 'SpreadElement')
            ) {
              return
            }

            if (
              // the function is imported
              (
                isKeyedFunctionImport(functionScopeTrackerNode) && (
                  // import { useKeyed } from '...'
                  (
                    functionScopeTrackerNode.node.type === 'ImportSpecifier'
                    && functionScopeTrackerNode.node.importKind !== 'type'
                  )
                  // import useKeyed from '...'
                  || (
                    functionScopeTrackerNode.node.type === 'ImportDefaultSpecifier'
                    && fnMeta.name === 'default'
                  )
                )
              )
              // or the function is defined in the current file, and we're considering the root level scope declaration
              || (localNamesToExportedName.has(parsedCall.name) && functionScopeTrackerNode?.scope === '') // TODO: add support for checking root scope in `oxc-walker`
            ) {
              handler({ parsedCall, fnMeta })
            }

            return
          }

          // the function is called as a member of a namespace import
          // `namespace.useKeyed()`
          if (parsedCall.namespace) {
            const namespacedImportMeta = namespaces.get(importSourceResolved)
            const namespaceScopeTrackerNode = scopeTracker.getDeclaration(parsedCall.namespace)

            if (
              namespacedImportMeta && namespacedImportMeta.namespaces.has(parsedCall.namespace)
              // the namespace is not shadowed
              && namespaceScopeTrackerNode?.type === 'Import' && namespaceScopeTrackerNode.node.type === 'ImportNamespaceSpecifier'
            ) {
              handler({ parsedCall, fnMeta })
            }

            return
          }
        }

        walk(program, {
          scopeTracker,
          enter (node) {
            processKeyedFunction(node, injectKey)
          },
        })

        return s ? generateTransform(s, _id) : undefined
      },
    },
  }
})
