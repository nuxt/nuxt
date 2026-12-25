import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'pathe'

const FRAMEWORK_DIST_RE = /[\\/]node_modules[\\/](?:nuxt|nitro|@nuxt[\\/]nitro-server)[\\/]dist[\\/]/
/** Anything Vite or Nuxt substitutes in a server environment, and dynamic imports of a computed path. */
const NEEDS_TRANSFORM_RE = /\bimport\.meta\b|\bprocess\.(?:env|server|client|browser|dev|test)\b|\b__[A-Z][A-Z_]+__\b|\b(?:window|document|navigator|location|XMLHttpRequest)\b|\brequire\s*\(|\bimport\s*\((?!\s*['"])/
const IMPORT_RE = /\b(?:from|import)\s*(?:\(\s*)?['"]([^'"]+)['"]/g
const JS_FILE_RE = /\.[cm]?js$/

/** The relative imports of a file Node can load as it is on disk, or `undefined` for any other file. */
const nativeImports = new Map<string, string[] | undefined>()

function getNativeImports (file: string): string[] | undefined {
  if (!nativeImports.has(file)) {
    nativeImports.set(file, readNativeImports(file))
  }
  return nativeImports.get(file)
}

function readNativeImports (file: string): string[] | undefined {
  if (!FRAMEWORK_DIST_RE.test(file) || !JS_FILE_RE.test(file)) { return }
  let code: string
  try {
    code = readFileSync(file, 'utf8')
  } catch {
    return
  }
  if (NEEDS_TRANSFORM_RE.test(code)) { return }
  const imports: string[] = []
  for (const [, specifier] of code.matchAll(IMPORT_RE)) {
    if (specifier!.startsWith('.')) {
      imports.push(resolve(dirname(file), specifier!))
    } else if (!specifier!.startsWith('node:')) {
      // an alias or plugin may resolve a package differently from Node
      return
    }
  }
  return imports
}

/**
 * Whether Node can load a built runtime file of Nuxt or Nitro without Vite: neither it nor
 * anything it imports contains a value replaced at build time, or imports a package.
 */
export function isNativeRuntimeFile (file: string): boolean {
  const files = new Set([file])
  for (const current of files) {
    const imports = getNativeImports(current)
    if (!imports) { return false }
    for (const imported of imports) { files.add(imported) }
  }
  return true
}
