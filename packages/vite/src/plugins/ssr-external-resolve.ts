import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { dirname, extname, join } from 'pathe'
import { createFilter } from 'vite'
import type { DevEnvironment, FetchResult, Plugin } from 'vite'
import type { Nuxt } from '@nuxt/schema'
import { parseNodeModulePath } from '@nuxt/kit/internal'

const BARE_SPECIFIER_RE = /^(?![a-z][a-z\d+.-]*:)[^./\\]/i
const QUERY_RE = /[?#].*$/
const PACKAGE_NAME_RE = /^(?:@[^/]+\/)?[^/]+/
const EXTERNAL_EXTENSIONS = new Set(['', '.js', '.mjs', '.cjs'])

type FetchModule = DevEnvironment['fetchModule']
type PackageTypes = Map<string, Promise<boolean>>
type ResolveOptions = Pick<DevEnvironment['config']['resolve'], 'external' | 'noExternal'>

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
 * `resolveId` result for a bare specifier. A JavaScript file inside `node_modules` without a query,
 * in a package that is not `noExternal`, is loaded as an external file, and any other result is
 * inlined.
 */
export async function fetchModuleWithResolve (environment: Pick<DevEnvironment, 'pluginContainer' | 'config'>, fetchModule: FetchModule, id: string, importer: string | undefined, options: Parameters<FetchModule>[2], packageTypes: PackageTypes = new Map()): Promise<FetchResult> {
  if (!importer || !BARE_SPECIFIER_RE.test(id)) {
    return fetchModule(id, importer, options)
  }
  const isExternal = !isNoExternal(environment.config.resolve, id.match(PACKAGE_NAME_RE)![0])
  const resolved = await environment.pluginContainer.resolveId(id, importer, isExternal ? { custom: { 'nuxt:ssr-external-resolve': true } } : undefined)
  if (!resolved || resolved.external || resolved.id === id) {
    return fetchModule(id, importer, options)
  }
  const file = resolved.id.replace(QUERY_RE, '')
  const packageName = file.startsWith('\0') || file !== resolved.id ? undefined : parseNodeModulePath(file).name
  if (!packageName || !EXTERNAL_EXTENSIONS.has(extname(file)) || isNoExternal(environment.config.resolve, packageName)) {
    return fetchModule(resolved.id, undefined, { ...options, cached: false })
  }
  return {
    externalize: pathToFileURL(file).href,
    type: await isESM(file, packageTypes) ? 'module' : 'commonjs',
  }
}

function isNoExternal ({ external, noExternal }: ResolveOptions, packageName: string) {
  if (external !== true && external.includes(packageName)) { return false }
  if (typeof noExternal === 'boolean') { return noExternal }
  return !createFilter(undefined, noExternal, { resolve: false })(packageName)
}

function isESM (file: string, packageTypes: PackageTypes): Promise<boolean> | boolean {
  if (file.endsWith('.mjs')) { return true }
  if (file.endsWith('.cjs')) { return false }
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
