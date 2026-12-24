import { promises as fs, readdirSync, realpathSync } from 'node:fs'
import { basename as nativeBasename, dirname as nativeDirname, join as nativeJoin } from 'node:path'
import type { Component } from '@nuxt/schema'
import { resolveFiles } from '@nuxt/kit'
import { componentDiagnostics } from '@nuxt/kit/internal'
import type { SFCScriptBlock } from 'vue/compiler-sfc'
import type { ElementTypes, NodeTypes, TemplateChildNode } from '@vue/compiler-core'
import { camelize, capitalize, hyphenate } from '@vue/shared'
import { dirname, isAbsolute, normalize, relative, resolve } from 'pathe'
import { ScopeTracker, isReferenceIdentifier, walk } from 'oxc-walker'
import { parseModule } from '../../core/utils/parse.ts'
import { loadClientPropKind } from './compiler/ssr-load-client.ts'

const NODE_ELEMENT = 1 as NodeTypes.ELEMENT
const ELEMENT_COMPONENT = 1 as ElementTypes.COMPONENT

let compilerSfc: typeof import('vue/compiler-sfc') | undefined
function getCompilerSfc () {
  return compilerSfc ? Promise.resolve(compilerSfc) : import('vue/compiler-sfc').then(m => (compilerSfc = m))
}

/**
 * Module and export a `v-load-client` tag resolves to.
 */
export interface ScannedImport {
  /**
   * File the component is imported from. Either an absolute path or a specifier the bundler resolves.
   */
  path: string
  export: string
  /**
   * Mounts the component on the client instead of hydrating it.
   * Set for a `Foo.client.vue` whose `Foo.server.vue` renders on the server.
   */
  mount?: boolean
}

export interface ScanSfcOptions {
  /**
   * Vite root, used to shorten file paths in warnings.
   */
  root: string
  /**
   * Components available without a static import, such as Nuxt auto-imports, by PascalCase name.
   */
  additionalImports: ReadonlyMap<string, ScannedImport>
  /**
   * Files that never load on the client. Either absolute paths or specifiers the bundler resolves.
   */
  serverOnlyFiles: ReadonlySet<string>
  /**
   * Bundler resolver. Aliased and package imports then resolve as they do in the build.
   */
  resolveImport?: (source: string, importer: string) => Promise<string | null | undefined>
  /**
   * Receives each `v-load-client` target of an SFC, by the tag as written in its template.
   */
  registerTarget: (sfcFile: string, tag: string, target: ScannedImport) => void
  /**
   * Receives each warning as a key that identifies it and a callback that reports it.
   */
  warn: (key: string, report: () => Error) => void
}

/**
 * `v-load-client` lookup data derived from the Nuxt component registry.
 */
export interface ComponentIndex {
  /**
   * Implementation each component name resolves to, preferring one that can load on the client.
   */
  additionalImports: Map<string, ScannedImport>
  /**
   * Files of server-only components and of the server half of pairs.
   */
  serverOnlyFiles: Set<string>
}

type ScriptImports = NonNullable<SFCScriptBlock['imports']>

const MARKER = 'v-load-client'
const ALIAS_MARKER = 'nuxt-client'
const SCAN_CONCURRENCY = 32
const ASCII_LETTER_RE = /[a-z]/i
// Relative to each scanned dir, so a layer living in `node_modules` is still scanned.
const NESTED_NODE_MODULES = ['**/node_modules/**']

export interface CanonicalPathCache {
  paths: Map<string, string>
  preservesCase: Map<string, boolean>
  entries: Map<string, Set<string> | null>
  clear: () => void
}

export function createCanonicalPathCache (): CanonicalPathCache {
  const paths = new Map<string, string>()
  const preservesCase = new Map<string, boolean>()
  const entries = new Map<string, Set<string> | null>()
  return {
    paths,
    preservesCase,
    entries,
    clear () {
      paths.clear()
      preservesCase.clear()
      entries.clear()
    },
  }
}

/**
 * Register every `v-load-client` target in `files` before any environment builds.
 * The client manifest is then complete.
 */
export async function scanClientTargets (files: Iterable<string>, options: ScanSfcOptions): Promise<void> {
  const queue = [...files]
  if (queue.length === 0) { return }
  const cache = createCanonicalPathCache()
  let index = 0
  const workers = Math.min(SCAN_CONCURRENCY, queue.length)
  await Promise.all(Array.from({ length: workers }, async () => {
    while (index < queue.length) {
      const file = queue[index++]!
      const source = await fs.readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') { throw error }
      })
      if (source !== undefined) { await scanSfcSourceWithCache(source, file, options, cache) }
    }
  }))
}

