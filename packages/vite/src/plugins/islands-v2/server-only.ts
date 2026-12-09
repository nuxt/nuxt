import { Buffer } from 'node:buffer'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import process from 'node:process'
import { isAbsolute, normalize, relative } from 'pathe'
import type { DevEnvironment, Plugin, Rollup } from 'vite'
import type { IslandsV2Registry } from './manifest.ts'
import { canonicalPath } from './scan.ts'

export interface IslandsV2ServerOnlyOptions {
  registry: IslandsV2Registry
  serverOnlyFiles: () => ServerOnlyFiles
}

export interface ServerOnlyFiles {
  /**
   * Files Nuxt never imports on the client, as absolute paths or specifiers the bundler resolves.
   */
  files: ReadonlySet<string>
  /**
   * Server pages among `files` whose page meta module loads on the client, once the page meta
   * plugin strips it down to the page meta.
   *
   * @remarks Empty when the pages module is off, as the page meta plugin is not registered then.
   */
  pages: ReadonlySet<string>
}

interface CanonicalFiles {
  files: Set<string>
  pages: Set<string>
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

const REFUSAL_REASON = 'Server components and server pages only render on the server, so their code must not reach the client bundle. Render a server component by its name instead, which loads only its island wrapper on the client.'
const MACRO_REFUSAL = 'its page meta module still holds the page itself instead of its page meta, which happens when the page mentions `__nuxt_page_meta` without calling `definePageMeta`, or re-exports another module as a whole'
const ASSET_REFUSAL = 'the client build holds its source as an asset, which happens when `new URL(..., import.meta.url)` or a CSS `url()` refers to it'
const MAX_SHOWN_ID_LENGTH = 200
const DATA_URL_RE = /;base64,([\w+/]+=*)/g
const MACRO_SOURCE_RE = /\?macro=true(?:&|$)/
const UNSAFE_QUERY_RE = /[+?#]/
// Cuts an id at its first `?` or `#`, as `cleanUrl` of Vite does before reading a file,
// and past a line break too, where `cleanUrl` cuts later or not at all.
const CLEAN_URL_RE = /[?#].*$/s
// `C:dir/file` on Windows, which Node reads from the current directory of drive C.
const DRIVE_RELATIVE_RE = /^[a-z]:(?![/\\])/i
// `//./C:/file`, `//?/C:/file` or `\??\C:\file`, Windows device paths,
// which are refused rather than resolved.
const DEVICE_PREFIX_RE = /^(?:[/\\]{2}[.?]|[/\\]\?\?)[/\\]/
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
// plugin-vue adds the other attributes of a block to its query with `encodeURIComponent`, and the
// dev server decodes them with `decodeURI`, which keeps `&`, `=`, `?`, `#` and `+` encoded.
const ATTRIBUTE_KEY_RE = /^[a-z_][\w-]*$/i
const ATTRIBUTE_VALUE_RE = /^[^=]*$/
const ASCII_ESCAPE_RE = /%([0-7][\da-f])/gi
// Queries that Vite, plugin-vue or Nuxt read, matched on the raw text as Vite matches them.
const RESERVED_QUERY_RE = /[?&](?:(?:raw|url|inline|no-inline|worker|sharedworker|worker_file|html-proxy|style-attr|transform-only|import|direct|t|v|vite-wasm-instance|used|vue|type|index|src|scoped|module|lang|id|generic|macro|nuxt_component|nuxt_component_name|nuxt_component_export)\b|commonjs-)/

/**
 * Refuses to load a server-only file in the client environment, in build and in dev, whatever
 * import reaches it, and fails a client build that holds one as an asset. The
 * `createServerComponent` wrapper, the page meta of server pages and style blocks still load.
 */
export function islandsV2ServerOnlyPlugin (options: IslandsV2ServerOnlyOptions): Plugin[] {
  const { registry, serverOnlyFiles } = options
  let canonical: { source: ServerOnlyFiles, files: Promise<CanonicalFiles> } | undefined
  // Real path of each module path, as a short name, a symlink or a junction
  // is another name of a file.
  const realPaths = new Map<string, string>()

  const canonicalFiles = (ctx: Rollup.PluginContext) => {
    const source = serverOnlyFiles()
    if (canonical?.source !== source) {
      realPaths.clear()
      const files = canonicalize(ctx, source)
      canonical = { source, files }
      // A failed resolve fails the loads waiting for it, and the next load tries again.
      files.catch(() => { if (canonical?.files === files) { canonical = undefined } })
    }
    return canonical.files
  }
  const findServerOnlyFile = async (ctx: Rollup.PluginContext, candidates: string[]) => {
    const paths = candidates.filter(isAbsolute)
    if (!paths.length) { return }
    const { files, pages } = await canonicalFiles(ctx)
    if (!files.size) { return }
    for (const path of paths) {
      let file = realPaths.get(path)
      if (file === undefined) {
        file = realPath(path)
        realPaths.set(path, file)
      }
      if (files.has(file)) { return { file, page: pages.has(file) } }
    }
  }
  const applyToEnvironment: Plugin['applyToEnvironment'] = environment => environment.config.consumer === 'client'

  return [
    {
      name: 'nuxt:islands-v2-server-only',
      enforce: 'pre',
      applyToEnvironment,
      watchChange () {
        realPaths.clear()
      },
      load: {
        order: 'pre',
        filter: { id: { exclude: /^\0/ } },
        async handler (id) {
          if (DEVICE_PREFIX_RE.test(id) && serverOnlyFiles().files.size) {
            this.error(deviceRefusalMessage(id))
          }
          const query = noCodeQuery(id)
          const [path, ...reads] = idPaths(id)
          // A no-code query only holds for the file of the whole path, as Vite still reads the file
          // cut at `#` when the plugin meant to take the query skips it.
          const cut = await findServerOnlyFile(this, reads)
          if (cut) { this.error(refusalMessage(this, id, cut.file, registry.targets)) }
          if (query === 'wrapper' || query === 'style') { return }
          const match = await findServerOnlyFile(this, [path!])
          if (match && !(query === 'macro' && match.page)) {
            this.error(refusalMessage(this, id, match.file, registry.targets))
          }
        },
      },
      transform: {
        // Runs after the page meta plugin, which leaves a page as it is when it finds no page meta
        // in a module that mentions `__nuxt_page_meta`.
        order: 'post',
        filter: { id: /[?&]macro=true/ },
        async handler (code, id) {
          const match = noCodeQuery(id) === 'macro' ? await findServerOnlyFile(this, idPaths(id)) : undefined
          if (!match?.page) { return }
          if (!isPageMetaModule(this.parse(code))) {
            this.error(refusalMessage(this, id, match.file, registry.targets, MACRO_REFUSAL))
          }
          // The map of a page compiled before the page meta plugin, like a `.tsx` one,
          // carries the page.
          return { code, map: { mappings: '' } }
        },
      },
      generateBundle: {
        // Vite reads the file of a `new URL()` or a CSS `url()` itself, without the load hook, then
        // inlines it as a base64 data URL or emits it as is. Runs after the CSS is emitted.
        order: 'post',
        async handler (_, bundle) {
          const sources = await readSources(await canonicalFiles(this))
          if (!sources.files.size) { return }
          for (const output of Object.values(bundle)) {
            const source = output.type === 'chunk' ? output.code : output.source
            const file = (typeof source === 'string' ? findDataUrl(source, sources) : undefined) ?? findSource(source, sources)
            if (file) { this.error(refusalMessage(this, file, file, registry.targets, ASSET_REFUSAL)) }
          }
        },
      },
    },
    {
      name: 'nuxt:islands-v2-server-only-style-maps',
      enforce: 'pre',
      applyToEnvironment,
      transform: {
        // plugin-vue loads a style block with a map that holds the whole file as its source, so
        // the block gets an empty map instead.
        order: 'pre',
        filter: { id: /[?&]type=style/ },
        async handler (code, id) {
          if (noCodeQuery(id) === 'style' && await findServerOnlyFile(this, idPaths(id))) {
            return { code, map: { mappings: '' } }
          }
        },
      },
    },
  ]
}

async function canonicalize (ctx: Rollup.PluginContext, source: ServerOnlyFiles): Promise<CanonicalFiles> {
  const canonicalFiles = async (files: ReadonlySet<string>) => {
    const canonical = new Set<string>()
    await Promise.all([...files].map(async (file) => {
      // Components registered by a package specifier or an alias are compared once resolved.
      const resolved = isAbsolute(absolutePath(file)) ? file : (await ctx.resolve(file))?.id
      const real = resolved && realPath(absolutePath(resolved))
      if (real) { canonical.add(real) }
    }))
    return canonical
  }
  const [files, pages] = await Promise.all([canonicalFiles(source.files), canonicalFiles(source.pages)])
  return { files, pages }
}

function idPaths (id: string): string[] {
  const path = id.split('?')[0]!
  // Vite reads a file at the id cut at its first `?` or `#`, so `./Secret.server.vue#x?raw` reads
  // `Secret.server.vue`, while a file whose name holds a `#` still goes by its full name.
  const read = id.replace(CLEAN_URL_RE, '')
  return (read === path ? [path] : [path, read]).map(absolutePath)
}

function absolutePath (path: string): string {
  return DRIVE_RELATIVE_RE.test(path) ? normalize(resolve(path)) : path
}

function realPath (path: string): string {
  // Compared in one Unicode form, for file systems that take NFC and NFD names as the same file.
  return canonicalPath(process.platform === 'win32' ? win32Path(path.split('?')[0]!) : path).normalize('NFC')
}

function win32Path (path: string): string {
  // Windows opens `file.vue. ` as `file.vue`, while the real path lookup refuses such a name.
  return path.split(PATH_SEPARATOR_RE)
    .map(name => name === '.' || name === '..' ? name : name.replace(NAME_END_RE, ''))
    .join('/')
}

async function readSources ({ files }: CanonicalFiles): Promise<Sources> {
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

function findDataUrl (code: string, sources: Sources): string | undefined {
  for (const [, base64] of code.matchAll(DATA_URL_RE)) {
    const file = sources.files.get(base64!)
    if (file) { return file }
  }
}

function findSource (source: string | Uint8Array, sources: Sources): string | undefined {
  const size = typeof source === 'string' ? Buffer.byteLength(source) : source.byteLength
  if (!sources.sizes.has(size)) { return }
  const bytes = typeof source === 'string' ? Buffer.from(source) : Buffer.from(source.buffer, source.byteOffset, source.byteLength)
  return sources.files.get(bytes.toString('base64'))
}

function noCodeQuery (id: string): NoCodeQuery | undefined {
  const queryIndex = id.indexOf('?')
  if (queryIndex === -1) { return }
  const search = id.slice(queryIndex + 1)
  // Nuxt and plugin-vue decode the query while Vite matches its special queries as written,
  // so `+` or a second `?` could make them read different keys.
  if (UNSAFE_QUERY_RE.test(search)) { return }
  const segments = search.split('&').map((segment): Segment => {
    const index = segment.indexOf('=')
    return index === -1 ? [segment, undefined] : [segment.slice(0, index), segment.slice(index + 1)]
  })
  const keys = segments.map(([key]) => key)
  // Nuxt reads the first value of a duplicated key and plugin-vue the last.
  if (keys.includes('') || new Set(keys).size !== keys.length) { return }
  if (isServerComponentWrapper(segments)) { return 'wrapper' }
  if (isPageMacro(segments)) { return 'macro' }
  if (isStyleBlock(segments)) { return 'style' }
}

function isServerComponentWrapper (segments: Segment[]): boolean {
  const params = new Map(segments)
  // Other modes import the file itself, and the wrapper plugin throws on unknown ones.
  return segments.length === WRAPPER_KEYS.size && segments.every(([key]) => WRAPPER_KEYS.has(key)) &&
    SERVER_COMPONENT_MODES.has(params.get('nuxt_component')!) &&
    IDENTIFIER_RE.test(params.get('nuxt_component_name') ?? '') &&
    IDENTIFIER_RE.test(params.get('nuxt_component_export') ?? '')
}

function isPageMacro (segments: Segment[]): boolean {
  const [macro, ...block] = segments
  if (macro![0] !== 'macro' || macro![1] !== 'true') { return false }
  // The page meta plugin moves the script block import of a page under `macro=true`,
  // which it then strips down to the page meta.
  return !block.length || isSfcBlock(block, 'script', SCRIPT_LANG_RE)
}

function isStyleBlock (segments: Segment[]): boolean {
  // Vite adds `direct` in dev when a `<link>` asks for the style, and serves its CSS.
  const block = segments.filter(segment => !(segment[0] === 'direct' && segment[1] === undefined))
  const [index, scoped] = block.slice(2)
  if (index?.[0] !== 'index' || !STYLE_INDEX_RE.test(index[1] ?? '')) { return false }
  const core = scoped?.[0] === 'scoped' && STYLE_SCOPE_RE.test(scoped[1] ?? '') ? 4 : 3
  return isSfcBlock(block, 'style', STYLE_LANG_RE, core)
}

function isSfcBlock (segments: Segment[], type: string, lang: RegExp, core = 2): boolean {
  // plugin-vue writes `vue&type=<type>`, the segments it reads itself, the attributes,
  // then the lang.
  const [vue, blockType] = segments
  const last = segments.at(-1)!
  if (segments.length <= core || vue?.[0] !== 'vue' || vue[1] !== undefined || blockType?.[0] !== 'type' || blockType[1] !== type) { return false }
  if (!lang.test(last[0]) || last[1] !== undefined) { return false }
  const attributes = segments.slice(core, -1)
  if (!attributes.every(([key, value]) => ATTRIBUTE_KEY_RE.test(key) && (value === undefined || ATTRIBUTE_VALUE_RE.test(value)))) {
    return false
  }
  const query = attributes.map(([key, value]) => value === undefined ? `&${key}` : `&${key}=${value}`).join('')
  // An attribute value may encode `&` and a reserved key for a reader that decodes before it
  // splits, while escapes of non-ASCII bytes never decode to `&` or `?`.
  const decoded = query.replace(ASCII_ESCAPE_RE, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)))
  return !RESERVED_QUERY_RE.test(query) && !RESERVED_QUERY_RE.test(decoded)
}

function isPageMetaModule (program: ReturnType<Rollup.PluginContext['parse']>): boolean {
  const [statement] = program.body
  // `export { default } from '...?macro=true&vue&type=script...'` for the script block of a page,
  // while a source without `macro=true` is a whole module that the plugin leaves as is.
  if (program.body.length === 1 && statement?.type === 'ExportNamedDeclaration' && MACRO_SOURCE_RE.test(String(statement.source?.value)) && statement.specifiers.length === 1) {
    const [specifier] = statement.specifiers
    return moduleExportName(specifier!.local) === 'default' && moduleExportName(specifier!.exported) === 'default'
  }
  // plugin-vue names the component it exports by default `_sfc_main`,
  // and a module has one default export.
  return program.body.some(node => node.type === 'ExportDefaultDeclaration' && node.declaration.type === 'Identifier' && node.declaration.name === '__nuxt_page_meta')
}

function moduleExportName (node: { type: string, name?: string, value?: unknown }): unknown {
  return node.type === 'Identifier' ? node.name : node.value
}

function refusalMessage (ctx: Rollup.PluginContext, id: string, file: string, targets: ReadonlyMap<string, string>, detail?: string): string {
  const root = ctx.environment.config.root
  const short = (path: string) => relative(root, path.split('?')[0]!)
  const message = `[nuxt] [islands] \`${short(file)}\` is server-only and cannot load on the client`
  return `${message}${importedBy(short, findImportPath(ctx, id, targets))}${detail ? `; ${detail}` : ''}. ${REFUSAL_REASON}`
}

function deviceRefusalMessage (id: string): string {
  const prefix = DEVICE_PREFIX_RE.exec(id)![0]
  const path = (prefix + id.slice(prefix.length).replace(CLEAN_URL_RE, '')).replace(CONTROL_CHARACTER_RE, '')
  const shown = path.length > MAX_SHOWN_ID_LENGTH ? `${path.slice(0, MAX_SHOWN_ID_LENGTH)}...` : path
  return `[nuxt] [islands] \`${shown}\` starts with a Windows device prefix (\`//./\`, \`//?/\` or \`\\??\\\`), which Nuxt does not load on the client while the app has server components or server pages.`
}

function importedBy (short: (path: string) => string, { importer, target }: { importer?: string, target?: string }): string {
  if (!importer) { return '' }
  if (!target) { return `; it is imported by \`${short(importer)}\`` }
  if (short(target) === short(importer)) { return `; it is imported by the v-load-client target \`${short(target)}\`` }
  return `; it is imported by \`${short(importer)}\`, reached from the v-load-client target \`${short(target)}\``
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
