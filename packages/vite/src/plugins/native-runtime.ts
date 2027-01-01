import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { readFile, readdir, rm } from 'node:fs/promises'
import * as nodeModule from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveModulePath } from 'exsolve'
import { dirname, isAbsolute, join, normalize, resolve } from 'pathe'
import { logger } from '@nuxt/kit'
import { NATIVE_RUNTIME_PLUGIN, RUNTIME_FILE_RE, RUNTIME_FILE_SUFFIXES, getDefines, isInsideNodeModules, isWithinDir, parseImports, useServerBuild } from '@nuxt/kit/internal'
import type { NativeEnvironment, NativeManifest, NativeModule, NativeRuntimeApi, RuntimeImport } from '@nuxt/kit/internal'
import type { DevEnvironment, FetchResult, Plugin, ViteDevServer } from 'vite'
import type { Nuxt } from '@nuxt/schema'

import { distDir } from '../dirs.ts'
import { BARE_SPECIFIER_RE } from './ssr-external-resolve.ts'
import { runsServerInNode } from '../utils/dev-runner.ts'
import { createManifestsDir, removeManifest, removeStaleManifests, writeManifest } from '../utils/native-manifest.ts'
import { getHookSource, getRuntimeImports, parseExports, transformWithPlugins } from '../utils/runtime-modules.ts'
import type { WarmupOptions } from '../utils/warmup.ts'

/** Directories of the `nuxt` package whose files are used to respond to requests that do not create the app. */
const SERVER_DIRS = ['runtime/server', 'server']

const UPDATE_EVENT = 'nuxt:native-runtime:update'
const FAILED_EVENT = 'nuxt:native-runtime:failed'

