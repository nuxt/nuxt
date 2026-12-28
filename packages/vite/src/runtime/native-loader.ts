import { readFileSync, statSync } from 'node:fs'
import { registerHooks, stripTypeScriptTypes } from 'node:module'
import type { LoadHookSync, ResolveHookSync } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { NativeManifest, NativeModule } from '@nuxt/kit/internal'

type Namespace = Record<string, unknown>
type LoadWithVite = (id: string) => Promise<Namespace>

interface Runtime {
  manifest: NativeManifest
  load?: LoadWithVite
  onFailure?: () => void
  /** The function that creates the app, from the latest entry. */
  createApp?: (...args: unknown[]) => unknown
  /** Whether runtime files could not be evaluated, which Node does not retry. */
  hasFailed?: boolean
  /** Sets the exports of each binding that has been imported, by the id of its module. */
  bindings: Map<string, (namespace: Namespace) => void>
  /** The namespace of each module loaded with Node that has a binding. */
  namespaces: Map<string, Namespace>
  /** Bindings whose module was not evaluated yet when they were created, because of an import cycle. */
  uninitialized: Array<() => void>
  /** The number of times each module that is imported dynamically has failed to load. */
  failures: Map<string, number>
  updates: number
  /** The errors of modules that could not be replaced. */
  errors: Map<string, unknown>
  pendingUpdate: Promise<unknown>
}

const MODULE_PREFIX = 'nuxt-runtime:'
const CODE_PREFIX = 'nuxt-runtime-code:'
/** The module that provides the function which creates the app. */
const ENTRY_ID = 'nuxt/internal/entry'
const APP_ENTRY_ID = '#app/entry'

const QUERY_RE = /\?.*$/
const RUNTIME_ID_RE = /[?&]nuxt-runtime=([\w-]+)/
const EXTENSION_RE = /\.(?:m?js|ts|json)$/
const ABSOLUTE_RE = /^(?:\/|[a-z]:[\\/])/i
const EXTENSIONS = ['.mjs', '.js', '.ts', '/index.mjs', '/index.js', '/index.ts']

const runtimes = new Map<string, Runtime>()
const waiting = new Map<string, Array<() => void>>()
/** The ids of servers that others have replaced, whether or not they were installed. */
const replaced = new Set<string>()
let hooks: ReturnType<typeof registerHooks> | undefined

/** Load the runtime files listed in `manifest` with Node. */
export function install (manifest: NativeManifest): void {
  if (runtimes.has(manifest.id)) { return }
  hooks ??= registerHooks({ resolve, load: loadSource })
  runtimes.set(manifest.id, { manifest, bindings: new Map(), namespaces: new Map(), uninitialized: [], failures: new Map(), updates: 0, errors: new Map(), pendingUpdate: Promise.resolve() })
  for (const id of manifest.replaces ?? []) { replaced.add(id) }
  for (const [id, callbacks] of waiting) {
    if (!runtimes.has(id) && !replaced.has(id)) { continue }
    waiting.delete(id)
    for (const callback of callbacks) { callback() }
  }
}

/** Wait for a manifest that another module installs. Rejects if a server is replaced before it has installed its own. */
export async function whenInstalled (id: string): Promise<void> {
  if (!runtimes.has(id) && !replaced.has(id)) {
    await new Promise<void>(resolve => waiting.set(id, [...waiting.get(id) ?? [], resolve]))
  }
  if (!runtimes.has(id)) { throw new Error('The server restarted before it was ready.') }
}

export function uninstall (id: string): void {
  runtimes.delete(id)
  if (!runtimes.size) {
    hooks?.deregister()
    hooks = undefined
  }
}

/** Set how to load a module with Vite, and what to call when runtime files cannot be evaluated. */
export function setLoader (id: string, load: LoadWithVite, onFailure?: () => void): void {
  Object.assign(runtimes.get(id)!, { load, onFailure })
}

/**
 * Load the app, and bind the modules it imports that are loaded with Vite. A module that has not
 * changed since the last call is not evaluated again.
 */
export async function loadApp (id: string): Promise<void> {
  const runtime = runtimes.get(id)!
  const { updates } = runtime
  const { modules } = runtime.manifest
  const entry = modules[APP_ENTRY_ID]
  try {
    await import(withRuntime(typeof entry === 'string' ? entry : MODULE_PREFIX + encodeURIComponent(APP_ENTRY_ID), id))
  } catch (error) {
    runtime.hasFailed = true
    runtime.onFailure?.()
    throw error
  }
  await runtime.pendingUpdate
  for (const error of runtime.errors.values()) { throw error }
  for (const set of runtime.uninitialized.splice(0)) { set() }

  const bound = new Set<string>()
  for (;;) {
    // evaluating a module can import runtime files with further bindings
    const next = [...runtime.bindings].filter(([id]) => !bound.has(id) && (modules[id] as NativeModule).code === undefined)
    if (!next.length) { break }
    // a module can depend on the side effects of those imported before it
    for (const [id] of next) {
      bound.add(id)
      try {
        await loadWithVite(runtime, id)
      } catch (error) {
        if (!(modules[id] as NativeModule).isLazy) { throw error }
        // only the code that imports it depends on it
        retryLazy(runtime, id)
      }
    }
  }
  // modules can change while others are loading
  if (runtime.updates !== updates) { await loadApp(id) }
}

