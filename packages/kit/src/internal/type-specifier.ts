import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'pathe'

const STRIPPABLE_EXT_RE = /\.[jt]sx?$/
const EXPLICIT_EXT_RE = /\.(?:d\.[cm]?ts|[cm][jt]s)$/
const DTS_MODULE_EXT_RE = /\.d\.([cm]?)ts$/
const RUNTIME_MODULE_EXT_RE = /\.([cm])js$/
const STRIPPABLE_EXTS = ['.ts', '.tsx', '.js', '.jsx']
const EXPLICIT_EXTS = ['.d.mts', '.d.cts', '.d.ts', '.mts', '.cts', '.mjs', '.cjs']

function resolveExplicitFile (file: string): string {
  // Value re-exports in `.d.ts` files cannot import `.d.*` paths directly (TS2846);
  // the corresponding `.js` / `.mjs` / `.cjs` specifier resolves the declaration file first.
  const dtsMatch = file.match(DTS_MODULE_EXT_RE)
  if (dtsMatch) {
    const base = file.slice(0, -dtsMatch[0].length)
    // Keep `.d` when a sibling `.ts`/`.tsx` exists so TypeScript still resolves the declaration
    // file rather than the implementation.
    if (!dtsMatch[1] && isAbsolute(file) && (existsSync(`${base}.ts`) || existsSync(`${base}.tsx`))) {
      return `${base}.d`
    }
    return `${base}.${dtsMatch[1]}js`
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

function resolvePackageDirectoryEntry (dir: string): string | undefined {
  const pkgPath = join(dir, 'package.json')
  if (!existsSync(pkgPath)) {
    return undefined
  }
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { types?: unknown, typings?: unknown, exports?: unknown }
    const typesEntry = typeof pkg.types === 'string' ? pkg.types : typeof pkg.typings === 'string' ? pkg.typings : undefined
    if (typesEntry) {
      const resolved = resolve(dir, typesEntry)
      if (resolved !== dir && (existsSync(resolved) || STRIPPABLE_EXTS.some(ext => existsSync(resolved + ext)) || EXPLICIT_EXTS.some(ext => existsSync(resolved + ext)))) {
        return resolveTypeFile(resolved, false)
      }
    }
    if (pkg.exports) {
      return dir
    }
  } catch {
    // Ignore unreadable or invalid package.json and fall through to index lookup.
  }
  return undefined
}

function resolveTypeFile (file: string, checkPackageJson = true): string {
  if (EXPLICIT_EXT_RE.test(file)) {
    return resolveExplicitFile(file)
  }
  if (STRIPPABLE_EXT_RE.test(file)) {
    return file.replace(STRIPPABLE_EXT_RE, '')
  }
  if (!isAbsolute(file) || statSync(file, { throwIfNoEntry: false })?.isFile()) {
    return file
  }
  for (const base of [file, join(file, 'index')]) {
    if (base !== file && checkPackageJson) {
      const pkgEntry = resolvePackageDirectoryEntry(file)
      if (pkgEntry !== undefined) {
        return pkgEntry
      }
    }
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
 * Strips extensions TypeScript resolves on extensionless imports (`.ts`, `.tsx`, `.js`,
 * `.jsx`), keeps or discovers explicit module extensions (`.mjs`, `.cjs`, `.mts`, `.cts`),
 * and maps declaration files (`.d.ts`, `.d.mts`, `.d.cts`) to specifiers valid in both
 * type queries and value re-exports.
 */
export function resolveTypeImportSpecifier (file: string, fromDir: string): string {
  const rel = relative(fromDir, resolveTypeFile(file))
  return rel.startsWith('./') || rel.startsWith('../') ? rel : `./${rel}`
}
