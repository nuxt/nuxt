import { existsSync } from 'node:fs'
import { dirname, join } from 'pathe'
import { resolveModulePath } from 'exsolve'

import { directoryToURL } from './esm.ts'
import { readPackageJSON, resolvePackageJSON } from './package-json.ts'

const DECLARATION_RE = /\.d\.[cm]?ts$/
const JS_EXTENSION_RE = /\.(m|c)?js$/

function declaredDeclaration (value: unknown): string | undefined {
  if (typeof value === 'string') {
    return DECLARATION_RE.test(value) ? value : undefined
  }
  if (Array.isArray(value)) {
    return value.map(declaredDeclaration).find(Boolean)
  }
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).map(declaredDeclaration).find(Boolean)
  }
  return undefined
}

function rootExport (exports: unknown): unknown {
  if (!exports || typeof exports !== 'object' || Array.isArray(exports)) {
    return exports
  }
  const entries = exports as Record<string, unknown>
  return Object.keys(entries).some(key => key.startsWith('.')) ? entries['.'] : exports
}

/**
 * The declaration file TypeScript loads for `id`, resolved from `from` so that it is the copy in
 * scope there, or `undefined` when the package resolves to something without declarations. A
 * `types` reference to the package name is not the same question: TypeScript would resolve it
 * again, possibly in another mode or to another copy.
 */
export async function resolvePackageDeclaration (id: string, from: string | URL): Promise<string | undefined> {
  const pkgPath = resolvePackageJSON(id, { parent: from, try: true })
  const pkg = pkgPath ? await readPackageJSON(pkgPath).catch(() => undefined) : undefined
  const dir = pkgPath ? dirname(pkgPath) : undefined

  for (const declared of [pkg?.types, pkg?.typings, declaredDeclaration(rootExport(pkg?.exports))]) {
    if (dir && declared) {
      const declaration = join(dir, declared)
      if (existsSync(declaration)) {
        return declaration
      }
    }
  }

  const entry = resolveModulePath(id, {
    from: typeof from === 'string' ? directoryToURL(from) : from,
    conditions: ['types', 'import', 'require'],
    try: true,
  })
  if (!entry) {
    return
  }
  if (DECLARATION_RE.test(entry)) {
    return entry
  }
  const sibling = JS_EXTENSION_RE.test(entry) ? entry.replace(JS_EXTENSION_RE, '.d.$1ts') : ''
  return sibling && existsSync(sibling) ? sibling : undefined
}