/**
 * Collect the SFCs under `dirs`, deduplicated.
 * `resolveFiles` drops the paths Nuxt ignores, including the `ignore` option and `.nuxtignore`.
 */
export async function collectSfcFiles (dirs: readonly string[]): Promise<Set<string>> {
  const files = await Promise.all(dirs.map(dir => resolveFiles(dir, '**/*.vue', { ignore: NESTED_NODE_MODULES })))
  return new Set(files.flat().map(normalize))
}

/**
 * Register the `v-load-client` targets of one SFC source.
 */
export function scanSfcSource (source: string, filePath: string, options: ScanSfcOptions): Promise<void> {
  return scanSfcSourceWithCache(source, filePath, options, createCanonicalPathCache())
}

async function scanSfcSourceWithCache (source: string, filePath: string, options: ScanSfcOptions, cache: CanonicalPathCache): Promise<void> {
  if (!source.includes(MARKER) && !source.includes(ALIAS_MARKER)) { return }

  const { parse: parseSfc, compileScript } = await getCompilerSfc()
  const { descriptor, errors } = parseSfc(source, { filename: filePath, sourceMap: false })
  // Malformed SFCs are reported by the Vue transform, not by the scan.
  if (errors.length > 0 || !descriptor.template?.ast) { return }

  const { tags: marked, alias } = findMarkedTags(descriptor.template.ast.children)
  if (marked.length === 0) { return }

  const { root, additionalImports, serverOnlyFiles, resolveImport, registerTarget, warn } = options
  const relFile = relative(root, filePath)
  if (alias) {
    warn(`NUXT_B3019\0${relFile}`, () => componentDiagnostics.NUXT_B3019({ file: relFile }))
  }
  let scriptImports: ScriptImports | undefined
  if (descriptor.scriptSetup) {
    try {
      scriptImports = compileScript(descriptor, { id: filePath }).imports
    } catch {
      // Script compile errors are reported by the Vue transform, not by the scan.
    }
  } else if (descriptor.script) {
    scriptImports = collectNormalScriptImports(descriptor.script, filePath)
  }

  const resolve = (source: string) => resolveSource(source, filePath, resolveImport)
  const importMap = await buildImportMap(scriptImports, additionalImports, resolve)
  const sfcFile = normalize(filePath)
  for (const tag of new Set(marked)) {
    if (tag === 'component' || tag === 'Component') {
      warn(`NUXT_B3016\0${relFile}`, () => componentDiagnostics.NUXT_B3016({ file: relFile }))
      continue
    }

    const target = await lookupTag(tag, importMap, additionalImports, resolve)
    if (!target) {
      warn(`NUXT_B3017\0${relFile}\0${tag}`, () => componentDiagnostics.NUXT_B3017({ file: relFile, tag }))
    } else if (await isServerOnly(target.path, serverOnlyFiles, resolve, cache)) {
      warn(`NUXT_B3018\0${relFile}\0${tag}`, () => componentDiagnostics.NUXT_B3018({ file: relFile, tag }))
    } else {
      registerTarget(sfcFile, tag, target)
    }
  }
}

/**
 * Index Nuxt components for `v-load-client`.
 * Each name maps to its `.client.vue` file, else its universal one, else its server one.
 * The scan then refuses a server one through `serverOnlyFiles`.
 */
export function indexComponents (components: Iterable<Component>): ComponentIndex {
  const additionalImports = new Map<string, ScannedImport>()
  const ranks = new Map<string, number>()
  const serverOnlyFiles = new Set<string>()
  const clientFiles = new Set<string>()
  const serverNames = new Set<string>()
  const cache = createCanonicalPathCache()
  for (const component of components) {
    // `_raw` server entries are the placeholders Nuxt registers for client-only components.
    if (!component.filePath || component._raw) { continue }
    const serverOnly = component.mode === 'server'
    const file = canonicalPath(component.filePath, cache)
    if (serverOnly) {
      serverOnlyFiles.add(file)
      if (component.pascalName) { serverNames.add(component.pascalName) }
    } else {
      clientFiles.add(file)
    }
    if (!component.pascalName) { continue }
    const rank = serverOnly ? 2 : component.mode === 'client' ? 0 : 1
    if (rank >= (ranks.get(component.pascalName) ?? Infinity)) { continue }
    ranks.set(component.pascalName, rank)
    additionalImports.set(component.pascalName, { path: component.filePath, export: component.export || 'default' })
  }
  for (const file of clientFiles) {
    serverOnlyFiles.delete(file)
  }
  // A client file whose name also has a server file is mounted over the server file's HTML.
  for (const [name, target] of additionalImports) {
    if (ranks.get(name) === 0 && serverNames.has(name)) { target.mount = true }
  }
  return { additionalImports, serverOnlyFiles }
}

