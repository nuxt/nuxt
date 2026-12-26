import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { isBuiltin, stripTypeScriptTypes } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveModulePath } from 'exsolve'
import { dirname, isAbsolute, join, normalize, resolve } from 'pathe'
import { logger } from '@nuxt/kit'
import { RUNTIME_FILE_RE, RUNTIME_FILE_SUFFIXES, getDefines, getNativeRuntimeApi, isWithinDir, parseImports } from '@nuxt/kit/internal'
import type { NativeManifest, NativeRuntimeApi } from '@nuxt/kit/internal'
import type { Nuxt } from '@nuxt/schema'
import type { DevEnvironment, Plugin as VitePlugin } from 'vite'

/** The packages that provide a server runtime, and the directories it can be in. */
const SERVER_PACKAGES = ['nitro', '@nuxt/nitro-server']
const SERVER_DIRS = ['dist/runtime', 'src/runtime', 'lib']

/** Modules that can be evaluated again without the rest of the server. */
const RELOADED_MODULES = new Set(['#nitro/virtual/renderer-template'])

const QUERY_RE = /\?.*$/
/** The id of a package, or of one of its exports. */
const BARE_RE = /^(?![a-z][a-z\d+.-]*:)[^./\\]/i
const VITE_PLUGIN_RE = /^(?:builtin|vite):/
const VITE_ONLY_RE = /\bimport\.meta\.(?:hot|glob)\b|__vite_ssr_/

type FetchModule = DevEnvironment['fetchModule']

/** A module of the server, or anything else Node can load. */
type ImportTarget = { module: string } | { url: string }

interface ServerModule {
  isNative: boolean
  /** What each import that is not a relative path stands for, by specifier. */
  specifiers: Map<string, ImportTarget>
  /** The other modules it imports. */
  imports: string[]
}

/**
 * Load the files of the server runtime with Node in dev, when the Vite builder does so for the runtime
 * files of Nuxt.
 */
export function NitroNativeRuntimePlugin (nuxt: Nuxt): VitePlugin {
  return {
    name: 'nuxt:nitro-native-runtime',
    configureServer (server) {
      const runtime = getNativeRuntimeApi(server.config.plugins)
      if (!runtime) { return }
      const directories = getServerDirectories(nuxt)
      runtime.watch(directories)

      for (const environment of Object.values(server.environments)) {
        // a request for a module only takes time if it comes from another thread
        if (environment.config.consumer !== 'server' || 'runner' in environment) { continue }

        const fetchModule = environment.fetchModule
        const replaced: string[] = []
        const createGraph = () => new NativeServerGraph(environment, fetchModule.bind(environment), directories, runtime, [...replaced])
        let graph = createGraph()
        /** The graph of the latest server, once its entry is known. */
        const getPreparedGraph = async (): Promise<NativeServerGraph> => {
          const current = graph
          await Promise.race([current.prepared, current.replaced])
          return current === graph ? current : getPreparedGraph()
        }

        const send = environment.hot.send.bind(environment.hot) as (...args: unknown[]) => void
        environment.hot.send = (...args: unknown[]) => {
          const payload = args[0] as string | { type?: string, triggeredBy?: string }
          // only the importers of a file are evaluated again when it changes, rather than the whole server
          if (typeof payload === 'object' && payload.type === 'full-reload' && !payload.triggeredBy) {
            const previous = graph
            replaced.push(previous.manifest.id)
            graph = createGraph()
            previous.replace()
          }
          send(...args)
        }

        const warmupRequest = environment.warmupRequest
        environment.warmupRequest = async function (url) {
          if (!graph.resolveURL(url)) { await warmupRequest.call(this, url) }
        }

        environment.fetchModule = async function (id, importer, options) {
          if (!await runtime.isEnabled(environment)) {
            return fetchModule.call(this, id, importer, options)
          }
          // a reload can replace the graph in the meantime
          const current = graph
          // another environment can import a package from this one, but only a file or a module of the project is an entry
          if (!importer && !BARE_RE.test(id)) {
            await current.prepare(id)
            const result = await fetchModule.call(this, id, importer, options)
            return 'code' in result ? { ...result, code: genInstall(runtime.loader, current.manifest) + result.code } : result
          }
          if (importer) {
            const url = current.resolveURL(id)
            return url ? { externalize: url, type: 'module' } : fetchModule.call(this, id, importer, options)
          }
          const latest = await getPreparedGraph()
          const wait = genWait(runtime.loader, latest.manifest.id)
          const url = latest.resolveURL(id)
          if (url) {
            return { code: `${wait}__vite_ssr_exportAll__(await import(${JSON.stringify(url)}));`, file: null, id: `\0nuxt-runtime:${id}`, url: id, invalidate: false }
          }
          const result = await fetchModule.call(this, id, importer, options)
          return 'code' in result ? { ...result, code: wait + result.code } : result
        }
      }
    },
  }
}

