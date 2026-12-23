import { defu } from 'defu'
import type { Nuxt } from '@nuxt/schema'
import { createUnplugin } from 'unplugin'
import { generateTransform, rolldownString } from 'rolldown-string'
import { normalize } from 'pathe'
import escapeStringRegexp from 'escape-string-regexp'
import type { NuxtAppLiterals, PluginMeta } from '../../app/types.ts'

import { ScopeTracker, walk } from 'oxc-walker'
import { parseModule } from '../utils/parse.ts'
import { createReportOnce } from '../utils/index.ts'
import type { ESTree } from 'rolldown/utils'
import { pluginDiagnostics } from '@nuxt/kit/internal'
import { linkToAlias } from '../../utils.ts'

const internalOrderMap = {
  // -50: pre-all (nuxt)
  'nuxt-pre-all': -50,
  // -40: custom payload revivers (user)
  'user-revivers': -40,
  // -30: payload reviving (nuxt)
  'nuxt-revivers': -30,
  // -20: pre (user) <-- pre mapped to this
  'user-pre': -20,
  // -10: default (nuxt)
  'nuxt-default': -10,
  // 0: default (user) <-- default behavior
  'user-default': 0,
  // +10: post (nuxt)
  'nuxt-post': 10,
  // +20: post (user) <-- post mapped to this
  'user-post': 20,
  // +30: post-all (nuxt)
  'nuxt-post-all': 30,
}

export const orderMap: Record<NonNullable<PluginMeta['enforce']>, number> = {
  pre: internalOrderMap['user-pre'],
  default: internalOrderMap['user-default'],
  post: internalOrderMap['user-post'],
}

export type ExtractedPluginMeta = PluginMeta & { parallel?: boolean, hasHooks?: boolean, hasEnv?: boolean, _metaUnknown?: boolean }

export type PluginBuildMode = 'client' | 'server'

const reportOnceByNuxt = new WeakMap<Nuxt, ReturnType<typeof createReportOnce>>()

const pluginDependenciesByMode = new WeakMap<Nuxt, Partial<Record<PluginBuildMode, Map<string, string[]>>>>()

export function setPluginDependenciesForMode (nuxt: Nuxt, mode: PluginBuildMode, plugins: Array<{ src: string, dependsOn?: string[] }>) {
  const dependencies = new Map<string, string[]>()
  for (const plugin of plugins) {
    if (plugin.dependsOn) {
      dependencies.set(normalize(plugin.src), plugin.dependsOn)
    }
  }

  const metadata = pluginDependenciesByMode.get(nuxt) || {}
  metadata[mode] = dependencies
  pluginDependenciesByMode.set(nuxt, metadata)
}

const PLUGIN_WRAPPERS = new Set(['defineNuxtPlugin', 'definePayloadPlugin'])

type FallbackReport = (sources: string[]) => unknown

const fallbackReports = new WeakMap<object, FallbackReport>()

function metadataError (report: FallbackReport) {
  const error = new Error('Plugin metadata cannot be statically analysed.')
  fallbackReports.set(error, report)
  return error
}

export function reportMetadataFallback (src: string, reason: unknown) {
  const report = typeof reason === 'object' && reason !== null ? fallbackReports.get(reason) : undefined
  if (report) {
    report([src])
  } else {
    pluginDiagnostics.NUXT_B2010({ src, cause: reason })
  }
}

const metaCache: Record<string, ExtractedPluginMeta> = {}
const failureCache: Record<string, unknown> = {}
export function extractMetadata (code: string, loader = 'ts' as 'ts' | 'tsx') {
  if (metaCache[code]) {
    return metaCache[code]
  }
  if (code in failureCache) {
    throw failureCache[code]
  }
  try {
    return metaCache[code] = parseMetadata(code, loader)
  } catch (e) {
    failureCache[code] = e
    throw e
  }
}

