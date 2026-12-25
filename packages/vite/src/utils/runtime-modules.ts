import type { RuntimeImport } from '@nuxt/kit/internal'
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

export function getHookSource (hook: NonNullable<Plugin['transform']>): string {
  if (typeof hook === 'function') { return String(hook) }
  const id = hook.filter && !Array.isArray(hook.filter) ? hook.filter.id : undefined
  const patterns = id && typeof id === 'object' && 'include' in id ? id.include : id
  return [hook.handler, patterns].flat().join('\n')
}