/** Code that precedes an entry, on the same line, in the format of the module runner. */
function genInstall (loader: string, manifest: NativeManifest): string {
  const source = `export default ${JSON.stringify(manifest)}`
  return `(await __vite_ssr_dynamic_import__(${JSON.stringify(loader)})).install((await __vite_ssr_dynamic_import__(${JSON.stringify(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)})).default);`
}

/** Code that waits for the entry of an environment to provide a manifest. */
function genWait (loader: string, id: string): string {
  return `await (await __vite_ssr_dynamic_import__(${JSON.stringify(loader)})).whenInstalled(${JSON.stringify(id)});`
}

function getServerDirectories (nuxt: Nuxt): string[] {
  const from = [nuxt.options.rootDir, ...nuxt.options.modulesDir, import.meta.url]
  return SERVER_PACKAGES.flatMap((name) => {
    const manifest = resolveModulePath(`${name}/package.json`, { from, try: true })
    if (!manifest) { return [] }
    const root = dirname(realpathSync(manifest))
    return SERVER_DIRS.map(directory => normalize(join(root, directory))).filter(directory => existsSync(directory))
  })
}

/**
 * The modules a server imports that Node can load: the files of its runtime, and the virtual modules
 * they import, unless they can reach a file of the project or anything else that needs Vite.
 *
 * Their state lasts as long as this graph, so a server that starts again needs another.
 */
class NativeServerGraph {
  manifest: NativeManifest

  #environment: DevEnvironment
  #fetchModule: FetchModule
  #directories: string[]
  #runtime: NativeRuntimeApi
  #modules = new Map<string, ServerModule>()
  /** The module each package import stands for. */
  #packages = new Map<string, string>()
  #targets = new Map<string, Promise<ImportTarget | undefined>>()
  #parse!: typeof import('rolldown/utils').parseSync
  #isPrepared = false
  #setEntry!: (entry: string) => void
  /** Resolves once the modules that the entry imports are known. */
  prepared: Promise<void>
  /** Resolves when another server starts. */
  replaced: Promise<void>
  replace!: () => void

