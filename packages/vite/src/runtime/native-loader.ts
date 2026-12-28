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
  /** Sets the exports of each module loaded with Vite that has been imported, by its id. */
  bindings: Map<string, (namespace: Namespace) => void>
  /** The number of times each module that is imported dynamically has failed to load. */
  failures: Map<string, number>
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
  runtimes.set(manifest.id, { manifest, bindings: new Map(), failures: new Map() })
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

/** Set how to load a module with Vite. */
export function setLoader (id: string, load: LoadWithVite): void {
  runtimes.get(id)!.load = load
}

/**
 * Load the app, and bind the modules it imports that are loaded with Vite. A module that has not
 * changed since the last call is not evaluated again.
 */
export async function loadApp (id: string): Promise<void> {
  const runtime = runtimes.get(id)!
  const { bindings, manifest: { modules } } = runtime
  const entry = modules[APP_ENTRY_ID]
  await import(withRuntime(typeof entry === 'string' ? entry : CODE_PREFIX + encodeURIComponent(APP_ENTRY_ID), id))

  // a module can depend on the side effects of those imported before it, and evaluating one can add further bindings
  for (const module of bindings.keys()) {
    try {
      await bind(runtime, module)
    } catch (error) {
      // only the code that imports a module dynamically depends on it
      if (!(modules[module] as NativeModule).isLazy) { throw error }
    }
  }
}

/** Create an app with the latest version of the modules it uses. */
export async function createApp (id: string, ...args: unknown[]): Promise<unknown> {
  await loadApp(id)
  const { load, manifest } = runtimes.get(id)!
  const { code, request } = manifest.modules[ENTRY_ID] as NativeModule
  const entry = code === undefined ? await load!(request) : await import(withRuntime(CODE_PREFIX + encodeURIComponent(ENTRY_ID), id))
  return entry.default(...args)
}

/** Create a binding. Called by the modules generated in `genBinding`. */
export function register (id: string, module: string, set: (namespace: Namespace) => void): void {
  const { bindings } = runtimes.get(id)!
  // a module that has failed to load has a binding for each attempt, and code can keep any of them
  const previous = bindings.get(module)
  bindings.set(module, (namespace) => {
    previous?.(namespace)
    set(namespace)
  })
}

/** Set the exports of a binding that is imported dynamically, which is after the others are set. */
export function bindLazy (id: string, module: string): Promise<void> {
  return bind(runtimes.get(id)!, module)
}

async function bind ({ bindings, failures, load, manifest }: Runtime, module: string): Promise<void> {
  const { isLazy, request } = manifest.modules[module] as NativeModule
  try {
    bindings.get(module)!(await load!(request))
  } catch (error) {
    // Node does not evaluate a module that failed again, so the next import has to use another URL
    if (isLazy) { failures.set(module, (failures.get(module) ?? 0) + 1) }
    throw error
  }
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
    const prefix = module.code === undefined || specifier === ENTRY_ID ? MODULE_PREFIX : CODE_PREFIX
    const failures = runtime.failures.get(specifier)
    return { url: withRuntime(prefix + encodeURIComponent(specifier), id) + (failures ? `&retry=${failures}` : ''), format: 'module', shortCircuit: true }
  }
  return resolveWithNode(packages[specifier] ?? specifier)
}

const loadSource: LoadHookSync = (url, context, nextLoad) => {
  const runtime = getRuntime(url)
  if (!runtime) { return nextLoad(url, context) }

  const { manifest } = runtime
  let source: string
  if (url.startsWith(MODULE_PREFIX)) {
    const module = getVirtualId(url)
    source = module === ENTRY_ID ? genEntry(manifest) : genBinding(module, manifest)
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

function genEntry ({ id }: NativeManifest): string {
  return `import { createApp } from ${JSON.stringify(import.meta.url)}\nexport default (...args) => createApp(${JSON.stringify(id)}, ...args)`
}

/** A module whose exports are set each time Vite evaluates the module it stands for. */
function genBinding (module: string, { id, modules }: NativeManifest): string {
  const { names, isLazy } = modules[module] as NativeModule
  const args = `${JSON.stringify(id)}, ${JSON.stringify(module)}`
  return [
    `import { bindLazy, register } from ${JSON.stringify(import.meta.url)}`,
    ...names.map((_, index) => `let _${index}`),
    `export { ${names.map((name, index) => `_${index} as ${name}`).join(', ')} }`,
    `register(${args}, module => { ${names.map((name, index) => `_${index} = module[${JSON.stringify(name)}]`).join('; ')} })`,
    ...isLazy ? [`await bindLazy(${args})`] : [],
  ].join('\n')
}