/**
 * Return the path of a file as the file system stores it, without its query.
 * Symlinks are resolved, and case-insensitive systems get the case on disk.
 * Specifiers and missing files keep their path.
 */
export function canonicalPath (path: string, cache?: CanonicalPathCache): string {
  path = path.split('?')[0]!
  if (!isAbsolute(path)) { return path }
  try {
    return normalize(onDiskCase(realpathSync.native(path), cache))
  } catch {
    return normalize(path)
  }
}

// `realpath` keeps the input casing on case-insensitive Linux mounts.
function onDiskCase (path: string, cache?: CanonicalPathCache): string {
  const cached = cache?.paths.get(path)
  if (cached !== undefined) { return cached }
  const parent = nativeDirname(path)
  if (parent === path) { return path }
  const actualParent = onDiskCase(parent, cache)
  const name = nativeBasename(path)
  const current = nativeJoin(actualParent, name)
  if (!preservesInputCase(actualParent, name, cache)) {
    cache?.paths.set(path, current)
    return current
  }
  const match = findOnDiskEntry(actualParent, name, cache)
  const result = match === undefined ? current : nativeJoin(actualParent, match)
  cache?.paths.set(path, result)
  return result
}

function findOnDiskEntry (dir: string, name: string, cache?: CanonicalPathCache): string | undefined {
  let entries = cache?.entries.get(dir)
  if (entries === null) { return undefined }
  if (entries?.has(name)) { return name }
  entries = readDirectoryEntries(dir)
  cache?.entries.set(dir, entries)
  if (!entries) { return undefined }
  if (entries.has(name)) { return name }
  const folded = foldCase(name)
  let match: string | undefined
  for (const entry of entries) {
    if (foldCase(entry) !== folded) { continue }
    if (match !== undefined) { return undefined }
    match = entry
  }
  return match
}

function readDirectoryEntries (dir: string): Set<string> | null {
  try {
    return new Set(readdirSync(dir))
  } catch {
    return null
  }
}

function preservesInputCase (parent: string, name: string, cache?: CanonicalPathCache): boolean {
  const cached = cache?.preservesCase.get(parent)
  if (cached !== undefined) { return cached }
  const swapped = swapCase(name)
  if (!swapped) { return false }
  const alt = nativeJoin(parent, swapped.value)
  let preserves: boolean
  try {
    preserves = realpathSync.native(alt) === alt
  } catch {
    preserves = false
  }
  if (cache && (preserves || swapped.ascii)) {
    cache.preservesCase.set(parent, preserves)
  }
  return preserves
}

function swapCase (name: string): { value: string, ascii: boolean } | undefined {
  const asciiMatch = ASCII_LETTER_RE.exec(name)
  if (asciiMatch) {
    const ch = asciiMatch[0]
    const swapped = ch >= 'a' ? ch.toUpperCase() : ch.toLowerCase()
    return { value: name.slice(0, asciiMatch.index) + swapped + name.slice(asciiMatch.index + 1), ascii: true }
  }
  let fallback: string | undefined
  let offset = 0
  for (const ch of name) {
    const next = offset + ch.length
    const lower = ch.toLowerCase()
    if (lower !== ch) { return { value: name.slice(0, offset) + lower + name.slice(next), ascii: false } }
    const upper = ch.toUpperCase()
    if (upper !== ch) {
      if (upper.length === ch.length) { return { value: name.slice(0, offset) + upper + name.slice(next), ascii: false } }
      fallback ??= name.slice(0, offset) + upper + name.slice(next)
    }
    offset = next
  }
  return fallback ? { value: fallback, ascii: false } : undefined
}

function foldCase (name: string): string {
  const lower = name.normalize('NFC').toLowerCase()
  return lower.includes('\u0131')
    ? lower.split('\u0131').map(part => part.toUpperCase().toLowerCase()).join('\u0131').normalize('NFC')
    : lower.toUpperCase().toLowerCase().normalize('NFC')
}

// The casings Vue tries for a template tag, in its order.
function tagCasings (tag: string): [string, string, string, string] {
  const camel = camelize(tag)
  return [tag, camel, capitalize(camel), hyphenate(tag)]
}

