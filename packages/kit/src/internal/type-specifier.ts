import { existsSync, statSync } from 'node:fs'
import { isAbsolute, join, relative } from 'pathe'

const STRIPPABLE_EXT_RE = /\.(?:d\.ts|[jt]sx?)$/
const EXPLICIT_EXT_RE = /\.(?:d\.[cm]ts|[cm][jt]s)$/
const DTS_MODULE_EXT_RE = /\.d\.([cm]?)ts$/
const RUNTIME_MODULE_EXT_RE = /\.([cm])js$/
const STRIPPABLE_EXTS = ['.ts', '.tsx', '.js', '.jsx']
const EXPLICIT_EXTS = ['.mts', '.cts', '.mjs', '.cjs', '.d.mts', '.d.cts', '.d.ts']

function resolveExplicitFile (file: string): string {
  // Value re-exports in `.d.ts` files cannot import `.d.*` paths directly (TS2846);
  // the corresponding `.js` / `.mjs` / `.cjs` specifier resolves the declaration file first.
  const dtsMatch = file.match(DTS_MODULE_EXT_RE)
  if (dtsMatch) {
    return `${file.slice(0, -dtsMatch[0].length)}.${dtsMatch[1]}js`
  }
  const match = file.match(RUNTIME_MODULE_EXT_RE)
  if (match && isAbsolute(file)) {
    const base = file.slice(0, -match[0].length)
    if (!existsSync(`${base}.d.${match[1]}ts`) && existsSync(`${base}.d.ts`)) {
      return `${base}.js`
    }
  }
  return file
}

function resolveTypeFile (file: string): string {
  if (STRIPPABLE_EXT_RE.test(file)) {
    return file.replace(STRIPPABLE_EXT_RE, '')
  }
  if (EXPLICIT_EXT_RE.test(file)) {
    return resolveExplicitFile(file)
  }
  if (!isAbsolute(file) || statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return file
  }
  for (const base of [file, join(file, 'index')]) {
    if (STRIPPABLE_EXTS.some(ext => existsSync(base + ext))) {
      return file
    }
    for (const ext of EXPLICIT_EXTS) {
      if (existsSync(base + ext)) {
        return resolveExplicitFile(base + ext)
      }
    }
  }
  return file
}

/**
 * Format a file path as a relative specifier for a generated `.d.ts` file.
 *
 * Strips extensions TypeScript resolves on extensionless imports (`.ts`, `.tsx`, `.d.ts`,
 * `.js`, `.jsx`) and keeps or discovers explicit module extensions (`.mjs`, `.cjs`, `.mts`,
 * `.cts`, `.d.mts`, `.d.cts`) that extensionless resolution does not try.
 */
export function resolveTypeImportSpecifier (file: string, fromDir: string): string {
  const rel = relative(fromDir, resolveTypeFile(file))
  return rel.startsWith('./') || rel.startsWith('../') ? rel : `./${rel}`
}
