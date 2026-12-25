import { Buffer } from 'node:buffer'
import { readFileSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { type PackageScope, getPackageScope, resolveModulePath } from 'exsolve'
import { dirname, isAbsolute, join, normalize, relative } from 'pathe'
import { directoryToURL } from '@nuxt/kit'
import { bundlerDiagnostics } from '@nuxt/kit/internal'
import type { Alias, DevEnvironment, Plugin, Rollup, ViteDevServer } from 'vite'
import type { IslandsV2Registry } from './manifest.ts'
import { type CanonicalPathCache, canonicalPath, createCanonicalPathCache } from './scan.ts'

export interface ServerOnlyFiles {
  /**
   * Files Nuxt never imports on the client, as absolute paths or specifiers the bundler resolves.
   */
  files: ReadonlySet<string>
  /**
   * Server pages among `files` whose page meta module loads on the client.
   * The page meta plugin strips that module down to the page meta.
   *
   * @remarks Empty when the pages module is off, as the page meta plugin is not registered then.
   */
  pages: ReadonlySet<string>
  /**
   * Files Nuxt imports on the client, in the same forms as `files`.
   * They still load when a specifier in `files` resolves to one of them.
   */
  clientFiles?: ReadonlySet<string>
}

/**
 * Resolves a specifier to a path, or to several.
 */
type SpecifierResolver = (id: string) => Promise<unknown>

interface CanonicalFiles {
  files: Set<string>
  pages: Set<string>
  client: Set<string>
}

interface Sources {
  /**
   * Server-only files by the base64 of their content.
   */
  files: Map<string, string>
  /**
   * Byte sizes of the files, checked before encoding an output.
   */
  sizes: Set<number>
}

/**
 * Query of a request that carries none of the code of a server-only file.
 */
type NoCodeQuery = 'wrapper' | 'macro' | 'style'

type Segment = [key: string, value: string | undefined]

const MACRO_REFUSAL = 'its page meta module still holds the page itself instead of its page meta, which happens when the page mentions `__nuxt_page_meta` without calling `definePageMeta`, or re-exports another module as a whole'
const ASSET_REFUSAL = 'the client build holds its source as an asset, which happens when `new URL(..., import.meta.url)` or a CSS `url()` refers to it'
// An `import` and a `require()` match other conditions of a package export.
const IMPORT_KINDS = ['import-statement', 'require-call'] as const
const ENTRY_FIELDS = ['main', 'module', 'jsnext:main', 'jsnext', 'browser']
const PACKAGE_NAME_RE = /^(?:@[^/]+\/)?[^/]+/
const MAX_SHOWN_ID_LENGTH = 200
const DATA_URL_RE = /;base64,([\w+/]+=*)/g
const DATA_URL_TEXT_RE = /data:[^'",\s]*,([^'"`\\\s)]+)/g
const VUE_FILE_RE = /\.vue$/i
const MACRO_SOURCE_RE = /\?macro=true(?:&|$)/
const UNSAFE_QUERY_RE = /[+?#]/
// Cuts an id at its first `?` or `#`, as Vite's `cleanUrl` does before reading a file.
// It also cuts past a line break, where `cleanUrl` cuts later or not at all.
const CLEAN_URL_RE = /[?#].*$/s
// `C:dir/file` on Windows, which Node reads from the current directory of drive C.
const DRIVE_RELATIVE_RE = /^[a-z]:(?![/\\])/i
// Windows device paths, such as `//./C:/file`, `//?/C:/file` or `\??\C:\file`.
// They are refused rather than resolved.
export const DEVICE_PREFIX_RE = /^(?:[/\\]{2}[.?]|[/\\]\?\?)[/\\]/
const CONTROL_CHARACTER_RE = /\p{Cc}/gu
const PATH_SEPARATOR_RE = /[/\\]/
const NAME_END_RE = /[. ]+$/
// Same as the export check of the components wrapper plugin.
const IDENTIFIER_RE = /^[$_\p{ID_Start}][$\u200C\u200D\p{ID_Continue}]*$/u
const SERVER_COMPONENT_MODES = new Set(['server', 'server,async'])
const WRAPPER_KEYS = new Set(['nuxt_component', 'nuxt_component_name', 'nuxt_component_export'])
const SCRIPT_LANG_RE = /^lang\.(?:js|ts|jsx|tsx)$/
const STYLE_LANG_RE = /^lang\.(?:module\.)?(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)$/
const STYLE_INDEX_RE = /^(?:0|[1-9]\d*)$/
const STYLE_SCOPE_RE = /^[\w-]+$/
const HMR_TIMESTAMP_RE = /^\d+$/
// plugin-vue adds the other attributes of a block to its query with `encodeURIComponent`.
// The dev server decodes them with `decodeURI`, which keeps `&`, `=`, `?`, `#` and `+` encoded.
const ATTRIBUTE_KEY_RE = /^[a-z_][\w-]*$/i
const ATTRIBUTE_VALUE_RE = /^[^=]*$/
const ASCII_ESCAPE_RE = /%([0-7][\da-f])/gi
// Queries that Vite, plugin-vue or Nuxt read, matched on the raw text as Vite matches them.
const RESERVED_QUERY_RE = /[?&](?:(?:raw|url|inline|no-inline|worker|sharedworker|worker_file|html-proxy|style-attr|transform-only|import|direct|t|v|vite-wasm-instance|used|vue|type|index|src|scoped|module|lang|id|generic|macro|nuxt_component|nuxt_component_name|nuxt_component_export)\b|commonjs-)/

/**
 * Refuse to load a server-only file in the client environment, through any import, in build and dev.
 * Also fail a client build that holds one as an asset.
 * The `createServerComponent` wrapper, the page meta of server pages and style blocks still load.
 */
export function islandsV2ServerOnlyPlugin (options: {
  registry: IslandsV2Registry
  serverOnlyFiles: () => ServerOnlyFiles
}): Plugin[] {
  const { registry, serverOnlyFiles } = options
  let canonical: { source: ServerOnlyFiles, files: Promise<CanonicalFiles> } | undefined
  // Real path of each module path.
  // A short name, a symlink or a junction is another name of a file.
  const realPaths = new Map<string, string>()
  const canonicalCache = createCanonicalPathCache()
  let devServer: ViteDevServer | undefined
  // Files that the plugins of the server build resolve specifiers to, and whether each is a page.
  // When the client build runs first, its loads and output are checked against them afterwards.
  const serverBuildFiles = new Map<string, boolean>()
  const clientLoads = new Set<string>()
  const clientOutputs: Array<string | Uint8Array> = []

  const canonicalFiles = (ctx: Rollup.PluginContext) => {
    const source = serverOnlyFiles()
    if (canonical?.source !== source) {
      realPaths.clear()
      canonicalCache.clear()
      const { root, resolve: { alias } } = ctx.environment.config
      const files = canonicalize(
        source,
        IMPORT_KINDS.map(kind => async id => (await ctx.resolve(id, undefined, { kind }))?.id),
        [
          // Vite's own aliases also apply to the server build.
          id => Promise.resolve(resolveExportFiles(applyAlias(id, alias), [root])),
          async id => (await devServer?.environments.ssr?.pluginContainer.resolveId(id))?.id,
        ],
        canonicalCache,
      )
      canonical = { source, files: files.then(addServerBuildFiles) }
    }
    return canonical.files
  }
  const addServerBuildFiles = (canonical: CanonicalFiles) => {
    for (const [file, isPage] of serverBuildFiles) {
      if (canonical.client.has(file)) { continue }
      canonical.files.add(file)
      if (isPage) { canonical.pages.add(file) }
    }
    return canonical
  }
  // Whether the server build may still add files to the guarded ones.
  const awaitsServerBuild = (ctx: Rollup.PluginContext) => ctx.environment.mode === 'build' && [...serverOnlyFiles().files].some(file => !isAbsolute(file))
  const findServerOnlyFile = async (ctx: Rollup.PluginContext, candidates: string[]) => {
    const paths = candidates.filter(isAbsolute)
    if (!paths.length) { return }
    let pending: Promise<CanonicalFiles>
    let resolved: CanonicalFiles
    do {
      pending = canonicalFiles(ctx)
      resolved = await pending
    } while (canonical?.files !== pending)
    if (!resolved.files.size) { return }
    for (const path of paths) {
      let file = realPaths.get(path)
      if (file === undefined) {
        file = realPath(path, canonicalCache)
        realPaths.set(path, file)
      }
      if (resolved.files.has(file)) { return { file, page: resolved.pages.has(file) } }
    }
  }
  const applyToEnvironment: Plugin['applyToEnvironment'] = environment => environment.config.consumer === 'client'

  return [
    {
      name: 'nuxt:islands-v2-server-only',
      enforce: 'pre',
      applyToEnvironment,
      configureServer (server) {
        devServer = server
      },
      watchChange () {
        canonical = undefined
        realPaths.clear()
        canonicalCache.clear()
      },
      load: {
        order: 'pre',
        filter: { id: { exclude: /^\0/ } },
        async handler (id) {
          if (DEVICE_PREFIX_RE.test(id) && serverOnlyFiles().files.size) {
            throw deviceRefusal(id)
          }
          const query = noCodeQuery(id)
          const [path, ...reads] = idPaths(id)
          if (awaitsServerBuild(this)) {
            // The transform below records a page meta module that still holds the page.
            for (const read of query ? reads : [path!, ...reads]) { clientLoads.add(realPath(read, canonicalCache)) }
          }
          // A no-code query only holds for the file of the whole path.
          // Vite still reads the file cut at `#` when the plugin meant to take the query skips it.
          const cut = await findServerOnlyFile(this, reads)
          if (cut) { throw refusal(this, id, cut.file, registry.targets) }
          if (query === 'wrapper' || query === 'style') { return }
          const match = await findServerOnlyFile(this, [path!])
          if (match && !(query === 'macro' && match.page)) {
            throw refusal(this, id, match.file, registry.targets)
          }
        },
      },
      transform: {
        // Runs after the page meta plugin.
        // That plugin leaves a page as is when it mentions `__nuxt_page_meta` without page meta.
        order: 'post',
        filter: { id: /[?&]macro=true/ },
        async handler (code, id) {
          if (noCodeQuery(id) !== 'macro') { return }
          const match = await findServerOnlyFile(this, idPaths(id))
          const mayBePage = match ? match.page : awaitsServerBuild(this)
          if (!mayBePage) { return }
          if (!isPageMetaModule(this.parse(code))) {
            if (match) { throw refusal(this, id, match.file, registry.targets, MACRO_REFUSAL) }
            clientLoads.add(realPath(idPaths(id)[0]!, canonicalCache))
            return
          }
          // The map of a page compiled before the page meta plugin, like a `.tsx` one, carries the page.
          return { code, map: { mappings: '' } }
        },
      },
      generateBundle: {
        // Vite reads the file of a `new URL()` or a CSS `url()` itself, without the load hook.
        // It inlines it as a base64 data URL or emits it as is. Runs after the CSS is emitted.
        order: 'post',
        async handler (_, bundle) {
          const outputs = Object.values(bundle).map(output => output.type === 'chunk' ? output.code : output.source)
          if (awaitsServerBuild(this)) { clientOutputs.push(...outputs) }
          const file = findInOutputs(outputs, await readSources(await canonicalFiles(this)))
          if (file) { throw refusal(this, file, file, registry.targets, ASSET_REFUSAL) }
        },
      },
    },
    {
      name: 'nuxt:islands-v2-server-only-style-maps',
      enforce: 'pre',
      applyToEnvironment,
      transform: {
        // plugin-vue loads a style block with a map that holds the whole file as its source.
        // The block gets an empty map instead.
        order: 'pre',
        filter: { id: /[?&]type=style/ },
        async handler (code, id) {
          if (noCodeQuery(id) === 'style' && await findServerOnlyFile(this, idPaths(id))) {
            return { code, map: { mappings: '' } }
          }
        },
      },
    },
    {
      name: 'nuxt:islands-v2-server-only-resolve',
      applyToEnvironment: environment => environment.config.consumer === 'server',
      async buildStart () {
        if (!awaitsServerBuild(this)) { return }
        const source = serverOnlyFiles()
        for (const id of source.files) {
          const path = isAbsolute(id) ? undefined : (await this.resolve(id).catch(() => undefined))?.id
          if (path && isAbsolute(path)) { serverBuildFiles.set(realPath(path, canonicalCache), source.pages.has(id)) }
        }
        if (!canonical) { return }
        const { files } = addServerBuildFiles(await canonical.files)
        const loaded = [...files].find(file => clientLoads.has(file))
        if (loaded) { throw refusal(this, loaded, loaded, registry.targets) }
        const written = findInOutputs(clientOutputs, await readSources({ files }))
        if (written) { throw refusal(this, written, written, registry.targets, ASSET_REFUSAL) }
      },
    },
  ]
}

/**
 * Resolve server-only files to real paths. A specifier is resolved as the client build and the server build do.
 */
export async function canonicalize (source: ServerOnlyFiles, clientResolvers: SpecifierResolver[], serverResolvers: SpecifierResolver[], cache = createCanonicalPathCache()): Promise<CanonicalFiles> {
  const canonicalPaths = async (files: ReadonlySet<string>, resolvers: SpecifierResolver[]) => {
    const paths = await Promise.all([...files].map(file => isAbsolute(absolutePath(file))
      ? [file]
      // An import that the bundler cannot resolve fails the build by itself.
      : Promise.all(resolvers.map(resolveId => resolveId(file).catch(() => undefined)))))
    const byKey = new Map<string, Set<string>>()
    for (const path of paths.flat(2)) {
      if (typeof path !== 'string') { continue }
      const raw = rawRealPath(absolutePath(path), cache)
      const key = raw.normalize('NFC')
      let rawSet = byKey.get(key)
      if (!rawSet) { byKey.set(key, rawSet = new Set()) }
      rawSet.add(raw)
    }
    return byKey
  }
  const clientFiles = source.clientFiles ?? new Set<string>()
  const allResolvers = [...clientResolvers, ...serverResolvers]
  const [filesByKey, pagesByKey, clientByKey] = await Promise.all([
    canonicalPaths(source.files, allResolvers),
    canonicalPaths(source.pages, allResolvers),
    canonicalPaths(source.files.size ? clientFiles : new Set(), clientResolvers),
  ])
  const files = new Set(filesByKey.keys())
  const pages = new Set(pagesByKey.keys())
  const client = new Set<string>()
  for (const [key, clientRaw] of clientByKey) {
    const serverRaw = filesByKey.get(key)
    const serverDistinct = serverRaw && [...serverRaw].some(s => ![...clientRaw].some(c => isSameFile(s, c)))
    if (!serverDistinct) {
      files.delete(key)
      client.add(key)
    }
    const pageRaw = pagesByKey.get(key)
    const pageDistinct = pageRaw && [...pageRaw].some(p => ![...clientRaw].some(c => isSameFile(p, c)))
    if (!pageDistinct) {
      pages.delete(key)
    }
  }
  return { files, pages, client }
}

function isSameFile (a: string, b: string): boolean {
  if (a === b) { return true }
  try {
    const statA = statSync(a, { bigint: true })
    const statB = statSync(b, { bigint: true })
    return statA.dev === statB.dev && statA.ino === statB.ino
  } catch {
    return false
  }
}

function applyAlias (id: string, aliases: readonly Alias[]): string {
  const alias = aliases.find(({ find }) => typeof find === 'string' ? id === find || id.startsWith(`${find}/`) : id.search(find) !== -1)
  return alias ? id.replace(alias.find, alias.replacement) : id
}

/**
 * List every file that a specifier imported from one of `dirs` can resolve to, on any platform.
 * The server and client builds can each use a different target of the same package export.
 */
export function resolveExportFiles (id: string, dirs: string[]): string[] {
  const path = resolveModulePath(id, { from: dirs.map(directoryToURL), try: true })
  const files = path ? [path] : []
  if (isAbsolute(id) || id.startsWith('.')) { return files }
  for (const dir of dirs) {
    const isImport = id.startsWith('#')
    // The package that declares the specifier, which the resolved file may not belong to.
    const scope = isImport ? getPackageScope(`${dir}/`) : findPackage(PACKAGE_NAME_RE.exec(id)![0], dir)
    if (!scope) { continue }
    const subpath = id.replace(PACKAGE_NAME_RE, '.')
    const targets = isImport
      ? selectTargets(scope.imports, id)
      : scope.exports ? selectTargets(scope.exports, subpath) : subpath === '.' ? readEntryFields(scope) : []
    for (const target of targets) {
      if (target.startsWith('./')) {
        files.push(...targetPaths(scope.dir, target))
      } else if (isImport && !target.startsWith('#')) {
        files.push(...resolveExportFiles(target, [scope.dir]))
      }
    }
  }
  return files
}

// Server and client builds read these fields in a different order.
function readEntryFields ({ packageJSONPath }: PackageScope): string[] {
  const manifest = JSON.parse(readFileSync(packageJSONPath, 'utf8')) as Record<string, unknown>
  return ENTRY_FIELDS.map(field => manifest[field]).filter(value => typeof value === 'string').map(value => value.replace(/^(?:\.\/)?/, './'))
}

// Node decodes a target as a URL, while a bundler can read it as a path.
function targetPaths (dir: string, target: string): string[] {
  const path = join(dir, target)
  if (!target.includes('%')) { return [path] }
  try {
    return [path, normalize(fileURLToPath(new URL(target, directoryToURL(dir))))]
  } catch {
    // Node refuses a target with an invalid escape or an encoded separator.
    return [path]
  }
}

function findPackage (name: string, dir: string): PackageScope | undefined {
  // A package can import its own exports by name.
  const self = getPackageScope(`${dir}/`)
  if (self?.name === name && self.exports) { return self }
  for (let current = dir; ; current = dirname(current)) {
    const scope = getPackageScope(`${join(current, 'node_modules', name)}/`)
    if (scope || current === dirname(current)) { return scope }
  }
}

// Selects the entry of a subpath as Node does: its own key, else the pattern with the longest start, then the longest key.
function selectTargets (field: unknown, subpath: string): string[] {
  // `exports` can also be the entry of the package root itself.
  const entries: Record<string, unknown> = field && typeof field === 'object' && Object.keys(field).every(key => /^[.#]/.test(key)) ? { ...field } : { '.': field }
  if (Object.hasOwn(entries, subpath)) { return entryTargets(entries[subpath]) }
  const patterns = Object.keys(entries).filter(key => key.includes('*')).sort((a, b) => b.indexOf('*') - a.indexOf('*') || b.length - a.length)
  for (const key of patterns) {
    const [start, end] = key.split('*') as [string, string]
    if (subpath.length < key.length || !subpath.startsWith(start) || !subpath.endsWith(end)) { continue }
    const match = subpath.slice(start.length, subpath.length - end.length)
    return entryTargets(entries[key]).map(target => target.replaceAll('*', () => match))
  }
  return []
}

function entryTargets (entry: unknown): string[] {
  if (typeof entry === 'string') { return [entry] }
  return entry && typeof entry === 'object' ? Object.values(entry).flatMap(entryTargets) : []
}

export function idPaths (id: string): string[] {
  const path = id.split('?')[0]!
  // Vite reads a file at the id cut at its first `?` or `#`.
  // `./Secret.server.vue#x?raw` reads `Secret.server.vue`, but a name holding `#` keeps its full name.
  const read = id.replace(CLEAN_URL_RE, '')
  return (read === path ? [path] : [path, read]).map(absolutePath)
}

function absolutePath (path: string): string {
  return DRIVE_RELATIVE_RE.test(path) ? normalize(resolve(path)) : path
}

function rawRealPath (path: string, cache?: CanonicalPathCache): string {
  return canonicalPath(process.platform === 'win32' ? win32Path(path.split('?')[0]!) : path, cache)
}

export function realPath (path: string, cache?: CanonicalPathCache): string {
  // Compared in one Unicode form, for file systems that take NFC and NFD names as the same file.
  return rawRealPath(path, cache).normalize('NFC')
}

function win32Path (path: string): string {
  // Windows opens `file.vue. ` as `file.vue`, while the real path lookup refuses such a name.
  return path.split(PATH_SEPARATOR_RE)
    .map(name => name === '.' || name === '..' ? name : name.replace(NAME_END_RE, ''))
    .join('/')
}

async function readSources ({ files }: Pick<CanonicalFiles, 'files'>): Promise<Sources> {
  const sources: Sources = { files: new Map(), sizes: new Set() }
  await Promise.all([...files].map(async (file) => {
    // A missing file or an unresolved specifier has nothing to leak.
    const content = await readFile(file).catch(() => undefined)
    if (content?.length) {
      sources.files.set(content.toString('base64'), file)
      sources.sizes.add(content.length)
    }
  }))
  return sources
}

function findInOutputs (outputs: Array<string | Uint8Array>, sources: Sources): string | undefined {
  if (!sources.files.size) { return }
  for (const output of outputs) {
    const file = (typeof output === 'string' ? findDataUrl(output, sources) : undefined) ?? findSource(output, sources)
    if (file) { return file }
  }
}

function findDataUrl (code: string, sources: Sources): string | undefined {
  for (const [, base64] of code.matchAll(DATA_URL_RE)) {
    const file = sources.files.get(base64!)
    if (file) { return file }
  }
  if (!code.includes('data:')) { return }
  for (const [full, payload] of code.matchAll(DATA_URL_TEXT_RE)) {
    if (full.includes(';base64,')) { continue }
    let decoded: string
    try {
      decoded = decodeURIComponent(payload!)
    } catch {
      continue
    }
    const bytes = Buffer.from(decoded)
    if (!sources.sizes.has(bytes.byteLength)) { continue }
    const file = sources.files.get(bytes.toString('base64'))
    if (file) { return file }
  }
}

function findSource (source: string | Uint8Array, sources: Sources): string | undefined {
  const size = typeof source === 'string' ? Buffer.byteLength(source) : source.byteLength
  if (!sources.sizes.has(size)) { return }
  const bytes = typeof source === 'string' ? Buffer.from(source) : Buffer.from(source.buffer, source.byteOffset, source.byteLength)
  return sources.files.get(bytes.toString('base64'))
}

export function noCodeQuery (id: string): NoCodeQuery | undefined {
  const queryIndex = id.indexOf('?')
  if (queryIndex === -1) { return }
  const cleanPath = id.slice(0, queryIndex)
  const isVue = VUE_FILE_RE.test(cleanPath)
  const search = id.slice(queryIndex + 1)
  // Nuxt and plugin-vue decode the query while Vite matches its special queries as written.
  // A `+` or a second `?` could make them read different keys.
  if (UNSAFE_QUERY_RE.test(search)) { return }
  const segments = search.split('&').map((segment): Segment => {
    const index = segment.indexOf('=')
    return index === -1 ? [segment, undefined] : [segment.slice(0, index), segment.slice(index + 1)]
  })
  const keys = segments.map(([key]) => key)
  // Nuxt reads the first value of a duplicated key and plugin-vue the last.
  if (keys.includes('') || new Set(keys).size !== keys.length) { return }
  if (isServerComponentWrapper(segments)) { return 'wrapper' }
  if (isPageMacro(segments, isVue)) { return 'macro' }
  if (isVue && isStyleBlock(segments)) { return 'style' }
}

function isServerComponentWrapper (segments: Segment[]): boolean {
  const params = new Map(segments)
  // Other modes import the file itself, and the wrapper plugin throws on unknown ones.
  return segments.length === WRAPPER_KEYS.size && segments.every(([key]) => WRAPPER_KEYS.has(key)) &&
    SERVER_COMPONENT_MODES.has(params.get('nuxt_component')!) &&
    IDENTIFIER_RE.test(params.get('nuxt_component_name') ?? '') &&
    IDENTIFIER_RE.test(params.get('nuxt_component_export') ?? '')
}

function isPageMacro (segments: Segment[], isVue: boolean): boolean {
  const [macro, ...block] = segments
  if (macro![0] !== 'macro' || macro![1] !== 'true') { return false }
  // The page meta plugin moves the script block import of a page under `macro=true`.
  // It then strips that import down to the page meta.
  return !block.length || (isVue && isSfcBlock(block, 'script', SCRIPT_LANG_RE, 2, true))
}

function isStyleBlock (segments: Segment[]): boolean {
  // Vite adds `direct` / `used` and a numeric HMR timestamp `t=<ms>` in dev.
  const block = segments.filter(([key, value]) =>
    !(key === 'direct' && value === undefined) &&
    !(key === 'used' && value === undefined) &&
    !(key === 't' && HMR_TIMESTAMP_RE.test(value ?? '')),
  )
  const index = block[2]
  if (index?.[0] !== 'index' || !STYLE_INDEX_RE.test(index[1] ?? '')) { return false }
  let core = 3
  if (block[core]?.[0] === 'scoped' && STYLE_SCOPE_RE.test(block[core]![1] ?? '')) { core++ }
  if (block[core]?.[0] === 'module' && (block[core]![1] === 'true' || IDENTIFIER_RE.test(block[core]![1] ?? ''))) { core++ }
  return isSfcBlock(block, 'style', STYLE_LANG_RE, core)
}

function isSfcBlock (segments: Segment[], type: string, lang: RegExp, core = 2, allowGeneric = false): boolean {
  // plugin-vue writes `vue&type=<type>`, the segments it reads itself, the attributes, then the lang.
  const [vue, blockType] = segments
  const last = segments.at(-1)!
  if (segments.length <= core || vue?.[0] !== 'vue' || vue[1] !== undefined || blockType?.[0] !== 'type' || blockType[1] !== type) { return false }
  if (!lang.test(last[0]) || last[1] !== undefined) { return false }
  const attributes = segments.slice(core, -1)
  if (!attributes.every(([key, value]) => ATTRIBUTE_KEY_RE.test(key) && (value === undefined || ATTRIBUTE_VALUE_RE.test(value)))) {
    return false
  }
  const query = attributes.map(([key, value]) => {
    // Allow `<script setup generic="...">` while still scanning its value for smuggled reserved keys.
    if (allowGeneric && key === 'generic') { return value === undefined ? '' : `=${value}` }
    return value === undefined ? `&${key}` : `&${key}=${value}`
  }).join('')
  // An attribute value may encode `&` and a reserved key for a reader that decodes before splitting.
  // Escapes of non-ASCII bytes never decode to `&` or `?`.
  const decoded = query.replace(ASCII_ESCAPE_RE, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
  return !RESERVED_QUERY_RE.test(query) && !RESERVED_QUERY_RE.test(decoded)
}

export function isPageMetaModule (program: ReturnType<Rollup.PluginContext['parse']>): boolean {
  const [statement] = program.body
  // `export { default } from '...?macro=true&vue&type=script...'` for the script block of a page.
  // A source without `macro=true` is a whole module that the plugin leaves as is.
  if (program.body.length === 1 && statement?.type === 'ExportNamedDeclaration' && MACRO_SOURCE_RE.test(String(statement.source?.value)) && statement.specifiers.length === 1) {
    const [specifier] = statement.specifiers
    return moduleExportName(specifier!.local) === 'default' && moduleExportName(specifier!.exported) === 'default'
  }
  let hasMetaExport = false
  for (const node of program.body) {
    if (node.type === 'ExportDefaultDeclaration' && node.declaration.type === 'Identifier' && node.declaration.name === '__nuxt_page_meta') {
      hasMetaExport = true
      continue
    }
    if (node.type === 'ImportDeclaration' || node.type === 'TryStatement' || node.type === 'IfStatement') { continue }
    if (node.type === 'VariableDeclaration' && node.declarations.every(d => d.id.type === 'Identifier' && d.id.name === '__nuxt_page_meta')) { continue }
    return false
  }
  return hasMetaExport
}

function moduleExportName (node: { type: string, name?: string, value?: unknown }): unknown {
  return node.type === 'Identifier' ? node.name : node.value
}

function refusal (ctx: Rollup.PluginContext, id: string, file: string, targets: ReadonlyMap<string, string>, detail?: string): Error {
  const root = ctx.environment.config.root
  const short = (path: string) => relative(root, path.split('?')[0]!)
  const { importer, target } = findImportPath(ctx, id, targets)
  return bundlerDiagnostics.NUXT_B7044({
    file: short(file),
    importer: importer && short(importer),
    target: target && short(target),
    detail,
  }, { method: 'error' })
}

export function deviceRefusal (id: string): Error {
  const prefix = DEVICE_PREFIX_RE.exec(id)![0]
  const path = (prefix + id.slice(prefix.length).replace(CLEAN_URL_RE, '')).replace(CONTROL_CHARACTER_RE, '')
  const shown = path.length > MAX_SHOWN_ID_LENGTH ? `${path.slice(0, MAX_SHOWN_ID_LENGTH)}...` : path
  return bundlerDiagnostics.NUXT_B7045({ id: shown }, { method: 'error' })
}

function findImportPath (ctx: Rollup.PluginContext, id: string, targets: ReadonlyMap<string, string>): { importer?: string, target?: string } {
  // Each module reached, with the direct importer of `id` it is reached through.
  const via = new Map(importersOf(ctx, id).map(importer => [importer, importer]))
  for (const [current, importer] of via) {
    if (idPaths(current).some(path => targets.has(normalize(path)))) { return { importer, target: current } }
    for (const next of importersOf(ctx, current)) {
      if (!via.has(next)) { via.set(next, importer) }
    }
  }
  return { importer: via.keys().next().value }
}

function importersOf (ctx: Rollup.PluginContext, id: string): string[] {
  if (ctx.environment.mode === 'dev') {
    const importers = (ctx.environment as DevEnvironment).moduleGraph.getModuleById(id)?.importers ?? []
    return [...importers].flatMap(importer => importer.id ? [importer.id] : [])
  }
  const importers: string[] = []
  for (const moduleId of ctx.getModuleIds()) {
    const info = ctx.getModuleInfo(moduleId)
    if (info?.importedIds.includes(id) || info?.dynamicallyImportedIds.includes(id)) { importers.push(moduleId) }
  }
  return importers
}
