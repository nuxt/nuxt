const AMBIENT_IMPORT_RE = /^(?<!@ts-ignore\n)( *)(import\('[^']*'\))$/gm

/**
 * Add `// @ts-ignore` before each bare `import()` that unimport emits alongside a type re-export
 * in `declare global`, where TypeScript reports a statement as not allowed in an ambient context.
 */
// TODO: remove once nitropack requires unimport >= 7.1.0
export function ignoreAmbientTypeReExportImports (declarations: string): string {
  return declarations.replace(AMBIENT_IMPORT_RE, '$1// @ts-ignore\n$1$2')
}
