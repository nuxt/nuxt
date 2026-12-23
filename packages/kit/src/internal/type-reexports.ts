const IDENTIFIER_RE = /^[\p{ID_Start}$_][\p{ID_Continue}$\u200C\u200D]*$/u
const AMBIENT_IMPORT_RE = /^( *)(import\('[^']*'\))$/gm

/**
 * Add `// @ts-ignore` before each bare `import()` that unimport emits alongside a type re-export
 * in `declare global`, where TypeScript reports a statement as not allowed in an ambient context.
 */
// TODO: remove once unimport's `toTypeReExports` emits the `// @ts-ignore` itself
export function ignoreAmbientTypeReExportImports (declarations: string): string {
  return declarations.replace(AMBIENT_IMPORT_RE, '$1// @ts-ignore\n$1$2')
}

export interface TypeReExportImport {
  name: string
  as?: string
  from: string
  type?: boolean
  typeFrom?: string
}

/**
 * Render `export { ... } from '...'` declarations for a list of auto-imports, emitting `type`
 * modifiers on type-only entries so declaration-file exports cannot be imported as runtime values.
 */
export function renderTypeReExports<T extends TypeReExportImport> (imports: T[], resolveFrom: (item: T) => string): string {
  const bySource = new Map<string, T[]>()
  for (const item of imports) {
    const from = resolveFrom(item)
    const list = bySource.get(from)
    if (list) {
      list.push(item)
    } else {
      bySource.set(from, [item])
    }
  }

  const lines: string[] = []
  for (const [from, items] of bySource) {
    const byAlias = new Map<string, T>()
    const starByAlias = new Map<string, T>()
    for (const item of items) {
      if (item.name === '*') {
        if (item.as) {
          const existing = starByAlias.get(item.as)
          if (!existing || (existing.type && !item.type)) {
            starByAlias.set(item.as, item)
          }
        }
        continue
      }
      const key = String(item.as ?? item.name)
      const existing = byAlias.get(key)
      if (!existing || (existing.type && !item.type)) {
        byAlias.set(key, item)
      }
    }
    for (const [alias, item] of starByAlias) {
      lines.push(`export ${item.type ? 'type ' : ''}* as ${alias} from '${from}';`)
    }
    if (byAlias.size > 0) {
      const specifiers = [...byAlias.values()].map((item) => {
        const exported = IDENTIFIER_RE.test(item.name) ? item.name : JSON.stringify(item.name)
        const name = item.as === undefined || item.name === item.as ? exported : `${exported} as ${item.as}`
        return item.type ? `type ${name}` : name
      })
      lines.push(`export { ${specifiers.join(', ')} } from '${from}';`)
    }
  }
  return lines.join('\n')
}