// `Counter` for `<Counter v-load-client="enabled" />`, and for `<Counter nuxt-client />`, which sets `alias`.
function findMarkedTags (children: TemplateChildNode[]): { tags: string[], alias: boolean } {
  const tags: string[] = []
  let alias = false
  const visit = (nodes: TemplateChildNode[]): void => {
    for (const node of nodes) {
      if (node.type !== NODE_ELEMENT) { continue }
      const kinds = node.props.map(loadClientPropKind)
      // Like the compiler transform, the alias only applies to components.
      const hasAlias = node.tagType === ELEMENT_COMPONENT && kinds.includes('alias')
      if (kinds.includes('directive') || hasAlias) { tags.push(node.tag) }
      alias ||= hasAlias
      visit(node.children)
    }
  }
  visit(children)
  return { tags, alias }
}

// `Foo` for `import Foo from './Foo.vue'`.
async function buildImportMap (
  imports: ScriptImports | undefined,
  additionalImports: ReadonlyMap<string, ScannedImport>,
  resolve: (source: string) => Promise<string | undefined>,
): Promise<Map<string, ScannedImport>> {
  const map = new Map<string, ScannedImport>()
  if (!imports) { return map }

  const resolved = new Map<string, string | undefined>()
  for (const binding of Object.values(imports)) {
    // Types are erased and a namespace object is never a component reference.
    if (binding.isType || binding.imported === '*') { continue }
    if (binding.source === '#components') {
      const fromAdditional = lookupAdditionalImport(additionalImports, binding.imported)
      if (fromAdditional) {
        const filePath = isAbsolute(fromAdditional.path) ? normalize(fromAdditional.path) : await resolve(fromAdditional.path)
        if (filePath) { map.set(binding.local, { ...fromAdditional, path: filePath }) }
      }
      continue
    }
    if (!resolved.has(binding.source)) {
      resolved.set(binding.source, await resolve(binding.source))
    }
    const filePath = resolved.get(binding.source)
    if (filePath) { map.set(binding.local, { path: filePath, export: binding.imported }) }
  }
  return map
}

async function resolveSource (
  source: string,
  importer: string,
  resolveImport: ScanSfcOptions['resolveImport'],
): Promise<string | undefined> {
  const resolved = (await resolveImport?.(source, importer))?.split('?')[0]
  if (resolved && isAbsolute(resolved)) { return normalize(resolved) }
  if (isAbsolute(source)) { return normalize(source) }
  if (source.startsWith('./') || source.startsWith('../')) {
    return resolve(dirname(importer), source)
  }
}

async function isServerOnly (
  path: string,
  serverOnlyFiles: ReadonlySet<string>,
  resolve: (source: string) => Promise<string | undefined>,
  cache?: CanonicalPathCache,
): Promise<boolean> {
  const file = canonicalPath(path, cache)
  if (serverOnlyFiles.has(file)) { return true }
  // Components registered by a package specifier only match once resolved.
  for (const serverOnlyFile of serverOnlyFiles) {
    if (isAbsolute(serverOnlyFile)) { continue }
    const resolved = await resolve(serverOnlyFile)
    if (resolved && canonicalPath(resolved, cache) === file) { return true }
  }
  return false
}

async function lookupTag (
  tag: string,
  importMap: Map<string, ScannedImport>,
  additionalImports: ReadonlyMap<string, ScannedImport>,
  resolve: (source: string) => Promise<string | undefined>,
): Promise<ScannedImport | undefined> {
  const casings = tagCasings(tag)
  for (const key of casings) {
    const fromImportMap = importMap.get(key)
    if (fromImportMap) { return fromImportMap }
  }
  for (const key of casings) {
    const fromAdditional = lookupAdditionalImport(additionalImports, key)
    if (fromAdditional) {
      // The server build resolves a client-only file to its placeholder.
      // Absolute registry paths are kept as is.
      const filePath = isAbsolute(fromAdditional.path) ? normalize(fromAdditional.path) : await resolve(fromAdditional.path)
      return filePath ? { ...fromAdditional, path: filePath } : undefined
    }
  }
}

function lookupAdditionalImport (additionalImports: ReadonlyMap<string, ScannedImport>, key: string): ScannedImport | undefined {
  const direct = additionalImports.get(key)
  if (direct) { return direct }
  if (key.startsWith('Lazy') && key.length > 4) {
    return additionalImports.get(key.slice(4))
  }
}