export function hasFailed (id: string): boolean {
  return !!runtimes.get(id)?.hasFailed
}

/** Replace modules that have changed, in order, and those that could not be replaced before. */
export function update (id: string, modules: NativeManifest['modules']): void {
  const runtime = runtimes.get(id)
  if (!runtime) { return }
  Object.assign(runtime.manifest.modules, modules)
  const suffix = `&update=${++runtime.updates}`
  const { bindings, errors, manifest, namespaces } = runtime
  runtime.pendingUpdate = runtime.pendingUpdate.then(async () => {
    for (const module of new Set([...Object.keys(modules), ...errors.keys()])) {
      const value = manifest.modules[module]!
      errors.delete(module)
      if (typeof value === 'string') { continue }
      if (value.code === undefined) {
        namespaces.delete(module)
      } else if (bindings.has(module)) {
        try {
          const namespace = await import(withRuntime(CODE_PREFIX + encodeURIComponent(module), id) + suffix)
          namespaces.set(module, namespace)
          bindings.get(module)!(namespace)
        } catch (error) {
          errors.set(module, error)
        }
      }
    }
    // a module can export a binding of another, so each pass reaches one more level
    for (let pass = 0; pass < namespaces.size; pass++) {
      for (const [module, namespace] of namespaces) { bindings.get(module)!(namespace) }
    }
  }).catch(error => console.error(error))
}

/** Create a binding. Called by the modules generated in `genBinding`. */
export function register (id: string, module: string, set: (namespace: Namespace) => void, initial?: () => Namespace): void {
  const runtime = runtimes.get(id)!
  const bind = module === ENTRY_ID ? (namespace: Namespace) => set(bindApp(id, namespace)) : set
  // a module that has failed to load has a binding for each attempt, and code can keep any of them
  const previous = runtime.bindings.get(module)
  runtime.bindings.set(module, previous
    ? (namespace) => {
        previous(namespace)
        bind(namespace)
      }
    : bind)
  if (!initial) { return }
  const initialize = () => {
    bind(initial())
    runtime.namespaces.set(module, initial())
  }
  try {
    initialize()
  } catch {
    runtime.uninitialized.push(initialize)
  }
}

/** Load a module with Vite and set its binding, unless an update has Node load it in the meantime. */
async function loadWithVite (runtime: Runtime, module: string): Promise<void> {
  const { modules } = runtime.manifest
  const namespace = await runtime.load!((modules[module] as NativeModule).request)
  if ((modules[module] as NativeModule).code === undefined) {
    runtime.bindings.get(module)!(namespace)
  } else {
    await runtime.pendingUpdate
  }
}

/** Set the exports of a binding that is imported dynamically, which is after the others are set. */
export async function bindLazy (id: string, module: string): Promise<void> {
  const runtime = runtimes.get(id)!
  try {
    await loadWithVite(runtime, module)
  } catch (error) {
    retryLazy(runtime, module)
    throw error
  }
}

/** Create a new binding the next time a module is imported dynamically, as Node does not evaluate one that failed again. */
function retryLazy ({ failures }: Runtime, module: string): void {
  failures.set(module, (failures.get(module) ?? 0) + 1)
}

/** Create each app with the latest version of the modules it uses. */
function bindApp (id: string, module: Namespace): Namespace {
  if (typeof module.default !== 'function') { return module }
  const runtime = runtimes.get(id)!
  runtime.createApp = module.default as Runtime['createApp']
  // loading the app can replace the function
  return { ...module, default: (...args: unknown[]) => loadApp(id).then(() => runtime.createApp!(...args)) }
}

function withRuntime (url: string, id: string): string {
  return `${url}?nuxt-runtime=${id}`
}

function getRuntime (url: string | undefined): Runtime | undefined {
  const id = url?.match(RUNTIME_ID_RE)?.[1]
  return id ? runtimes.get(id) : undefined
}

function getVirtualId (url: string): string {
  return decodeURIComponent(url.slice(url.indexOf(':') + 1).replace(QUERY_RE, ''))
}

