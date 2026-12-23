import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative } from 'pathe'

const STRIPPABLE_EXT_RE = /\.[jt]sx?$/
const EXPLICIT_EXT_RE = /\.(?:d\.[cm]?ts|[cm][jt]s)$/
const DTS_MODULE_EXT_RE = /\.d\.([cm]?)ts$/
const RUNTIME_MODULE_EXT_RE = /\.([cm])js$/
const TS_MODULE_EXT_RE = /(?<!\.d)\.([cm])ts$/
const STRIPPABLE_EXTS = ['.ts', '.tsx', '.js', '.jsx']
const EXPLICIT_EXTS = ['.d.mts', '.d.cts', '.d.ts', '.mts', '.cts', '.mjs', '.cjs']

/** Extensions TypeScript resolves on its own, so they are never stripped from a specifier. */
const RESOLVABLE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.vue'])

export interface TypeImportSpecifierOptions {
  /**
   * The project's configured source extensions. Ones TypeScript cannot resolve from an
   * extensionless specifier (for example `.md`) are stripped so a sibling declaration is found.
   */
  extensions?: string[]
}

function resolveExplicitFile (file: string): string {
  // Value re-exports in `.d.ts` files cannot import `.d.*` paths directly (TS2846);
  // the corresponding `.js` / `.mjs` / `.cjs` specifier resolves the declaration file first.
  const dtsMatch = file.match(DTS_MODULE_EXT_RE)
  if (dtsMatch) {
    const base = file.slice(0, -dtsMatch[0].length)
    const runtimeExt = `${dtsMatch[1]}js`
    // TypeScript prefers a source next to the declaration, so keep `.d` to name the declaration
    // itself. The extension after it is what `nodenext` needs to resolve the file.
    const sources = dtsMatch[1] ? [`.${dtsMatch[1]}ts`] : ['.ts', '.tsx']
    return isAbsolute(file) && sources.some(ext => existsSync(base + ext)) ? `${base}.d.${runtimeExt}` : `${base}.${runtimeExt}`
  }
  const match = file.match(RUNTIME_MODULE_EXT_RE)
  if (match && isAbsolute(file)) {
    const base = file.slice(0, -match[0].length)
    if (!existsSync(`${base}.d.${match[1]}ts`) && existsSync(`${base}.d.ts`)) {
      return `${base}.js`
    }
  }
  const tsMatch = file.match(TS_MODULE_EXT_RE)
  if (tsMatch && isAbsolute(file)) {
    const base = file.slice(0, -tsMatch[0].length)
    if (existsSync(`${base}.d.ts`)) {
      return base
    }
    const declaration = `${base}.d.${tsMatch[1]}ts`
    if (existsSync(declaration)) {
      return `${base}.${tsMatch[1]}js`
    }
  }
  return file
}

function hasPackageEntry (dir: string): boolean {
  const pkgPath = join(dir, 'package.json')
  if (!existsSync(pkgPath)) {
    return false
  }
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as Record<string, unknown>
    return Boolean(pkg.exports || pkg.types || pkg.typings || pkg.typesVersions || pkg.main)
  } catch {
    return false
  }
}

function isFile (path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false
  } catch {
    return false
  }
}

function resolveTypeFile (file: string): string {
  if (EXPLICIT_EXT_RE.test(file)) {
    return resolveExplicitFile(file)
  }
  if (STRIPPABLE_EXT_RE.test(file)) {
    return file.replace(STRIPPABLE_EXT_RE, '')
  }
  if (!isAbsolute(file) || isFile(file)) {
    return file
  }
  for (const base of [file, join(file, 'index')]) {
    if (base !== file && hasPackageEntry(file)) {
      return file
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
export function resolveTypeImportSpecifier (file: string, fromDir: string, options: TypeImportSpecifierOptions = {}): string {
  let target = resolveTypeFile(file)
  // TypeScript only retries its own extensions for an extensionless specifier, so a configured
  // custom extension has to be removed for a sibling `Foo.d.ts` to be found.
  for (const configured of options.extensions ?? []) {
    const extension = configured.startsWith('.') ? configured : `.${configured}`
    if (!RESOLVABLE_EXTENSIONS.has(extension) && target.endsWith(extension)) {
      target = target.slice(0, -extension.length)
      break
    }
  }
  const rel = relative(fromDir, target)
  return rel.startsWith('./') || rel.startsWith('../') ? rel : `./${rel}`
}