function parseMetadata (code: string, loader: 'ts' | 'tsx') {
  if (!code.includes('defineNuxtPlugin') && !code.includes('definePayloadPlugin') && !code.includes('\\u')) {
    return {}
  }
  const { program } = parseModule(code, `file.${loader}`)
  const constants = collectConstants(program)
  const run = (scopeTracker?: ScopeTracker) => {
    let meta: ExtractedPluginMeta = {}
    let fallback: FallbackReport | undefined
    let needsScopeTracker = false
    const onFallback = (report: FallbackReport) => { fallback ||= report }
    const wrappers = new Map<string, string>()
    const constantsInScope: Constants = {
      values: constants,
      isShadowed: (name) => {
        if (scopeTracker) {
          return !!scopeTracker.getDeclaration(name)?.scope
        }
        if (constants.has(name)) {
          needsScopeTracker = true
        }
        return false
      },
    }
    walk(program, {
      ...(scopeTracker ? { scopeTracker } : {}),
      enter: (node) => {
        if (node.type === 'ImportSpecifier' && node.imported.type === 'Identifier' && PLUGIN_WRAPPERS.has(node.imported.name)) {
          wrappers.set(node.local.name, node.imported.name)
        }
        if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') { return }

        const name = wrappers.get(node.callee.name) || (PLUGIN_WRAPPERS.has(node.callee.name) ? node.callee.name : undefined)
        if (!name) { return }

        if (name === 'definePayloadPlugin') {
          meta.order = internalOrderMap['user-revivers']
        }

        const metaArg = node.arguments[1] && unwrapExpression(node.arguments[1])
        if (metaArg) {
          if (metaArg.type !== 'ObjectExpression') {
            throw metadataError(sources => pluginDiagnostics.NUXT_B2001({ name, type: metaArg.type, sources }))
          }
          meta = extractMetaFromObject(metaArg.properties, constantsInScope, onFallback)
        }

        const plugin = node.arguments[0] && unwrapExpression(node.arguments[0])
        if (plugin?.type === 'ObjectExpression') {
          meta = defu(extractMetaFromObject(plugin.properties, constantsInScope, onFallback), meta)
        } else if (plugin && plugin.type !== 'ArrowFunctionExpression' && plugin.type !== 'FunctionExpression') {
          onFallback(sources => pluginDiagnostics.NUXT_B2013({ name, type: plugin.type, sources }))
          meta._metaUnknown = true
        }

        meta.order ||= orderMap[meta.enforce || 'default'] || orderMap.default
        delete meta.enforce
      },
    })
    return { meta, fallback, needsScopeTracker }
  }

  let result = run()
  if (result.needsScopeTracker) {
    const scopeTracker = new ScopeTracker({ preserveExitedScopes: true })
    walk(program, { scopeTracker })
    scopeTracker.freeze()
    result = run(scopeTracker)
  }
  if (result.meta._metaUnknown && result.fallback) {
    fallbackReports.set(result.meta, result.fallback)
  }
  return result.meta
}

function unwrapExpression (node: ESTree.Expression | ESTree.SpreadElement): ESTree.Expression | ESTree.SpreadElement {
  while (node.type === 'ParenthesizedExpression' || node.type === 'TSAsExpression' || node.type === 'TSSatisfiesExpression' || node.type === 'TSNonNullExpression' || node.type === 'TSTypeAssertion') {
    node = node.expression
  }
  return node
}

function collectConstants (program: ESTree.Program) {
  const constants = new Map<string, ESTree.Expression>()
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') { continue }
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === 'Identifier' && declarator.init) {
        constants.set(declarator.id.name, declarator.init)
      }
    }
  }
  return constants
}

const UNRESOLVED = Symbol('unresolved')

const BUILD_TIME_FLAGS = new Set(['server', 'client', 'dev', 'test', 'prerender', 'browser', 'nitro'])

interface Constants {
  values: Map<string, ESTree.Expression>
  isShadowed: (name: string) => boolean
}

function isBuildFlag (node: ESTree.MemberExpression) {
  return !node.computed && node.object.type === 'MetaProperty' && node.object.meta.name === 'import' && node.object.property.name === 'meta' && node.property.type === 'Identifier' && BUILD_TIME_FLAGS.has(node.property.name)
}