function toFile (url: string): string {
  if (EXTENSION_RE.test(url)) { return url }
  const extension = EXTENSIONS.find(extension => statSync(fileURLToPath(url + extension), { throwIfNoEntry: false })?.isFile())
  return url + (extension ?? '')
}

const resolve: ResolveHookSync = (specifier, context, nextResolve) => {
  if (RUNTIME_ID_RE.test(specifier)) {
    return { url: specifier, format: 'module', shortCircuit: true }
  }
  const parent = context.parentURL
  const runtime = getRuntime(parent)
  if (!parent || !runtime) {
    return nextResolve(specifier, context)
  }

  const { id, base, directories, packages, modules, imports } = runtime.manifest
  const imported = imports?.[parent.startsWith('file:') ? parent.replace(QUERY_RE, '') : getVirtualId(parent)]?.[specifier]
  if (imported) {
    return RUNTIME_ID_RE.test(imported) ? { url: imported, format: 'module', shortCircuit: true } : nextResolve(imported, context)
  }
  const parentURL = parent.startsWith('file:') ? parent.replace(QUERY_RE, '') : base
  // Node resolves links, and the `nuxt` package can import its own files by name
  const resolveWithNode = (specifier: string) => {
    const resolved = nextResolve(specifier, { ...context, parentURL })
    return directories.some(directory => resolved.url.startsWith(directory))
      ? { url: withRuntime(resolved.url, id), format: 'module' as const, shortCircuit: true }
      : resolved
  }
  const resolveFile = (url: string) => resolveWithNode(toFile(url.replace(QUERY_RE, '')))

  if (specifier.startsWith('file:')) { return resolveFile(specifier) }
  if (specifier[0] === '.') { return resolveFile(new URL(specifier, parentURL).href) }
  if (ABSOLUTE_RE.test(specifier)) { return resolveFile(pathToFileURL(specifier).href) }

  const module = modules[specifier]
  if (typeof module === 'string') { return resolveFile(module) }
  if (module) {
    const failures = runtime.failures.get(specifier)
    return { url: withRuntime(MODULE_PREFIX + encodeURIComponent(specifier), id) + (failures ? `&retry=${failures}` : ''), format: 'module', shortCircuit: true }
  }
  return resolveWithNode(packages[specifier] ?? specifier)
}

const loadSource: LoadHookSync = (url, context, nextLoad) => {
  const runtime = getRuntime(url)
  if (!runtime) { return nextLoad(url, context) }

  const { manifest } = runtime
  let source: string
  if (url.startsWith(MODULE_PREFIX)) {
    source = genBinding(getVirtualId(url), manifest)
  } else if (url.startsWith(CODE_PREFIX)) {
    const { code } = manifest.modules[getVirtualId(url)] as NativeModule
    source = genConstants(code!, manifest) + code
  } else {
    const file = url.replace(QUERY_RE, '')
    const path = fileURLToPath(file)
    const code = manifest.sources[file] ?? (path.endsWith('.ts') ? stripTypeScriptTypes(readFileSync(path, 'utf8')) : readFileSync(path, 'utf8'))
    // stack traces and debuggers use this in place of the URL, which has a query
    source = `${genConstants(code, manifest)}${code}\n//# sourceURL=${file}`
  }
  return { format: 'module', source, shortCircuit: true }
}

/** Statements that define the constants `code` uses, on one line so that they only move the code on the first. */
function genConstants (code: string, { meta, constants }: NativeManifest): string {
  let statements = ''
  if (code.includes('import.meta.')) {
    for (const name in meta) { statements += `import.meta.${name}=${meta[name]};` }
  }
  for (const name in constants) {
    if (code.includes(name)) { statements += `const ${name}=${constants[name]};` }
  }
  return statements
}

/** A module whose exports are set each time the module it stands for is evaluated. */
function genBinding (module: string, { id, modules }: NativeManifest): string {
  const { names, code, isLazy } = modules[module] as NativeModule
  const args = [JSON.stringify(id), JSON.stringify(module), `module => { ${names.map((name, index) => `_${index} = module[${JSON.stringify(name)}]`).join('; ')} }`]
  const lines = [
    `import { bindLazy, register } from ${JSON.stringify(import.meta.url)}`,
    ...names.map((_, index) => `let _${index}`),
    `export { ${names.map((name, index) => `_${index} as ${name}`).join(', ')} }`,
  ]
  if (code !== undefined) {
    lines.push(`import * as initial from ${JSON.stringify(withRuntime(CODE_PREFIX + encodeURIComponent(module), id))}`)
    args.push('() => initial')
  }
  lines.push(`register(${args.join(', ')})`)
  if (code === undefined && isLazy) {
    lines.push(`await bindLazy(${JSON.stringify(id)}, ${JSON.stringify(module)})`)
  }
  return lines.join('\n')
}