  constructor (environment: DevEnvironment, fetchModule: FetchModule, directories: string[], runtime: NativeRuntimeApi, replaces: string[]) {
    this.#environment = environment
    this.#fetchModule = fetchModule
    this.#directories = directories
    this.#runtime = runtime
    this.manifest = {
      id: randomUUID(),
      base: '',
      directories: directories.map(directory => pathToFileURL(directory).href + '/'),
      packages: {},
      modules: {},
      imports: {},
      sources: {},
      ...getDefines(environment),
      replaces,
    }
    this.replaced = new Promise((resolve) => { this.replace = resolve })
    this.prepared = new Promise<string>((resolve) => { this.#setEntry = resolve }).then(entry => this.#crawl(this.#toModuleId(entry))).catch((error) => {
      logger.debug('Loading the server runtime with Vite.', error)
      this.#modules.clear()
    }).then(() => { this.#isPrepared = true })
  }

  /** Find the modules that `entry` imports. */
  prepare (entry: string): Promise<void> {
    this.#setEntry(entry)
    return this.prepared
  }

  /** The URL to load with Node for an id requested by a module runner, unless it is loaded with Vite. */
  resolveURL (id: string): string | undefined {
    // the server that this one replaces can still request modules
    if (!this.#isPrepared) { return }
    const module = this.#toModuleId(id)
    return this.#modules.get(module)?.isNative ? this.#toURL(module) : undefined
  }

  #toModuleId (url: string): string {
    if (url.startsWith('/@id/')) { return url.slice('/@id/'.length).replace('__x00__', '\0') }
    if (this.#packages.has(url)) { return this.#packages.get(url)! }
    let path = url.replace(QUERY_RE, '')
    if (path.startsWith('file://')) {
      path = fileURLToPath(path)
    } else if (path.startsWith('/@fs/')) {
      path = path.slice(path[6] === ':' ? 5 : 4)
    }
    return [normalize(path), join(this.#environment.config.root, path)].find(path => this.#isServerFile(path) && existsSync(path)) ?? url
  }

  #isServerFile (path: string): boolean {
    return RUNTIME_FILE_RE.test(path) && this.#directories.some(directory => isWithinDir(path, directory))
  }

  #toURL (id: string): string {
    const url = this.#isServerFile(id) ? pathToFileURL(id).href : `nuxt-runtime-code:${encodeURIComponent(id)}`
    return `${url}?nuxt-runtime=${this.manifest.id}`
  }

  async #crawl (entry: string): Promise<void> {
    this.#parse = (await import('rolldown/utils')).parseSync

    let batch = new Set([entry])
    while (batch.size) {
      const next = new Set<string>()
      await Promise.all([...batch].map(async (id) => {
        const module: ServerModule = { isNative: true, specifiers: new Map(), imports: [] }
        this.#modules.set(id, module)
        module.isNative = await this.#read(id, module).catch(() => false)
        for (const imported of module.imports) {
          if (!this.#modules.has(imported)) { next.add(imported) }
        }
      }))
      batch = next
    }

    this.#exclude()
    for (const [id, { isNative, specifiers }] of this.#modules) {
      if (!isNative) {
        delete this.manifest.modules[id]
      } else if (specifiers.size) {
        this.manifest.imports![this.#isServerFile(id) ? pathToFileURL(id).href : id] = Object.fromEntries([...specifiers].map(([specifier, target]) => [specifier, 'url' in target ? target.url : this.#toURL(target.module)]))
      }
    }
  }

  /** Read what a module imports. Resolves to whether Node can load it, if it can load the modules it imports. */
  async #read (id: string, module: ServerModule): Promise<boolean> {
    if (RELOADED_MODULES.has(id)) { return false }

    const isFile = this.#isServerFile(id)
    const source = isFile ? await this.#readFile(id) : await this.#loadModule(id)
    if (source === undefined) { return false }

    const code = await this.#runtime.transform(this.#environment, source, id, plugin => !VITE_PLUGIN_RE.test(plugin.name))
    if (!isFile) {
      this.manifest.modules[id] = { code, names: [], request: '', isLazy: false }
    } else if (code !== source) {
      this.manifest.sources[pathToFileURL(id).href] = code
    }

    const results = await Promise.all(parseImports(this.#parse, code, id).map(({ id: specifier }) => this.#addImport(id, specifier, module)))
    return !results.includes(false) && !VITE_ONLY_RE.test(code)
  }

  async #readFile (path: string): Promise<string> {
    const code = await readFile(path, 'utf8')
    return path.endsWith('.ts') ? stripTypeScriptTypes(code) : code
  }

  async #loadModule (id: string): Promise<string | undefined> {
    const loaded = await this.#environment.pluginContainer.load(id)
    return typeof loaded === 'string' ? loaded : loaded?.code
  }

  /** Resolves to whether Node may be able to load the import. */
  async #addImport (importer: string, specifier: string, { imports, specifiers }: ServerModule): Promise<boolean> {
    if (isBuiltin(specifier)) { return true }
    if (specifier[0] === '.' && this.#isServerFile(importer)) {
      const path = resolve(dirname(importer), specifier)
      const file = RUNTIME_FILE_SUFFIXES.map(suffix => path + suffix).find(path => this.#isServerFile(path) && existsSync(path))
      if (file) { imports.push(file) }
      return !!file
    }

    // files of one package resolve an import in the same way
    const key = `${this.#directories.find(directory => isWithinDir(importer, directory)) ?? importer}\0${specifier}`
    let resolving = this.#targets.get(key)
    if (!resolving) { this.#targets.set(key, resolving = this.#resolve(specifier, importer)) }
    const target = await resolving
    if (!target) { return false }
    specifiers.set(specifier, target)
    if ('module' in target) { imports.push(target.module) }
    return true
  }

  async #resolve (specifier: string, importer: string): Promise<ImportTarget | undefined> {
    const resolved = specifier && await this.#environment.pluginContainer.resolveId(specifier, importer)
    if (!resolved) { return }
    const id = resolved.id.startsWith('file://') ? normalize(fileURLToPath(resolved.id)) : resolved.id.replace(QUERY_RE, '')
    if (this.#isServerFile(id) || !isAbsolute(id) || !existsSync(id)) {
      if (BARE_RE.test(specifier)) { this.#packages.set(specifier, id) }
      return { module: id }
    }

    const url = this.#runtime.resolveURL(this.#environment, id)
    if (url !== undefined) { return url ? { url } : undefined }
    // the environment may transform a package
    const result = BARE_RE.test(specifier) && await this.#fetchModule(specifier, importer)
    if (result && 'externalize' in result) { return { url: result.externalize } }
  }

  /** Leave a module to Vite if it imports one that is. */
  #exclude (): void {
    const importers = new Map<string, string[]>()
    for (const [id, { imports }] of this.#modules) {
      for (const imported of imports) { importers.set(imported, [...importers.get(imported) ?? [], id]) }
    }
    const excluded = [...this.#modules].filter(([, { isNative }]) => !isNative).map(([id]) => id)
    for (const id of excluded) {
      for (const importer of importers.get(id) ?? []) {
        const module = this.#modules.get(importer)!
        if (module.isNative) {
          module.isNative = false
          excluded.push(importer)
        }
      }
    }
  }
}
