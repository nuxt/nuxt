import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { dirname, join } from 'pathe'
import type { DevEnvironment, FetchResult, Plugin } from 'vite'
import type { Nuxt } from '@nuxt/schema'
import { parseNodeModulePath } from '@nuxt/kit/internal'

const BARE_SPECIFIER_RE = /^(?![a-z][a-z\d+.-]*:)[^./\\]/i
const PACKAGE_NAME_RE = /^(?:@[^/]+\/)?[^/]+/
const QUERY_RE = /[?#].*$/
const ESM_EXTENSION_RE = /\.m[jt]s$/
const CJS_EXTENSION_RE = /\.c[jt]s$/

type FetchModule = DevEnvironment['fetchModule']
type PackageTypes = Map<string, Promise<boolean>>
type NoExternal = DevEnvironment['config']['resolve']['noExternal']

const wrappedEnvironments = new WeakSet<DevEnvironment>()

/**
 * Applies plugin `resolveId` results in dev to the bare imports a server environment leaves
 * external, which Vite otherwise resolves from the importer with Node resolution.
 */
export function SSRExternalResolvePlugin (nuxt: Nuxt): Plugin {
  return {
    name: 'nuxt:ssr-external-resolve',
    apply: () => nuxt.options.dev,
    configureServer: {
      order: 'pre',
      handler (server) {
        const packageTypes: PackageTypes = new Map()
        for (const environment of Object.values(server.environments)) {
          if (environment.config.consumer !== 'server' || wrappedEnvironments.has(environment)) {
            continue
          }
          wrappedEnvironments.add(environment)
          const fetchModule = environment.fetchModule
          environment.fetchModule = function (id, importer, options) {
            return fetchModuleWithResolve(environment, fetchModule.bind(this), id, importer, options, packageTypes)
          }
        }
      },
    },
  }
}

/**
 * Fetches `id` for a server environment's module runner, using the environment's plugin
 * `resolveId` result for a bare specifier. A result in the specifier's own package selects the
 * copy of that package to load with Node resolution, a result in another package inside
 * `node_modules` that is not `noExternal` is loaded as an external file, and any other result is
 * inlined.
 */
export async function fetchModuleWithResolve (environment: Pick<DevEnvironment, 'pluginContainer' | 'config'>, fetchModule: FetchModule, id: string, importer: string | undefined, options: Parameters<FetchModule>[2], packageTypes: PackageTypes = new Map()): Promise<FetchResult> {
  if (!importer || !BARE_SPECIFIER_RE.test(id)) {
    return fetchModule(id, importer, options)
  }
  const resolved = await environment.pluginContainer.resolveId(id, importer, { custom: { 'nuxt:ssr-external-resolve': true } })
  if (!resolved || resolved.external || resolved.id === id) {
    return fetchModule(id, importer, options)
  }
  const file = resolved.id.replace(QUERY_RE, '')
  const packageName = file.startsWith('\0') || file !== resolved.id ? undefined : parseNodeModulePath(file).name
  if (packageName && packageName === id.match(PACKAGE_NAME_RE)?.[0]) {
    return fetchModule(id, file, options)
  }
  if (!packageName || isNoExternal(environment.config.resolve.noExternal, packageName)) {
    return fetchModule(resolved.id, undefined, { ...options, cached: false })
  }
  return {
    externalize: pathToFileURL(file).href,
    type: await isESM(file, packageTypes) ? 'module' : 'commonjs',
  }
}

function isNoExternal (noExternal: NoExternal, packageName: string) {
  if (noExternal === true) { return true }
  return [noExternal].flat().some(pattern => typeof pattern === 'string' ? pattern === packageName : packageName.search(pattern) !== -1)
}

function isESM (file: string, packageTypes: PackageTypes): Promise<boolean> | boolean {
  if (ESM_EXTENSION_RE.test(file)) { return true }
  if (CJS_EXTENSION_RE.test(file)) { return false }
  return isModulePackage(dirname(file), packageTypes)
}

function isModulePackage (dir: string, packageTypes: PackageTypes): Promise<boolean> {
  let type = packageTypes.get(dir)
  if (!type) {
    type = readFile(join(dir, 'package.json'), 'utf8')
      .then(json => JSON.parse(json).type === 'module')
      .catch((error: NodeJS.ErrnoException) => error.code === 'ENOENT' && dirname(dir) !== dir && isModulePackage(dirname(dir), packageTypes))
    packageTypes.set(dir, type)
  }
  return type
}
