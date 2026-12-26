import { fileURLToPath, pathToFileURL } from 'node:url'
import { extname } from 'pathe'
import { createFilter } from 'vite'
import type { DevEnvironment, FetchResult, Plugin } from 'vite'
import type { Nuxt } from '@nuxt/schema'
import { parseNodeModulePath, tryGetPackageScope } from '@nuxt/kit/internal'

import { runsServerInNode } from '../utils/dev-runner.ts'
import { isNativeRuntimeFile } from '../utils/native-runtime.ts'

const BARE_SPECIFIER_RE = /^(?![a-z][a-z\d+.-]*:)[^./\\]/i
const QUERY_RE = /[?#].*$/
const PACKAGE_NAME_RE = /^(?:@[^/]+\/)?[^/]+/
const EXTERNAL_EXTENSIONS = new Set(['', '.js', '.mjs', '.cjs'])

type FetchModule = DevEnvironment['fetchModule']
type PackageScopeCache = Map<string, unknown>
type ResolveOptions = Pick<DevEnvironment['config']['resolve'], 'external' | 'noExternal'>

const wrappedEnvironments = new WeakSet<DevEnvironment>()

/**
 * Applies plugin `resolveId` results in dev to the bare imports a server environment leaves
 * external, which Vite otherwise resolves from the importer with Node resolution.
 */
export function SSRExternalResolvePlugin (nuxt: Nuxt): Plugin {
  const serverInNode = runsServerInNode(nuxt)
  return {
    name: 'nuxt:ssr-external-resolve',
    apply: () => nuxt.options.dev,
    configureServer: {
      order: 'pre',
      handler (server) {
        const packageCache: PackageScopeCache = new Map()
        for (const environment of Object.values(server.environments)) {
          if (environment.config.consumer !== 'server' || wrappedEnvironments.has(environment)) {
            continue
          }
          wrappedEnvironments.add(environment)
          const loadsNatively = serverInNode && environment.config.resolve.noExternal !== true
          const fetchModule = environment.fetchModule
          environment.fetchModule = function (id, importer, options) {
            const native = loadsNatively && importer ? toNativeRuntime(id) : undefined
            if (native) { return Promise.resolve(native) }
            return fetchModuleWithResolve(environment, fetchModule.bind(this), id, importer, options, packageCache)
          }
        }
      },
    },
  }
}

const FS_PREFIX_RE = /^\/@fs(?:\/(?=[a-z]:\/)|(?=\/))/i

/** Load a built Nuxt or Nitro runtime file with Node, when it needs nothing from Vite. */
export function toNativeRuntime (id: string): FetchResult | undefined {
  if (QUERY_RE.test(id)) { return }
  const file = id.startsWith('file://') ? fileURLToPath(id) : id.replace(FS_PREFIX_RE, '')
  if (isNativeRuntimeFile(file)) {
    return { externalize: pathToFileURL(file).href, type: 'module' }
  }
}

/**
 * Fetches `id` for a server environment's module runner, using the environment's plugin
 * `resolveId` result for a bare specifier. A JavaScript file inside `node_modules` without a query,
 * in a package that is not `noExternal`, is loaded as an external file, and any other result is
 * inlined.
 */
export async function fetchModuleWithResolve (environment: Pick<DevEnvironment, 'pluginContainer' | 'config'>, fetchModule: FetchModule, id: string, importer: string | undefined, options: Parameters<FetchModule>[2], packageCache: PackageScopeCache = new Map()): Promise<FetchResult> {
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
    type: isESM(file, packageCache) ? 'module' : 'commonjs',
  }
}

const noExternalResults = new WeakMap<ResolveOptions, Map<string, boolean>>()

function isNoExternal (options: ResolveOptions, packageName: string): boolean {
  const { external, noExternal } = options
  if (external !== true && external.includes(packageName)) { return false }
  if (typeof noExternal === 'boolean') { return noExternal }
  let results = noExternalResults.get(options)
  if (!results) {
    noExternalResults.set(options, results = new Map())
  }
  let result = results.get(packageName)
  if (result === undefined) {
    result = !createFilter(undefined, noExternal, { resolve: false })(packageName)
    results.set(packageName, result)
  }
  return result
}

function isESM (file: string, cache: PackageScopeCache): boolean {
  if (file.endsWith('.mjs')) { return true }
  if (file.endsWith('.cjs')) { return false }
  return tryGetPackageScope(file, { cache })?.type === 'module'
}
