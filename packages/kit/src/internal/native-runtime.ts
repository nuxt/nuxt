import type { VitePlugin } from '@nuxt/schema'

/** A virtual module imported by a runtime file. */
export interface NativeModule {
  /** The exports runtime files can import. */
  names: string[]
  /** The id to load the module with Vite, when it can reach code that needs transforming. */
  request: string
  /** The code of the module, when Node can load it. */
  code?: string
  /** Whether runtime files only import the module dynamically. */
  isLazy: boolean
}

export interface NativeManifest {
  /** Identifies the dev server, as a process can run several, or restart one. */
  id: string
  /** The URL of a runtime file, which packages imported by virtual modules are resolved from. */
  base: string
  /** URLs of the directories of runtime files. */
  directories: string[]
  /** Packages the environment resolves, by specifier. */
  packages: Record<string, string>
  /** The URL or virtual module of each alias runtime files import. */
  modules: Record<string, string | NativeModule>
  /** The URL of each import that has already been resolved, by the URL or id of its importer. */
  imports?: Record<string, Record<string, string>>
  /** The code of runtime files changed by a plugin, by URL. */
  sources: Record<string, string>
  /** `import.meta` properties. */
  meta: Record<string, string>
  /** Global constants. */
  constants: Record<string, string>
}

/** What the plugin that loads the runtime files of Nuxt with Node provides to the server builder. */
export interface NativeRuntimeApi {
  /** The URL of the loader, which has to be installed in the process that evaluates server code. */
  loader: string
  /** Whether an environment loads runtime files with Node. */
  isEnabled: (environment: NativeEnvironment) => Promise<boolean>
  /** The directory of the manifests, which the loader is installed with. */
  manifestsDir: string
  /** Provide a manifest to the loader, until it is removed or the dev server closes. */
  writeManifest: (manifest: NativeManifest) => Promise<void>
  removeManifest: (id: string) => Promise<void>
  /** The URL to load a file with Node, or `false` for a runtime file of Nuxt that is loaded with Vite. */
  resolveURL: (environment: NativeEnvironment, id: string) => string | false | undefined
  /** Apply the `transform` hooks of the plugins that `include` returns `true` for. */
  transform: (environment: NativeEnvironment, code: string, id: string, include: (plugin: VitePlugin) => boolean) => Promise<string>
  /** Restart the dev server if a virtual module that is loaded with Node has changed. Resolves to whether it restarts. */
  refresh: () => Promise<boolean>
  /** Restart the dev server when a runtime file in one of these directories changes, unless it is an installed package. */
  watch: (directories: string[]) => void
}

/** The subset of a Vite `DevEnvironment` used here, as this package does not depend on Vite. */
export interface NativeEnvironment {
  config: { root: string, define?: Record<string, any> }
  plugins: readonly VitePlugin[]
}

export const NATIVE_RUNTIME_PLUGIN = 'nuxt:native-runtime'

export function getNativeRuntimeApi (plugins: readonly VitePlugin[]): NativeRuntimeApi | undefined {
  return plugins.find(plugin => plugin.name === NATIVE_RUNTIME_PLUGIN)?.api
}

export const RUNTIME_FILE_RE = /(?<!\.client|\.d(?:\.vue)?)\.(?:m?js|ts)$/
export const RUNTIME_FILE_SUFFIXES = ['', '.mjs', '.js', '.ts', '/index.mjs', '/index.js', '/index.ts']

const CONSTANT_RE = /^__[A-Z_]+__$/
const META_RE = /^import\.meta\.(\w+)$/

export interface RuntimeImport {
  id: string
  names: string[]
  /** Whether every name is exported again. */
  isStar?: boolean
  isDynamic?: boolean
}

export function parseImports (parse: typeof import('rolldown/utils').parseSync, code: string, path = 'virtual.mjs'): RuntimeImport[] {
  const { module } = parse(path.endsWith('.ts') ? 'file.ts' : 'file.mjs', code)
  const imports: RuntimeImport[] = []
  for (const { moduleRequest, entries } of module.staticImports) {
    const values = entries.filter(entry => !entry.isType)
    if (entries.length && !values.length) { continue }
    imports.push({ id: moduleRequest.value, names: values.flatMap(({ importName }) => importName.kind === 'Default' ? 'default' : importName.name ?? []) })
  }
  for (const { moduleRequest, importName, isType } of module.staticExports.flatMap(({ entries }) => entries)) {
    if (moduleRequest && !isType) { imports.push({ id: moduleRequest.value, names: importName.name ? [importName.name] : [], isStar: importName.kind === 'AllButDefault' }) }
  }
  for (const { moduleRequest } of module.dynamicImports) {
    const id = code.slice(moduleRequest.start, moduleRequest.end)
    // a path that is only known when the code runs is not self-contained
    imports.push({ id: /^(["']).*\1$/.test(id) ? id.slice(1, -1) : '', names: ['default'], isDynamic: true })
  }
  return imports
}

/** The values an environment replaces `import.meta` properties and global constants with. */
export function getDefines (environment: NativeEnvironment): { meta: Record<string, string>, constants: Record<string, string> } {
  const meta: Record<string, string> = {}
  const constants: Record<string, string> = {}
  for (const [key, value] of Object.entries(environment.config.define ?? {})) {
    const constant = typeof value === 'string' ? value : JSON.stringify(value)
    const property = key.match(META_RE)?.[1]
    if (property) {
      meta[property] = constant
    } else if (CONSTANT_RE.test(key)) {
      constants[key] = constant
    }
  }
  meta.dev ??= 'true'
  return { meta, constants }
}
