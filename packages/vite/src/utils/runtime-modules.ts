import type { NativeEnvironment, RuntimeImport } from '@nuxt/kit/internal'
import { interpreter } from 'rolldown/filter'
import { createFilter } from 'vite'
import type { Plugin } from 'vite'

export function parseExports (parse: typeof import('rolldown/utils').parseSync, code: string, path = 'virtual.mjs'): string[] {
  const { module } = parse(path.endsWith('.ts') ? 'file.ts' : 'file.mjs', code)
  return module.staticExports.flatMap(({ entries }) => entries.flatMap(({ exportName, isType }) => isType ? [] : exportName.kind === 'Default' ? 'default' : exportName.name ?? []))
}

const FROM_RE = /^(?:import|export)\b(?! type\b)([^"'()=;]*)["']([^"']+)["']/gm
const SIDE_EFFECT_IMPORT_RE = /^import\s*["']([^"']+)["']/gm
const DYNAMIC_IMPORT_RE = /\bimport\(\s*(?:\/\*[^*]*\*\/\s*)*["']([^"']+)["']/g
const NAMED_CLAUSE_RE = /\{([^}]*)\}/
const NAMESPACE_RE = /\*(?:\s+as\s+[\w$]+)?/

/** The imports of a runtime file. These are only formatted in one way, so the file does not need to be parsed. */
export function getRuntimeImports (code: string): RuntimeImport[] {
  const imports: RuntimeImport[] = []
  for (const [, statement, id] of code.matchAll(FROM_RE)) {
    // an export without a source can precede the statement
    const clause = statement!.split(/\n(?:import|export)\b/).at(-1)!.trimEnd()
    if (!clause.endsWith('from')) { continue }
    const named = clause.match(NAMED_CLAUSE_RE)?.[1]?.split(',').map(name => name.trim()).filter(Boolean) ?? []
    const names = named.filter(name => !name.startsWith('type ')).map(name => name.split(/\s+as\s+/)[0]!)
    if (named.length && !names.length) { continue }
    if (clause.slice(0, -'from'.length).replace(NAMED_CLAUSE_RE, '').replace(NAMESPACE_RE, '').replace(',', '').trim()) { names.push('default') }
    imports.push({ id: id!, names })
  }
  for (const [, id] of code.matchAll(SIDE_EFFECT_IMPORT_RE)) { imports.push({ id: id!, names: [] }) }
  for (const [, id] of code.matchAll(DYNAMIC_IMPORT_RE)) { imports.push({ id: id!, names: ['default'], isDynamic: true }) }
  return imports
}

type TransformHook = NonNullable<Plugin['transform']>
type HookFilter = Exclude<TransformHook, (...args: any[]) => any>['filter']

/** Apply the `transform` hooks of the plugins that `include` returns `true` for. */
export async function transformWithPlugins (environment: NativeEnvironment, code: string, id: string, include: (plugin: Plugin) => boolean): Promise<string> {
  for (const plugin of environment.plugins) {
    const hook = plugin.transform
    if (!hook || !include(plugin)) { continue }
    if (typeof hook === 'object' && !matchesFilter(hook.filter, id, code)) { continue }
    const handler = typeof hook === 'function' ? hook : hook.handler
    const result = await (handler as (this: unknown, code: string, id: string, options: { ssr: boolean, moduleType: string }) => unknown).call({ environment }, code, id, { ssr: true, moduleType: 'js' })
    const next = typeof result === 'string' ? result : (result as { code?: unknown } | undefined)?.code
    if (typeof next === 'string') { code = next }
  }
  return code
}

function matchesFilter (filter: HookFilter, id: string, code: string): boolean {
  if (!filter) { return true }
  if (Array.isArray(filter)) { return interpreter(filter, code, id, 'js') }
  return matchesPattern(filter.moduleType, pattern => pattern === 'js')
    && matchesPattern(filter.id, pattern => pattern instanceof RegExp ? id.search(pattern) !== -1 : createFilter(pattern)(id))
    && matchesPattern(filter.code, pattern => pattern instanceof RegExp ? code.search(pattern) !== -1 : code.includes(pattern))
}

function matchesPattern (filter: unknown, matches: (pattern: string | RegExp) => boolean): boolean {
  if (!filter) { return true }
  const { include, exclude } = typeof filter === 'object' && !Array.isArray(filter) && !(filter instanceof RegExp)
    ? filter as { include?: unknown, exclude?: unknown }
    : { include: filter, exclude: undefined }
  const some = (patterns: unknown) => ([patterns].flat() as Array<string | RegExp>).some(matches)
  return !(exclude && some(exclude)) && (!include || some(include))
}

export function getHookSource (hook: TransformHook): string {
  if (typeof hook === 'function') { return String(hook) }
  if (Array.isArray(hook.filter)) {
    return [hook.handler, JSON.stringify(hook.filter, (_key, value) => value instanceof RegExp ? value.source : value)].join('\n')
  }
  const id = hook.filter?.id
  const patterns = id && typeof id === 'object' && 'include' in id ? id.include : id
  return [hook.handler, patterns].flat().join('\n')
}