const QUERY_RE = /\?.*$/
const VERSION_QUERY_RE = /\?v=[\w.-]+$/
const ALIAS_RE = /^(?:#|nuxt\/)/
const PACKAGE_NAME_RE = /^(?:@[^/]+\/)?[^/]+/
const NODE_MODULES_PACKAGE_RE = /^.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//
const IDENTIFIER_RE = /^[a-z_$][\w$]*$/i
const COMPUTED_IMPORT_RE = /\bimport\(\s*(?:\/\*[^*]*\*\/\s*)*[^\s"'/]/
/** A path of a runtime file, in the source of a plugin. */
const RUNTIME_PATH_RE = /nuxt(?:-nightly)?[\\/]+dist/

/** A package Vite may inline, which has to be shared with runtime files. */
const SHARED_PACKAGE = '@unhead/vue'
const SHARED_PACKAGE_RE = /\/node_modules\/@unhead\/vue\//

/** Plugins of Nuxt that change runtime files. */
const RUNTIME_TRANSFORMS = new Set(['unctx:transform', '@unhead/create-head-transform'])

type FetchModule = DevEnvironment['fetchModule']

const runtimes = new WeakMap<DevEnvironment, NativeRuntime>()

/** The modules to transform before the first request: those that runtime files load with Vite, but not the files. */
export async function getNativeWarmup (environment: DevEnvironment): Promise<Pick<WarmupOptions, 'urls' | 'exclude'> | undefined> {
  const runtime = runtimes.get(environment)
  if (!runtime || !await runtime.isEnabled()) { return }
  const modules = Object.values(runtime.manifest.modules).flatMap(module => typeof module === 'object' && module.code === undefined ? module : [])
  return {
    urls: modules.sort((a, b) => Number(a.isLazy) - Number(b.isLazy)).map(module => module.request),
    exclude: url => !!runtime.resolveURL(environment, url),
  }
}

interface ModuleNode {
  module: NativeModule
  /** The id the module is loaded with, unless it is a file. */
  resolvedId?: string
  code?: string
  exports: string[]
  /** The other modules `code` imports. */
  imports: RuntimeImport[]
  /** Whether everything else `code` imports can be loaded with Node. */
  isSelfContained: boolean
}

/**
 * Load the runtime files of Nuxt with Node in dev, rather than transforming them, in each
 * environment that evaluates server code in Node.
 *
 * The virtual modules they import are loaded with Node too, unless they can reach a file of the
 * project. Those are loaded with Vite, and runtime files import a binding that is set before each
 * app is created.
 */
export function NativeRuntimePlugin (nuxt: Nuxt): Plugin | undefined {
  if (!nuxt.options.dev || !nuxt.options.experimental.nativeDevRuntime || !nodeModule.registerHooks) { return }

  const loader = pathToFileURL(resolveModulePath(resolve(distDir, 'runtime/native-loader'), { extensions: ['.ts', '.mjs', '.js'] })).href

  const importLoader = () => import(loader) as Promise<typeof import('../runtime/native-loader.ts')>
  let server: ViteDevServer | undefined
  let runtime: NativeRuntime | undefined
  let environments: DevEnvironment[] = []
  const manifestsDir = createManifestsDir()
  const writes = new Set<Promise<void>>()
  let isClosed = false
  const api: NativeRuntimeApi = {
    loader,
    manifestsDir,
    isEnabled: async environment => !!runtime && environments.some(({ config }) => config === environment.config) && await runtime.isEnabled(),
    resolveURL: (environment, id) => runtime?.resolveURL(environment, id),
    writeManifest: async (manifest) => {
      if (isClosed) { return }
      const write = writeManifest(manifestsDir, manifest)
      writes.add(write)
      await write.finally(() => writes.delete(write))
    },
    removeManifest: id => removeManifest(manifestsDir, id),
    transform: transformWithPlugins,
    refresh: async () => !!await runtime?.refresh(),
    watch: (directories) => {
      const sources = directories.filter(directory => !isInsideNodeModules(directory))
      if (!server || !sources.length) { return }
      server.watcher.add(sources)
      server.watcher.on('change', async (path: string) => {
        const file = normalize(path)
        if (RUNTIME_FILE_RE.test(file) && sources.some(directory => isWithinDir(file, directory)) && await runtime?.isEnabled()) {
          await nuxt.callHook('restart')
        }
      })
    },
  }

  return {
    name: NATIVE_RUNTIME_PLUGIN,
    api,
    configureServer (devServer) {
      server = devServer
      const { ssr } = server.environments
      // Vitest only mocks modules that are loaded with Vite, and a server that is built separately has its own module runner
      if (!ssr || '__vitest__' in server.environments || useServerBuild(nuxt).buildsSeparately) { return }
      environments = Object.values(server.environments).filter(environment => environment.config.consumer === 'server'
        && environment.config.resolve.noExternal !== true
        && ('runner' in environment || runsServerInNode(nuxt)))
      if (!environments.includes(ssr)) { return }

      let hasFailed = false
      ssr.hot.on(FAILED_EVENT, () => { hasFailed = true })
      const native = runtime = new NativeRuntime(nuxt, ssr, 'runner' in ssr
        // the module runner of Vite does not receive messages when it runs in this process
        ? {
            update: async (id, modules) => (await importLoader()).update(id, modules),
            hasFailed: async id => (await importLoader()).hasFailed(id),
          }
        : {
            update: (_id, data) => ssr.hot.send({ type: 'custom', event: UPDATE_EVENT, data }),
            hasFailed: () => hasFailed,
          }, api.writeManifest)
      runtimes.set(ssr, native)
      api.watch(native.directories)
      nuxt.hook('app:templatesGenerated', async () => { await native.refresh() })
      nuxt.hook('close', async () => {
        isClosed = true
        await Promise.allSettled(writes)
        await rm(manifestsDir, { recursive: true, force: true })
        if ('runner' in ssr) {
          const { uninstall } = await importLoader()
          uninstall(native.manifest.id, manifestsDir)
        }
      })

      for (const environment of environments) {
        const fetchModule = environment.fetchModule
        const warmupRequest = environment.warmupRequest
        environment.warmupRequest = async function (url) {
          if (!await native.isEnabled() || !native.resolveURL(environment, url)) { await warmupRequest.call(this, url) }
        }
        environment.fetchModule = async function (id, importer, options) {
          if (!await native.isEnabled()) {
            return fetchModule.call(this, id, importer, options)
          }
          if (id === loader) {
            return { externalize: loader, type: 'module' }
          }
          const url = importer && native.resolveURL(environment, id)
          if (url) {
            return { externalize: url, type: 'module' }
          }
          const result = await fetchModule.call(this, id, importer, options)
          // another environment can import a package from this one, but only a file or a module of the project is an entry
          if (!importer && !BARE_SPECIFIER_RE.test(id) && 'code' in result) {
            return { ...result, code: genInstall(api, native.manifest.id, environment === ssr, nuxt.options.ssr) + result.code }
          }
          return result
        }
      }
      // the server starts in the meantime
      void native.isEnabled()
      void removeStaleManifests().catch(() => {})
    },
  }
}

/** Code that precedes an entry, on the same line, in the format of the module runner. */
function genInstall ({ loader, manifestsDir }: NativeRuntimeApi, runtimeId: string, isSSR: boolean, preload: boolean): string {
  const id = JSON.stringify(runtimeId)
  const statements = [
    `const __nuxtRuntime = await __vite_ssr_dynamic_import__(${JSON.stringify(loader)})`,
    `__nuxtRuntime.install(${JSON.stringify(manifestsDir)})`,
  ]
  if (isSSR) {
    statements.push(
      `__nuxtRuntime.setLoader(${id}, id => __vite_ssr_dynamic_import__(id), () => __vite_ssr_import_meta__.hot?.send(${JSON.stringify(FAILED_EVENT)}))`,
      `__vite_ssr_import_meta__.hot?.on(${JSON.stringify(UPDATE_EVENT)}, modules => __nuxtRuntime.update(${id}, modules))`,
    )
    if (preload) { statements.push(`__nuxtRuntime.loadApp(${id}).catch(() => {})`) }
  }
  return statements.join(';') + ';'
}

/** The process that evaluates runtime files. */
interface RuntimeHost {
  update: (id: string, modules: NativeManifest['modules']) => void | Promise<void>
  /** Whether runtime files could not be evaluated, in which case the server has to start again. */
  hasFailed: (id: string) => boolean | Promise<boolean>
}

class NativeRuntime {
  manifest: NativeManifest

  #environment: DevEnvironment
  #fetchModule: FetchModule
  #host: RuntimeHost
  #writeManifest: NativeRuntimeApi['writeManifest']
  #restart: () => void
  #isRestarting = false
  #nuxtDir: string
  directories: string[]
  #serverDirectories: string[]
  #prepared: Promise<boolean> | undefined
  #refreshing: Promise<void> | undefined
  #nextRefresh: Promise<void> | undefined
  #nodes = new Map<string, ModuleNode>()
  /** The names imported from each module. */
  #names = new Map<string, Set<string>>()
  /** The names each module exported when Node could first load it, as the exports of a binding cannot change. */
  #exports = new Map<string, Set<string>>()
  #pending = new Set<string>()
  /** Modules with at least one static import. */
  #staticModules = new Set<string>()
  #files = new Map<string, { imports: RuntimeImport[], isComputed: boolean }>()
  /** Runtime files that are loaded with Vite. */
  #excluded = new Set<string>()
  #dependencies = new Set<string>()
  /** The module the server reads its runtime config from, which is only set up in the server itself. */
  #runtimeConfig: string | undefined
  #parse!: typeof import('rolldown/utils').parseSync

  constructor (nuxt: Nuxt, environment: DevEnvironment, host: RuntimeHost, writeManifest: NativeRuntimeApi['writeManifest']) {
    this.#environment = environment
    this.#writeManifest = writeManifest
    this.#fetchModule = environment.fetchModule.bind(environment)
    this.#host = host
    // the app may still be generating, which a restart waits for
    this.#restart = () => {
      if (this.#isRestarting) { return }
      this.#isRestarting = true
      void nuxt.callHook('restart')
    }
    this.#runtimeConfig = useServerBuild(nuxt).runtime?.runtimeConfig
    this.#nuxtDir = dirname(nuxt.options.appDir)
    this.#serverDirectories = SERVER_DIRS.map(dir => resolve(this.#nuxtDir, dir))
    const featureDirectories = readdirSync(this.#nuxtDir).map(name => join(this.#nuxtDir, name, 'runtime')).filter(directory => existsSync(directory))
    this.directories = [resolve(nuxt.options.appDir), ...featureDirectories, ...this.#serverDirectories]
    this.manifest = {
      id: randomUUID(),
      base: pathToFileURL(join(nuxt.options.appDir, 'index')).href,
      directories: this.directories.map(directory => pathToFileURL(directory).href + '/'),
      packages: {},
      modules: {},
      sources: {},
      meta: {},
      constants: {},
    }
  }

  isEnabled (): Promise<boolean> {
    return this.#prepared ??= this.#prepare().catch((error) => {
      logger.debug('Loading the runtime files of Nuxt with Vite.', error)
      return false
    })
  }

  #isRuntimeFile (file: string): boolean {
    return RUNTIME_FILE_RE.test(file) && this.directories.some(directory => isWithinDir(file, directory))
  }

  /** The URL to load with Node for an id requested by a module runner, or `false` for a runtime file that is loaded with Vite. */
  resolveURL (environment: NativeEnvironment, id: string): string | false | undefined {
    const url = id.replace(VERSION_QUERY_RE, '')
    if (url.includes('?')) { return }
    let path = url
    if (url.startsWith('file://')) {
      path = fileURLToPath(url)
    } else if (url.startsWith('/@fs/')) {
      path = url.slice(url[6] === ':' ? 5 : 4)
    }
    for (const file of [normalize(path), join(environment.config.root, path)]) {
      if (SHARED_PACKAGE_RE.test(file) && RUNTIME_FILE_RE.test(file) && existsSync(file)) { return pathToFileURL(file).href }
      if (this.#isRuntimeFile(file)) { return !this.#excluded.has(file) && `${pathToFileURL(file).href}?nuxt-runtime=${this.manifest.id}` }
    }
  }

  async #prepare (): Promise<boolean> {
    // a plugin that looks for a runtime file by its path may change it
    if (this.#environment.plugins.some(plugin => plugin.transform && !RUNTIME_TRANSFORMS.has(plugin.name) && RUNTIME_PATH_RE.test(getHookSource(plugin.transform)))) {
      logger.debug('Loading the runtime files of Nuxt with Vite, as a plugin transforms them.')
      return false
    }

    this.#parse = (await import('rolldown/utils')).parseSync
    const { dependencies, peerDependencies } = JSON.parse(await readFile(resolve(this.#nuxtDir, '../package.json'), 'utf8'))
    this.#dependencies = new Set(Object.keys({ ...dependencies, ...peerDependencies }))

    const packages = new Set<string>()
    await Promise.all(this.directories.map(async (directory) => {
      const names = await readdir(directory, { recursive: true }).catch(() => [])
      await Promise.all(names.filter(name => RUNTIME_FILE_RE.test(name)).map(async (name) => {
        const path = join(directory, name)
        const contents = await readFile(path, 'utf8')
        const source = path.endsWith('.ts') ? nodeModule.stripTypeScriptTypes(contents) : contents
        const code = await transformWithPlugins(this.#environment, source, path, plugin => RUNTIME_TRANSFORMS.has(plugin.name))
        if (code !== source) { this.manifest.sources[pathToFileURL(path).href] = code }

        const imports = getRuntimeImports(code)
        this.#files.set(path, { imports, isComputed: COMPUTED_IMPORT_RE.test(code) })
        for (const { id, names, isDynamic } of imports) {
          if (ALIAS_RE.test(id)) {
            this.#request(id, names, isDynamic)
          } else if (id[0] !== '.' && !id.startsWith('node:') && !isAbsolute(id)) {
            packages.add(id)
          }
        }
      }))
    }))

    Object.assign(this.manifest, getDefines(this.#environment))

    await this.#addPending()
    this.#classify()
    this.#exclude()

    const importer = fileURLToPath(this.manifest.base)
    const inlined = await Promise.all([...packages].map(async (id) => {
      if (id.startsWith(SHARED_PACKAGE)) {
        const resolved = await this.#environment.pluginContainer.resolveId(id, importer)
        if (resolved) { this.manifest.packages[id] = pathToFileURL(resolved.id.replace(QUERY_RE, '')).href }
        return false
      }
      // an optional dependency is only imported by the features that need it
      const result: FetchResult | undefined = await this.#fetchModule(id, importer).catch(() => undefined)
      if (result && 'externalize' in result) { this.manifest.packages[id] = result.externalize }
      return !!result && !('externalize' in result)
    }))
    // Node would load another copy of a package that is loaded with Vite
    if (inlined.includes(true)) { return false }
    await this.#writeManifest(this.manifest)
    return true
  }

  /**
   * Leave a file to Vite if it imports a path that is only known when it runs, or if it uses a module
   * loaded with Vite outside of the app, along with each file that imports it.
   */
  #exclude () {
    const importers = new Map<string, string[]>()
    const queue: string[] = []
    for (const [path, { imports, isComputed }] of this.#files) {
      const isServer = this.#serverDirectories.some(directory => isWithinDir(path, directory))
      let isExcluded = isComputed
      for (const { id } of imports) {
        const module = this.manifest.modules[id]
        if (typeof module === 'object') {
          isExcluded ||= isServer && module.code === undefined
          continue
        }
        const target = module ? fileURLToPath(module) : id[0] === '.' ? resolve(dirname(path), id) : undefined
        const file = target && RUNTIME_FILE_SUFFIXES.map(suffix => normalize(target + suffix)).find(file => this.#files.has(file))
        if (file) { importers.set(file, [...importers.get(file) ?? [], path]) }
      }
      if (isExcluded) { queue.push(path) }
    }
    for (const path of queue) {
      if (this.#excluded.has(path)) { continue }
      this.#excluded.add(path)
      queue.push(...importers.get(path) ?? [])
    }
  }

  /** Update the modules whose code depends on what has changed. Resolves to whether the dev server restarts instead. */
  async refresh (): Promise<boolean> {
    if (!this.#prepared || !await this.#prepared) { return false }
    // a change can arrive while the previous one is being handled
    await (this.#nextRefresh ??= Promise.resolve(this.#refreshing).then(() => {
      this.#nextRefresh = undefined
      return this.#refreshing = this.#refresh().catch(error => logger.debug('Could not update the runtime modules of Nuxt.', error))
    }))
    return this.#isRestarting
  }

  async #refresh (): Promise<void> {
    const aliases = new Set(Object.keys(this.manifest.modules))
    await Promise.all([...this.#nodes.values()].map(async (node) => {
      if (!node.resolvedId) { return }
      try {
        this.#setCode(node, await this.#loadCode(node.resolvedId))
      } catch (error) {
        logger.debug(`Could not load \`${node.resolvedId}\`.`, error)
      }
    }))
    await this.#addPending()
    const previous = new Map([...this.#nodes].map(([id, { module }]) => [id, module.code]))
    this.#classify()
    const isMissingExport = [...this.#exports].some(([id, names]) => this.#nodes.get(id)!.module.names.some(name => !names.has(name) && this.#names.get(id)!.has(name)))

    const excluded = this.#excluded.size
    this.#exclude()
    // a file that Node has loaded cannot be loaded with Vite in the same server
    if (isMissingExport || this.#excluded.size !== excluded) {
      this.#restart()
      return
    }

    const changed: NativeManifest['modules'] = {}
    for (const [id, module] of Object.entries(this.manifest.modules)) {
      if (typeof module === 'string' && !aliases.has(id)) { changed[id] = module }
    }
    const affected = new Set([...this.#nodes].filter(([id, { module }]) => module.code !== previous.get(id)).map(([id]) => id))
    // a module can compute a value from those it imports
    for (const id of affected) {
      for (const [importer, { imports, module }] of this.#nodes) {
        if (module.code !== undefined && imports.some(imported => imported.id === id)) { affected.add(importer) }
      }
    }
    /** Add a module after those it imports. */
    const add = (id: string) => {
      if (!affected.delete(id)) { return }
      const { imports, module } = this.#nodes.get(id)!
      for (const imported of imports) { add(imported.id) }
      changed[id] = module
    }
    for (const id of [...affected]) { add(id) }
    if (Object.keys(changed).length) {
      if (await this.#host.hasFailed(this.manifest.id)) {
        this.#restart()
        return
      }
      // for a process that starts later
      await this.#writeManifest(this.manifest).catch(error => logger.debug('Could not write the runtime modules of Nuxt.', error))
      await this.#host.update(this.manifest.id, changed)
    }
  }

  #request (id: string, names: Iterable<string>, isDynamic = false) {
    if (!isDynamic) { this.#staticModules.add(id) }
    let imported = this.#names.get(id)
    if (!imported) {
      this.#names.set(id, imported = new Set())
      this.#pending.add(id)
    }
    for (const name of names) { imported.add(name) }
  }

  /** Add each module imported by a runtime file, and the modules those import in turn. */
  async #addPending (): Promise<void> {
    while (this.#pending.size) {
      const batch = [...this.#pending]
      this.#pending.clear()
      await Promise.all(batch.map(id => this.#addModule(id)))
    }
  }

  async #addModule (id: string): Promise<void> {
    // a module of a feature that is not enabled does not resolve
    const resolved = await this.#environment.pluginContainer.resolveId(id, fileURLToPath(this.manifest.base)).catch(() => null)
    if (!resolved) { return }

    const path = resolved.id.replace(QUERY_RE, '')
    const isFile = isAbsolute(path) && existsSync(path)
    if (isAbsolute(path) && !isFile) { return }
    if (isFile && this.#isRuntimeFile(path)) {
      this.manifest.modules[id] = pathToFileURL(path).href
      return
    }

    const module: NativeModule = {
      isLazy: false,
      names: [],
      request: isFile ? join('/@fs/', resolved.id) : `/@id/${resolved.id.replace('\0', '__x00__')}`,
    }
    const exports = isFile && path.endsWith('.json') ? Object.keys(JSON.parse(await readFile(path, 'utf8'))) : []
    const node: ModuleNode = { module, resolvedId: isFile ? undefined : resolved.id, exports, imports: [], isSelfContained: false }
    this.manifest.modules[id] = module
    this.#nodes.set(id, node)
    if (node.resolvedId) { this.#setCode(node, await this.#loadCode(node.resolvedId)) }
  }

  /** The code of a virtual module, or `undefined` if it has to be loaded with Vite. */
  async #loadCode (resolvedId: string): Promise<string | undefined> {
    const loaded = await this.#environment.pluginContainer.load(resolvedId)
    const code = typeof loaded === 'string' ? loaded : loaded?.code
    if (typeof code !== 'string') { return }
    const transformed = await transformWithPlugins(this.#environment, code, resolvedId, plugin => !plugin.name.startsWith('vite:')).catch(() => undefined)
    return transformed === code ? code : undefined
  }

  #setCode (node: ModuleNode, code: string | undefined) {
    if (node.code === code) { return }
    node.code = code
    node.imports = []
    node.exports = code === undefined ? [] : parseExports(this.#parse, code)
    node.isSelfContained = code !== undefined && !code.includes('import.meta.hot') && !code.includes('__vite_ssr_')
    if (code === undefined) { return }

    for (const imported of parseImports(this.#parse, code)) {
      if (imported.id === this.#runtimeConfig) { node.isSelfContained = false }
      if (ALIAS_RE.test(imported.id)) {
        node.imports.push(imported)
        this.#request(imported.id, imported.names, imported.isDynamic)
        continue
      }
      const file = this.#resolvePath(imported.id)
      if (file && imported.isStar) {
        node.exports.push(...this.#getFileExports(file))
      } else if (!file && !imported.id.startsWith('node:') && !this.#dependencies.has(imported.id.match(PACKAGE_NAME_RE)?.[0] ?? '')) {
        node.isSelfContained = false
      }
    }
  }

  /**
   * Set the code of each module that can be loaded with Node, which is the case unless it can reach
   * a file of the project, and the names each module exports.
   */
  #classify () {
    const native = new Set([...this.#nodes].filter(([, node]) => node.isSelfContained).map(([id]) => id))
    const names = new Map([...this.#nodes].map(([id, { exports }]) => [id, new Set([...this.#names.get(id)!, ...exports])]))
    for (let changed = true; changed;) {
      changed = false
      for (const [id, { imports }] of this.#nodes) {
        for (const { id: source, isStar } of imports) {
          if (native.has(id) && typeof this.manifest.modules[source] !== 'string' && !native.has(source)) {
            native.delete(id)
            changed = true
          }
          for (const name of isStar ? names.get(source) ?? [] : []) {
            if (name !== 'default' && !names.get(id)!.has(name)) {
              names.get(id)!.add(name)
              changed = true
            }
          }
        }
      }
    }
    for (const [id, node] of this.#nodes) {
      node.module.code = native.has(id) ? node.code : undefined
      node.module.isLazy = !this.#staticModules.has(id)
      node.module.names = [...names.get(id)!].filter(name => IDENTIFIER_RE.test(name))
      if (!this.#exports.has(id)) { this.#exports.set(id, new Set(node.module.names)) }
    }
  }

  /** The file an absolute path or URL stands for, when it is a runtime file or part of a dependency of one. */
  #resolvePath (id: string): string | undefined {
    const path = normalize(id.startsWith('file://') ? fileURLToPath(id) : id)
    if (!isAbsolute(path)) { return }
    const file = RUNTIME_FILE_SUFFIXES.map(suffix => path + suffix).find(path => RUNTIME_FILE_RE.test(path) && existsSync(path))
    if (file && (this.#isRuntimeFile(file) || this.#dependencies.has(file.match(NODE_MODULES_PACKAGE_RE)?.[1] ?? ''))) {
      return file
    }
  }

  #getFileExports (file: string): string[] {
    const code = readFileSync(file, 'utf8')
    const reexports = parseImports(this.#parse, code, file).filter(({ isStar }) => isStar).map(({ id }) => this.#resolvePath(id[0] === '.' ? resolve(dirname(file), id) : id))
    return [...parseExports(this.#parse, code, file), ...reexports.flatMap(file => file ? this.#getFileExports(file) : [])].filter(name => name !== 'default')
  }
}
