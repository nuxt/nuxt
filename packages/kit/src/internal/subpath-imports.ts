import { isAbsolute } from 'pathe'
import { tryGetPackageScope } from './package-json.ts'

const NODE_MODULES_RE = /node_modules[\\/](?!\.virtual)/

/**
 * Whether `id` belongs to a package installed in `node_modules` or outside `rootDir` that maps
 * `specifier` through its own `imports` field.
 */
export function hasOwnSubpathImport (id: string, specifier: string, rootDir: string): Promise<boolean> {
  if (!isAbsolute(id) || (!NODE_MODULES_RE.test(id) && id.includes(rootDir.replace(/\/?$/, '/')))) {
    return Promise.resolve(false)
  }
  const pkg = tryGetPackageScope(id)
  return Promise.resolve(Object.keys(pkg?.imports || {}).some(key => key.includes(specifier)))
}