function resolveStaticValue (node: ESTree.Expression | ESTree.SpreadElement | null, constants: Constants, seen = new Set<string>(), key?: ExtractedMetaKey): unknown {
  if (!node) { return UNRESOLVED }
  node = unwrapExpression(node)
  switch (node.type) {
    case 'Literal':
      return node.value
    case 'UnaryExpression':
      return node.argument.type === 'Literal' && typeof node.argument.value === 'number' && (node.operator === '-' || node.operator === '+')
        ? (node.operator === '-' ? -node.argument.value : node.argument.value)
        : UNRESOLVED
    case 'TemplateLiteral':
      return node.expressions.length ? UNRESOLVED : node.quasis[0]!.value.cooked
    case 'ArrayExpression': {
      const values = node.elements.map(element => resolveStaticValue(element, constants, seen))
      return values.includes(UNRESOLVED) ? UNRESOLVED : values
    }
    case 'Identifier': {
      if (node.name === 'undefined') { return undefined }
      const init = constants.isShadowed(node.name) ? undefined : constants.values.get(node.name)
      if (!init || seen.has(node.name)) { return UNRESOLVED }
      return resolveStaticValue(init, { values: constants.values, isShadowed: () => false }, new Set(seen).add(node.name), key)
    }
    case 'MemberExpression':
      // Metadata is extracted once for both builds, so a build flag is `true` here.
      return key === 'parallel' && isBuildFlag(node) ? true : UNRESOLVED
  }
  return UNRESOLVED
}

type ExtractedMetaKey = keyof PluginMeta | 'parallel'
const keys: Record<ExtractedMetaKey, string> = {
  name: 'name',
  order: 'order',
  enforce: 'enforce',
  dependsOn: 'dependsOn',
  parallel: 'parallel',
}
function isMetadataKey (key: string | ESTree.IdentifierName): key is ExtractedMetaKey {
  return typeof key !== 'string' ? key.name in keys : key in keys
}

function extractMetaFromObject (properties: Array<ESTree.ObjectPropertyKind>, constants: Constants, onFallback: (report: FallbackReport) => void) {
  const meta: ExtractedPluginMeta = {}
  for (const property of properties) {
    if (property.type === 'SpreadElement' || !('name' in property.key)) {
      throw metadataError(sources => pluginDiagnostics.NUXT_B2002({ sources }))
    }
    const propertyKey = property.key.name
    if (propertyKey === 'hooks') {
      meta.hasHooks = true
      continue
    }
    if (propertyKey === 'env') {
      meta.hasEnv = true
      continue
    }
    if (!isMetadataKey(propertyKey)) { continue }
    const value = resolveStaticValue(property.value, constants, undefined, propertyKey)
    if (propertyKey === 'dependsOn') {
      if (value === undefined) { continue }
      if (!Array.isArray(value) || value.some(name => typeof name !== 'string')) {
        onFallback(sources => pluginDiagnostics.NUXT_B2003({ sources }))
        meta._metaUnknown = true
        continue
      }
      meta.dependsOn = value as NuxtAppLiterals['pluginName'][]
      continue
    }
    if (value === UNRESOLVED) {
      onFallback(sources => pluginDiagnostics.NUXT_B2014({ key: propertyKey, sources }))
      meta._metaUnknown = true
      continue
    }
    if (value !== undefined) {
      meta[propertyKey] = value as any
    }
  }
  return meta
}

const DRIVE_LETTER_RE = /^([a-z]):/i

