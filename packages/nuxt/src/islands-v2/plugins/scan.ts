import { promises as fs, realpathSync } from 'node:fs'
import type { Component } from '@nuxt/schema'
import { resolveFiles } from '@nuxt/kit'
import { componentDiagnostics } from '@nuxt/kit/internal'
import type { SFCScriptBlock } from 'vue/compiler-sfc'
import type { ElementTypes, NodeTypes, TemplateChildNode } from '@vue/compiler-core'
import { camelize, capitalize, hyphenate } from '@vue/shared'
import { dirname, isAbsolute, normalize, relative, resolve } from 'pathe'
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
// Relative to each scanned dir, so a layer living in `node_modules` is still scanned.
const NESTED_NODE_MODULES = ['**/node_modules/**']

/**
 * Register every `v-load-client` target in `files` before any environment builds.
 * The client manifest is then complete.
 */
export async function scanClientTargets (files: Iterable<string>, options: ScanSfcOptions): Promise<void> {
  await Promise.all(
    [...files].map(async file => scanSfcSource(await fs.readFile(file, 'utf8'), file, options)),
  )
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
export async function scanSfcSource (source: string, filePath: string, options: ScanSfcOptions): Promise<void> {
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
  if (descriptor.scriptSetup || descriptor.script) {
    try {
      scriptImports = compileScript(descriptor, { id: filePath }).imports
    } catch {
      // Script compile errors are reported by the Vue transform, not by the scan.
    }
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
    } else if (await isServerOnly(target.path, serverOnlyFiles, resolve)) {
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
  for (const component of components) {
    // `_raw` server entries are the placeholders Nuxt registers for client-only components.
    if (!component.filePath || component._raw) { continue }
    const serverOnly = component.mode === 'server'
    const file = canonicalPath(component.filePath)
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
export function canonicalPath (path: string): string {
  path = path.split('?')[0]!
  if (!isAbsolute(path)) { return path }
  try {
    return normalize(realpathSync.native(path))
  } catch {
    return normalize(path)
  }
}

// The casings Vue's `resolveComponent` tries for a template tag.
function tagCasings (tag: string): [string, string, string, string] {
  const camel = camelize(tag)
  return [tag, capitalize(camel), camel, hyphenate(tag)]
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
      const fromAdditional = additionalImports.get(binding.imported)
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
): Promise<boolean> {
  const file = canonicalPath(path)
  if (serverOnlyFiles.has(file)) { return true }
  // Components registered by a package specifier only match once resolved.
  for (const serverOnlyFile of serverOnlyFiles) {
    if (isAbsolute(serverOnlyFile)) { continue }
    const resolved = await resolve(serverOnlyFile)
    if (resolved && canonicalPath(resolved) === file) { return true }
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
    const fromAdditional = additionalImports.get(key)
    if (fromAdditional) {
      // The server build resolves a client-only file to its placeholder.
      // Absolute registry paths are kept as is.
      const filePath = isAbsolute(fromAdditional.path) ? normalize(fromAdditional.path) : await resolve(fromAdditional.path)
      return filePath ? { ...fromAdditional, path: filePath } : undefined
    }
  }
}
