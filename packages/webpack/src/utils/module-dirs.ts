import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'pathe'
import { resolveModulePath } from 'exsolve'
import { directoryToURL } from '@nuxt/kit'
import { parseNodeModulePath, tryGetPackageScope } from '@nuxt/kit/internal'

/**
 * The `node_modules` directories that hold a package's dependencies, given a file
 * resolved inside it. Covers both the isolated pnpm layout (dependencies are symlinked
 * into the package's `.pnpm` group) and the hoisted/workspace layout (dependencies live
 * in the package's own `node_modules`).
 */
export function packageDependencyDirs (entry: string | undefined) {
  if (!entry) { return [] }

  const dirs = new Set<string>()
  const groupDir = parseNodeModulePath(entry).dir
  if (groupDir) { dirs.add(resolve(groupDir)) }

  const dir = tryGetPackageScope(resolve(entry))?.dir
  if (dir) { dirs.add(resolve(dir, 'node_modules')) }

  return [...dirs].filter(dir => existsSync(dir))
}

/**
 * The directories a builder searches for packages and for loaders.
 *
 * `builderURL` is the `import.meta.url` of the builder. Its dependency directories are where
 * its loaders (vue-loader, css-loader, ...) live, so searching them lets isolated node_modules
 * layouts (pnpm without shamefully-hoist) find the loaders and client runtime helpers Nuxt
 * ships with. (#31351)
 */
export function resolveModuleDirs (modulesDir: string[], builderURL: string) {
  // Prioritize nested node_modules in search path (#2558)
  // TODO: this might be refactored as default modulesDir?
  const baseDirs = ['node_modules', ...modulesDir]
  const builderDirs = packageDependencyDirs(fileURLToPath(builderURL))

  // Nuxt's generated virtual modules import runtime dependencies of `nuxt` and
  // `@nuxt/nitro-server` (e.g. `ofetch`, `ufo`, `nitro`) by bare specifier. Under isolated
  // node_modules layouts these are not reachable from the app root, so fall back to those
  // packages' dependency directories. (#31351)
  const from = modulesDir.map(directoryToURL)
  const runtimeDirs = ['nuxt/package.json', '@nuxt/nitro-server/package.json']
    .flatMap(id => packageDependencyDirs(resolveModulePath(id, { from, try: true })))

  return {
    resolveModules: [...new Set([...baseDirs, ...runtimeDirs, ...builderDirs])],
    resolveLoaderModules: [...new Set([...baseDirs, ...builderDirs])],
  }
}