// The initializer behind `name` through `const` aliases. It is `undefined` when the module
// references one of those bindings anywhere else, as code could then change the registrations.
function findConstInit (program: any, name: string): any {
  const consts = new Map<string, any>()
  for (const statement of program.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') { continue }
    for (const declarator of declaration.declarations) {
      if (declarator.id?.type === 'Identifier') { consts.set(declarator.id.name, declarator) }
    }
  }
  const chain = new Set<string>()
  let init: any = { type: 'Identifier', name }
  while (init?.type === 'Identifier') {
    if (chain.has(init.name) || !consts.has(init.name)) { return }
    chain.add(init.name)
    init = consts.get(init.name).init
  }
  // Each binding in the chain is read once: by the next alias, or by `export default`.
  const scopeTracker = new ScopeTracker({ preserveExitedScopes: true })
  const paramRanges: [start: number, end: number][] = []
  walk(program, {
    scopeTracker,
    enter (node) {
      const params = (node as { params?: { start: number, end: number }[] }).params
      if (params?.length) { paramRanges.push([params[0]!.start, params.at(-1)!.end]) }
    },
  })
  scopeTracker.freeze()
  const references = new Map<string, number>()
  walk(program, {
    scopeTracker,
    enter (node, parent) {
      if (node.type !== 'Identifier' || !chain.has(node.name) || !isReferenceIdentifier(node, parent)) { return }
      // A read in a parameter list always counts: the scope tracker can credit a default value
      // with a same-named variable from the function body, while it reads the module binding.
      const inParams = paramRanges.some(([start, end]) => node.start >= start && node.end <= end)
      if (!inParams && scopeTracker.getDeclaration(node.name)?.node !== consts.get(node.name).id) { return }
      references.set(node.name, (references.get(node.name) ?? 0) + 1)
    },
  })
  for (const binding of chain) {
    if (references.get(binding) !== 1) { return }
  }
  return init
}

function collectNormalScriptImports (script: SFCScriptBlock, filePath: string): ScriptImports {
  const imports: ScriptImports = {}
  const lang = (script.lang === 'ts' || script.lang === 'tsx' || script.lang === 'jsx' ? script.lang : 'js')
  let program: ReturnType<typeof parseModule>['program']
  try {
    program = parseModule(script.content, `${filePath}.${lang}`, { lang }).program
  } catch {
    return imports
  }
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') { continue }
    const source = statement.source.value
    for (const specifier of statement.specifiers) {
      if (specifier.type === 'ImportSpecifier' && specifier.importKind === 'type') { continue }
      const local = specifier.local.name
      if (specifier.type === 'ImportDefaultSpecifier') {
        imports[local] = { isType: false, imported: 'default', local, source, isFromSetup: false, isUsedInTemplate: true }
      } else if (specifier.type === 'ImportSpecifier') {
        const imported = specifier.imported.type === 'Identifier' ? specifier.imported.name : specifier.imported.value
        imports[local] = { isType: false, imported, local, source, isFromSetup: false, isUsedInTemplate: true }
      } else if (specifier.type === 'ImportNamespaceSpecifier') {
        imports[local] = { isType: false, imported: '*', local, source, isFromSetup: false, isUsedInTemplate: true }
      }
    }
  }
  // A normal script's template reaches its imports only through the `components` option.
  const registered: ScriptImports = {}
  for (const statement of program.body) {
    if (statement.type !== 'ExportDefaultDeclaration') { continue }
    let decl: any = statement.declaration
    // `export default options`, with `const options = { ... }` in the module.
    if (decl.type === 'Identifier') { decl = findConstInit(program, decl.name) }
    if (decl?.type === 'CallExpression' && decl.callee?.type === 'Identifier' && (decl.callee.name === 'defineComponent' || decl.callee.name === 'defineNuxtComponent')) {
      decl = decl.arguments[0]
    }
    if (decl?.type !== 'ObjectExpression') { continue }
    for (const prop of decl.properties || []) {
      const propKey = prop.type === 'Property' && !prop.computed ? (prop.key?.name ?? prop.key?.value) : undefined
      if (propKey !== 'components' || prop.value?.type !== 'ObjectExpression') { continue }
      for (const compProp of prop.value.properties || []) {
        if (compProp.type !== 'Property' || compProp.computed || compProp.value?.type !== 'Identifier') { continue }
        const alias = compProp.key?.name ?? compProp.key?.value
        const target = imports[compProp.value.name]
        if (typeof alias === 'string' && target) {
          registered[alias] = { ...target, local: alias }
        }
      }
    }
  }
  return registered
}