function toPluginIdPattern (src: string) {
  return escapeStringRegexp(src)
    .replace(/\//g, '[\\\\/]')
    .replace(DRIVE_LETTER_RE, (_, letter: string) => `[${letter.toUpperCase()}${letter.toLowerCase()}]:`)
}

export const RemovePluginMetadataPlugin = (nuxt: Nuxt, mode: PluginBuildMode) => createUnplugin(() => {
  const plugins = nuxt.apps.default?.plugins ?? []
  let reportOnce = reportOnceByNuxt.get(nuxt)
  if (!reportOnce) {
    reportOnce = createReportOnce(nuxt)
    reportOnceByNuxt.set(nuxt, reportOnce)
  }
  return {
    name: `nuxt:remove-plugin-metadata:${mode}`,
    transform: {
      // the plugin list is final once a build creates its bundler plugins, but dev can still add plugins
      ...(!nuxt.options.dev && { filter: { id: new RegExp(`^(?:${plugins.map(p => toPluginIdPattern(p.src)).join('|')})$`) } }),
      handler (code, id, meta?: unknown) {
        id = normalize(id)
        const plugin = nuxt.apps.default?.plugins.find(p => p.src === id)
        if (!plugin) { return }

        const filteredDependencies = pluginDependenciesByMode.get(nuxt)?.[mode]?.get(id)
        const src = linkToAlias(plugin.src, nuxt)
        const report = (diagnostic: () => unknown) => reportOnce(id, code, diagnostic)

        if (!code.trim()) {
          report(() => pluginDiagnostics.NUXT_B2004({ src }))

          return {
            code: 'export default () => {}',
            map: null,
          }
        }

        let parsed: ReturnType<typeof parseModule>
        try {
          parsed = parseModule(code, id)
        } catch (e) {
          report(() => pluginDiagnostics.NUXT_B2006({ src, cause: e }))
          return
        }

        const hasDefaultExport = parsed.module.staticExports.some(statement => statement.entries.some(entry => !entry.isType && (entry.exportName.kind === 'Default' || entry.exportName.name === 'default')))
        if (!hasDefaultExport) {
          report(() => pluginDiagnostics.NUXT_B2005({ src }))
          return {
            code: 'export default () => {}',
            map: null,
          }
        }

        const s = rolldownString(code, id, meta)
        let wrapped = false
        const wrapperNames = new Set(PLUGIN_WRAPPERS)

        try {
          walk(parsed.program, { enter: (node) => {
            if (node.type === 'ImportSpecifier' && node.imported.type === 'Identifier' && PLUGIN_WRAPPERS.has(node.imported.name)) {
              wrapperNames.add(node.local.name)
            }
            if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier') { return }

            const name = 'name' in node.callee && node.callee.name
            if (!name || !wrapperNames.has(name)) { return }
            wrapped = true

            // Remove metadata that already has been extracted
            const removeExtractedMetadata = 'order' in plugin || 'name' in plugin
            if (!filteredDependencies && !removeExtractedMetadata) { return }
            for (const [argIndex, wrappedArg] of node.arguments.entries()) {
              const arg = unwrapExpression(wrappedArg)
              if (arg.type !== 'ObjectExpression') { continue }

              for (const [propertyIndex, property] of arg.properties.entries()) {
                if (property.type === 'SpreadElement' || !('name' in property.key)) { continue }

                const propertyKey = property.key.name
                if (propertyKey === 'dependsOn' && filteredDependencies) {
                  const value = unwrapExpression(property.value)
                  const dependencies = value.type === 'ArrayExpression' ? value.elements.map(element => element?.type === 'Literal' && typeof element.value === 'string' ? element.value : null) : []
                  if (value.type !== 'ArrayExpression' || dependencies.length !== filteredDependencies.length || dependencies.some((dependency, index) => dependency !== filteredDependencies[index])) {
                    if (property.shorthand) {
                      s.overwrite(property.start, property.end, `dependsOn: ${JSON.stringify(filteredDependencies)}`)
                    } else {
                      s.overwrite(property.value.start, property.value.end, JSON.stringify(filteredDependencies))
                    }
                  }
                }
                if (removeExtractedMetadata && (propertyKey === 'order' || propertyKey === 'enforce' || propertyKey === 'name')) {
                  const nextNode = arg.properties[propertyIndex + 1] || node.arguments[argIndex + 1]
                  const nextIndex = nextNode?.start || (arg.end - 1)

                  s.remove(property.start, nextIndex)
                }
              }
            }
          } })
        } catch (e) {
          report(() => pluginDiagnostics.NUXT_B2006({ src, cause: e }))
          return
        }

        if (!wrapped) {
          report(() => pluginDiagnostics.NUXT_B2007({ src }))
        }

        return generateTransform(s, id)
      },
    },
  }
})
