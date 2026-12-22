import { existsSync } from 'node:fs'
import { dirname, join } from 'pathe'
import { resolveModulePath } from 'exsolve'

import { directoryToURL } from './esm.ts'
import { readPackageJSON, tryGetPackageScope } from './package-json.ts'

const DECLARATION_RE = /\.d\.[cm]?ts$/
const JS_EXTENSION_RE = /\.(m|c)?js$/
const PACKAGE_SPECIFIER_RE = /^(?:@[^/.][^/]*\/)?[^/.][^/]*(?:\/(.+))?$/
const RESOLVE_CONDITIONS = ['types', 'node', 'import', 'require']
const ACTIVE_EXPORT_CONDITIONS = new Set([...RESOLVE_CONDITIONS, 'default'])

function declaredDeclaration (value: unknown): string | undefined {
  if (typeof value === 'string') {
    return DECLARATION_RE.test(value) ? value : undefined
  }
  if (Array.isArray(value)) {
    return value.map(declaredDeclaration).find(Boolean)
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (!ACTIVE_EXPORT_CONDITIONS.has(key)) {
        continue
      }
      const match = declaredDeclaration(entry)
      if (match) {
        return match
      }
    }
  }
  return undefined
}

function exportTarget (exports: unknown, subpath: string): unknown {
  if (!exports || typeof exports !== 'object' || Array.isArray(exports)) {
    return subpath === '.' ? exports : undefined
  }
  const entries = exports as Record<string, unknown>
  if (Object.keys(entries).some(key => key.startsWith('.'))) {
    return entries[subpath]
  }
  return subpath === '.' ? exports : undefined
}

function resolvePackageRootScope (entry: string) {
  let scope = tryGetPackageScope(entry)
  // A package's `dist/` may hold a bare `{ "type": "module" }` manifest; walk past unnamed scopes to the package root
  while (scope && !scope.name) {
    const parentDir = dirname(scope.dir)
    if (parentDir === scope.dir) {
      break
    }
    const parentScope = tryGetPackageScope(directoryToURL(parentDir))
    if (!parentScope) {
      break
    }
    scope = parentScope
  }
  return scope
}

/**
 * The declaration file TypeScript loads for `id`, resolved from `from` so that it is the copy in
 * scope there, or `undefined` when the package resolves to something without declarations. A
 * `types` reference to the package name is not the same question: TypeScript would resolve it
 * again, possibly in another mode or to another copy.
 */
export async function resolvePackageDeclaration (id: string, from: string | URL | Array<string | URL>): Promise<string | undefined> {
  if (Array.isArray(from)) {
    for (const parent of from) {
      const parentURL = typeof parent === 'string' ? directoryToURL(parent) : parent
      if (resolveModulePath(id, { from: parentURL, conditions: RESOLVE_CONDITIONS, try: true })) {
        return resolvePackageDeclaration(id, parentURL)
      }
    }
    return undefined
  }
  const fromURL = typeof from === 'string' ? directoryToURL(from) : from

  for (const conditions of [['types'], ['types', 'node']]) {
    const typesEntry = resolveModulePath(id, {
      from: fromURL,
      conditions,
      try: true,
    })
    if (typesEntry && DECLARATION_RE.test(typesEntry)) {
      return typesEntry
    }
  }

  const entry = resolveModulePath(id, {
    from: fromURL,
    conditions: RESOLVE_CONDITIONS,
    try: true,
  })
  if (!entry) {
    return
  }
  if (DECLARATION_RE.test(entry)) {
    return entry
  }

  const match = id.match(PACKAGE_SPECIFIER_RE)
  const subpath = match ? (match[1] ? `./${match[1]}` : '.') : undefined
  const scope = subpath ? resolvePackageRootScope(entry) : undefined

  if (scope && subpath) {
    if (subpath === '.') {
      const pkg = await readPackageJSON(scope.packageJSONPath).catch(() => undefined)
      for (const declared of [pkg?.types, pkg?.typings]) {
        if (declared) {
          const declaration = join(scope.dir, declared)
          if (existsSync(declaration)) {
            return declaration
          }
        }
      }
    }
    const declared = declaredDeclaration(exportTarget(scope.exports, subpath))
    if (declared) {
      const declaration = join(scope.dir, declared)
      if (existsSync(declaration)) {
        return declaration
      }
    }
  }

  if (JS_EXTENSION_RE.test(entry)) {
    const sibling = entry.replace(JS_EXTENSION_RE, '.d.$1ts')
    if (existsSync(sibling)) {
      return sibling
    }
    const fallback = entry.replace(JS_EXTENSION_RE, '.d.ts')
    if (fallback !== sibling && existsSync(fallback)) {
      return fallback
    }
  }
  return undefined
}
