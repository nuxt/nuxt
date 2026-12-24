import fs from 'node:fs'

import { normalize, relative } from 'pathe'
import { joinURL } from 'ufo'
import { getLayerDirectories, resolveFiles, resolvePath, tryUseNuxt, useNuxt } from '@nuxt/kit'
import { pageDiagnostics } from '@nuxt/kit/internal'
import { genDynamicImport, genImport, genSafeVariableName } from 'knitwork'
import { filename } from 'pathe/utils'
import { hash } from 'ohash'
import { defu } from 'defu'
import { createRouteTree } from 'vue-router/unplugin'
import type { RouteTree, TreeNode } from 'vue-router/unplugin'

import { linkToAlias, toArray } from '../utils.ts'
import { reportScanProblem } from '../core/scan-problems.ts'
import { getAppStructureVersion } from '../core/app.ts'
import { getPageIslandKey } from '../components/page-islands.ts'
import type { ScanReporter } from '../core/scan-problems.ts'
import { defaultExtractionKeys, dynamicPageMetaCache, getDefinePageInfo, getDynamicMetaKeys, getDynamicPageMeta, getRouteMeta, locatePageMetaKey, shouldExtractSerializablePageMeta } from './page-meta-extraction.ts'
import type { Nuxt, NuxtPage } from 'nuxt/schema'

/** A page file. Its priority is the index of its pages directory. */
export interface InputFile {
  path: string
}

/** A persistent route tree, updated incrementally as page files are added and removed in development. */
export interface PagesContext {
  /**
   * Emit NuxtPage[] from the current tree state. Its route name collisions go to `report`,
   * and with no `report` they are logged only when the tree changed.
   */
  emit: (report?: ScanReporter) => NuxtPage[]
  /** Add a file to the tree (incremental). Its priority is the index of its pages directory. */
  addFile: (filePath: string) => void
  /** Remove a file from the tree, restoring any file it overrode. Returns `true` if the file was found and removed. */
  removeFile: (filePath: string) => boolean
  /** Replace the tree contents from a fresh file list. */
  rebuild: (files: InputFile[]) => void
  /** Set of absolute file paths currently tracked in the tree. */
  trackedFiles: Set<string>
}

export interface PagesContextOptions {
  /** The pages directories, from the highest priority to the lowest. */
  roots?: string[]
  shouldUseServerComponents?: boolean
  extensions?: string[]
  caseSensitive?: boolean
  trailingSlash?: 'always' | 'never' | 'ignore'
  /** Name `users/[id].vue` `users-id` instead of the vue-router name `/users/[id]`. */
  legacyRouteNames?: boolean
}

const DEFAULT_PAGE_EXTENSIONS = ['.js', '.jsx', '.mjs', '.ts', '.tsx', '.vue']
const TRAILING_SLASHES_RE = /\/+$/

/**
 * The tree node of each emitted page with the full path it was emitted with,
 * so its file matcher can be used while the path is unchanged.
 */
export const pageTreeNodes = new WeakMap<NuxtPage, TreeNode>()

/** How a page was emitted from its files, to add the files again in another route tree. */
export interface PageFiles {
  /** Path of the page when it was emitted. */
  path: string
  /** Route path of each file of the page, relative to its pages directory and without the extension. */
  routePaths: Record<string, string>
}

export const pageFiles = new WeakMap<NuxtPage, PageFiles>()

/** Legacy Nuxt route names: `users/[id]/index.vue` becomes `users-id`. Groups are left out. */
function getLegacyRouteName (node: TreeNode): string {
  const parts: string[] = []
  for (let current: TreeNode | undefined = node; current?.parent; current = current.parent) {
    const value = current.value
    if (value.isGroup()) { continue }
    parts.unshift(value.isIndex
      ? 'index'
      : value.subSegments.map(part => typeof part === 'string' ? safeDecode(part) : part.paramName).join(''))
  }
  return parts.join('/').replace(INDEX_RE, '').replace(SLASH_RE, '-') || 'index'
}

const INDEX_RE = /\/index$/
const SLASH_RE = /\//g

function safeDecode (text: string): string {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

function joinSegments (a: string, b: string): string {
  return a && b ? `${a}/${b}` : a || b
}

/** A page file that can render a route view, see `createPagesContext`. */
interface PageCandidate {
  filePath: string
  /** Index of its pages directory, lower wins. */
  priority: number
  mode: NuxtPage['mode']
  /** Insertion order, the first one wins inside a layer. */
  order: number
}

export function createPagesContext (options: PagesContextOptions = {}): PagesContext {
  // an unchanged tree is emitted from cache, which reports no collisions, so they are kept
  let changed = true
  let collisions: Array<{ file: string, existingFile: string }> = []
  let cached: NuxtPage[] | undefined
  const tree: RouteTree = createRouteTree({
    // Nuxt page names never nest with dots
    pathParser: { dotNesting: false },
    ...options.legacyRouteNames ? { getRouteName: getLegacyRouteName } : {},
    caseSensitive: options.caseSensitive,
    trailingSlash: options.trailingSlash,
  })
  // the most specific root wins
  const roots = (options.roots ?? [])
    .map((dir, priority) => ({ dir: dir.replace(TRAILING_SLASHES_RE, ''), priority }))
    .sort((a, b) => b.dir.length - a.dir.length)
  const extensions = (options.extensions ?? DEFAULT_PAGE_EXTENSIONS).toSorted((a, b) => b.length - a.length)
  const modes = (options.shouldUseServerComponents ? ['server', 'client'] : ['client']) as Array<NonNullable<NuxtPage['mode']>>
  const trackedFiles = new Set<string>()
  /** Files of each route view by route path (e.g. `users/[id]`, `index@aside`), the winner first. */
  const candidates = new Map<string, PageCandidate[]>()
  const routePaths = new Map<string, string>()
  let order = 0

  function addFile (filePath: string) {
    removeFile(filePath)
    trackedFiles.add(filePath)
    const root = roots.find(root => filePath.startsWith(root.dir + '/'))
    if (!root) { return }

    let routePath = filePath.slice(root.dir.length + 1)
    const extension = extensions.find(ext => routePath.endsWith(ext))
    if (extension) { routePath = routePath.slice(0, -extension.length) }
    const mode = modes.find(mode => routePath.endsWith(`.${mode}`))
    if (mode) { routePath = routePath.slice(0, -mode.length - 1) }

    const file: PageCandidate = { filePath, priority: root.priority, mode, order: order++ }
    const files = candidates.get(routePath) ?? []
    const previous = files[0]
    files.push(file)
    files.sort((a, b) => a.priority - b.priority || a.order - b.order)
    candidates.set(routePath, files)
    routePaths.set(filePath, routePath)
    if (files[0] === file) {
      if (previous) { tree.removeChild(previous.filePath) }
      tree.insert(routePath, filePath)
    }
  }

  function removeFile (filePath: string): boolean {
    if (!trackedFiles.delete(filePath)) { return false }
    const routePath = routePaths.get(filePath)
    if (routePath === undefined) { return true }
    routePaths.delete(filePath)
    const files = candidates.get(routePath)!
    const index = files.findIndex(file => file.filePath === filePath)
    files.splice(index, 1)
    if (index === 0) {
      tree.removeChild(filePath)
      if (files[0]) { tree.insert(routePath, files[0].filePath) }
    }
    if (!files.length) { candidates.delete(routePath) }
    return true
  }

  /** The mode of a view when all its files, of every layer, have the same one. */
  function getMode (filePath: string): NuxtPage['mode'] {
    const files = candidates.get(routePaths.get(filePath)!)!
    const found = new Set(files.map(file => file.mode))
    return found.size === 1 ? files[0]!.mode : undefined
  }

  function toPages (node: Pick<TreeNode, 'getChildrenSorted'>, prefix: string, isNested: boolean, pages: NuxtPage[], names: Map<string, string>): NuxtPage[] {
    for (const child of node.getChildrenSorted()) {
      const path = joinSegments(prefix, child.value.pathSegment)
      if (!child.hasComponents) {
        toPages(child, path, isNested, pages, names)
        continue
      }
      const components = child.components
      const file = components.default ?? Object.values(components)[0]!
      const page: NuxtPage = { path: isNested ? path : `/${path}`, file, children: [] }
      pageTreeNodes.set(page, child)
      pageFiles.set(page, { path: page.path, routePaths: Object.fromEntries(Object.values(components).map(file => [file, routePaths.get(file)!])) })

      const groups: string[] = []
      for (let current: TreeNode | undefined = child; current?.parent; current = current.parent) {
        if (current.value.isGroup()) { groups.unshift(current.value.groupName) }
      }
      if (groups.length) { page.meta = { groups } }

      if (Object.keys(components).some(view => view !== 'default')) {
        page.components = { default: file, ...components }
      }

      const mode = components.default && getMode(components.default)
      if (mode) { page.mode = mode }

      toPages(child, '', true, page.children!, names)
      // the index child owns the name
      const name = page.children!.some(c => c.path === '') ? undefined : child.name || undefined
      if (name) {
        const existingFile = names.get(name)
        if (existingFile) { collisions.push({ file, existingFile }) }
        names.set(name, file)
        page.name = name
      }
      pages.push(page)
    }
    return pages
  }

  return {
    emit (report) {
      const recomputed = changed
      if (recomputed) {
        collisions = []
        cached = toPages(tree, '', false, [], new Map())
      }
      changed = false
      if (report || recomputed) {
        for (const { file, existingFile } of collisions) {
          (report ?? reportScanProblem)(`NUXT_B4004\0${file}\0${existingFile}`, [file, existingFile], () => pageDiagnostics.NUXT_B4004({ file: linkToAlias(file), existingFile: linkToAlias(existingFile) }))
        }
      }
      return clonePages(cached!)
    },
    addFile (filePath: string) {
      changed = true
      addFile(filePath)
    },
    removeFile (filePath: string) {
      const removed = removeFile(filePath)
      if (removed) {
        changed = true
      }
      return removed
    },
    rebuild (files: InputFile[]) {
      changed = true
      tree.clear()
      trackedFiles.clear()
      candidates.clear()
      routePaths.clear()
      for (const f of files) {
        addFile(f.path)
      }
    },
    trackedFiles,
  }
}

/** Copy emitted pages so hooks can mutate them without changing the cache. */
function clonePages (pages: NuxtPage[]): NuxtPage[] {
  return pages.map((page) => {
    const clone: NuxtPage = { ...page, children: clonePages(page.children!) }
    if (page.meta) { clone.meta = { ...page.meta, groups: [...page.meta.groups as string[]] } }
    if (page.components) { clone.components = { ...page.components } }
    pageTreeNodes.set(clone, pageTreeNodes.get(page)!)
    pageFiles.set(clone, pageFiles.get(page)!)
    return clone
  })
}

/** Scan the pages directories of every layer and resolve the full route tree. */
export async function resolvePagesRoutes (pattern: string | string[], nuxt = useNuxt(), ctx?: PagesContext, originalPagePaths?: WeakMap<NuxtPage, string>, report?: ScanReporter): Promise<NuxtPage[]> {
  const pagesDirs = getLayerDirectories(nuxt).map(d => d.appPages)
  const filesPerLayer = await Promise.all(pagesDirs.map(dir => resolveFiles(dir, pattern)))

  const inputFiles: InputFile[] = []
  for (const files of filesPerLayer) {
    for (const file of files) {
      inputFiles.push({ path: file })
    }
  }

  const pagesCtx = ctx ?? createPagesContext(getPagesContextOptions(nuxt, pagesDirs))
  pagesCtx.rebuild(inputFiles)

  return augmentAndResolve(pagesCtx.emit(report), pagesCtx.trackedFiles, nuxt, originalPagePaths, report)
}

/** The options of the pages context of a Nuxt app. */
export function getPagesContextOptions (nuxt: Nuxt, roots: string[]): PagesContextOptions {
  return {
    roots,
    shouldUseServerComponents: !!nuxt.options.experimental.componentIslands,
    extensions: nuxt.options.extensions,
    caseSensitive: !!nuxt.options.router.options.caseSensitive,
    trailingSlash: nuxt.options.router.options.trailingSlash,
    legacyRouteNames: nuxt.options.router.options.legacyRouteNames,
  }
}

/** Augment pages with their extracted page metadata and run the `pages:extend` and `pages:resolved` hooks. */
export async function augmentAndResolve (pages: NuxtPage[], trackedFiles: Set<string>, nuxt = useNuxt(), originalPagePaths?: WeakMap<NuxtPage, string>, report: ScanReporter = reportScanProblem): Promise<NuxtPage[]> {
  const shouldAugment = nuxt.options.experimental.scanPageMeta

  if (shouldAugment === false) {
    await nuxt.callHook('pages:extend', pages)
    return pages
  }

  const generatedNames = recordRouteNames(pages)
  const augmentCtx = {
    extraExtractionKeys: new Set([
      'middleware',
      ...nuxt.options.experimental.extraPageMetaExtractionKeys || [],
    ]),
    extractSerializable: shouldExtractSerializablePageMeta(nuxt),
    fullyResolvedPaths: trackedFiles,
    originalPagePaths,
    nuxt,
  }
  if (shouldAugment === 'after-resolve') {
    await nuxt.callHook('pages:extend', pages)
    await augmentPages(pages, nuxt.vfs, augmentCtx)
  } else {
    const augmentedPages = await augmentPages(pages, nuxt.vfs, augmentCtx)
    await nuxt.callHook('pages:extend', pages)
    await augmentPages(pages, nuxt.vfs, { pagesToSkip: augmentedPages, ...augmentCtx })
    augmentedPages?.clear()
  }

  await nuxt.callHook('pages:resolved', pages)

  warnOnDuplicateRouteNames(pages, generatedNames, dynamicPageMetaCache(nuxt), { vfs: nuxt.vfs, trackedFiles }, report)

  return pages
}

function recordRouteNames (routes: NuxtPage[], names = new WeakMap<NuxtPage, string | undefined>()) {
  for (const route of routes) {
    names.set(route, route.name)
    if (route.children) {
      recordRouteNames(route.children, names)
    }
  }
  return names
}

interface NamedRoute {
  route: NuxtPage
  file: string
  path: string
}

/**
 * Warn when a route name is reused, as Vue Router replaces the earlier route with that name.
 * Collisions between names that are all still generated from file paths are left to `NUXT_B4004`.
 */
function warnOnDuplicateRouteNames (pages: NuxtPage[], generatedNames: WeakMap<NuxtPage, string | undefined>, dynamicPageMeta: Map<string, ReadonlySet<string>>, sources: { vfs: Record<string, string>, trackedFiles: Set<string> }, report: ScanReporter) {
  const isExplicit = (route: NuxtPage) => !generatedNames.has(route) || generatedNames.get(route) !== route.name
  const seen = new Map<string, NamedRoute>()

  /** Where the page names `route`, when its name comes from `definePageMeta` in a page of the tree. */
  function locate (route: NuxtPage, file: string): string {
    if (!route.name || !generatedNames.has(route) || generatedNames.get(route) === route.name) {
      return file
    }
    try {
      const contents = sources.vfs[file] ?? (sources.trackedFiles.has(file) ? fs.readFileSync(file, 'utf-8') : undefined)
      return (contents !== undefined && locatePageMetaKey(contents, file, 'name', route.name)) || file
    } catch {
      return file
    }
  }

  function walk (routes: NuxtPage[], parentPath: string) {
    for (const route of routes) {
      const path = route.path.startsWith('/') ? route.path : joinURL(parentPath, route.path)
      if (route.name && route.file && !getDynamicPageMeta(route, dynamicPageMeta).has('name')) {
        const existing = seen.get(route.name)
        if (existing && existing.route !== route && (isExplicit(route) || isExplicit(existing.route))) {
          const { name, file } = route
          report(`NUXT_B4028\0${name}\0${path}\0${file}\0${existing.path}\0${existing.file}`, [locate(route, file), locate(existing.route, existing.file)], () => pageDiagnostics.NUXT_B4028({
            name,
            path,
            file: linkToAlias(file),
            existingPath: existing.path,
            existingFile: linkToAlias(existing.file),
          }))
        }
        seen.set(route.name, { route, file: route.file, path })
      }
      if (route.children?.length) {
        walk(route.children, path)
      }
    }
  }

  walk(pages, '/')
}

interface AugmentPagesContext {
  fullyResolvedPaths?: Set<string>
  pagesToSkip?: Set<string>
  augmentedPages?: Set<string>
  extraExtractionKeys?: Set<string>
  extractSerializable?: boolean
  originalPagePaths?: WeakMap<NuxtPage, string>
  /** Owner of the dynamic page meta recorded during augmentation. */
  nuxt?: Nuxt | null
}

export async function augmentPages (routes: NuxtPage[], vfs: Record<string, string>, ctx: AugmentPagesContext = {}) {
  ctx.augmentedPages ??= new Set()
  const dynamicPageMeta = dynamicPageMetaCache(ctx.nuxt ?? tryUseNuxt())
  for (const route of routes) {
    if (route.file && !ctx.pagesToSkip?.has(route.file)) {
      const fileContent = vfs[route.file] ?? fs.readFileSync(ctx.fullyResolvedPaths?.has(route.file) ? route.file : await resolvePath(route.file), 'utf-8')
      const routeMeta = getRouteMeta(fileContent, route.file, ctx.extraExtractionKeys, { extractSerializable: ctx.extractSerializable })
      const definePage = getDefinePageInfo(fileContent, route.file)
      const routeBlock = {
        ...(definePage?.path !== undefined && { path: definePage.path }),
        ...(definePage?.params && { params: definePage.params }),
        ...(definePage?.props !== undefined && { props: definePage.props }),
      }
      if (Object.keys(routeBlock).length) {
        // keep the param parsers of the file when `definePage()` changes the path
        pageTreeNodes.get(route)?.setCustomRouteBlock(route.file, routeBlock)
      }
      const dynamic = getDynamicMetaKeys(route.file, ctx.extraExtractionKeys, { extractSerializable: ctx.extractSerializable })
      if (dynamic.size) {
        dynamicPageMeta.set(normalize(route.file), dynamic)
      } else {
        dynamicPageMeta.delete(normalize(route.file))
      }
      if (route.meta) {
        routeMeta.meta = defu({}, routeMeta.meta, route.meta)
      }
      if (route.rules) {
        routeMeta.rules = defu({}, routeMeta.rules, route.rules)
      }

      // Only the first route per file takes the file's `name`/`path`; a `pages:extend` route
      // reusing that file keeps its own, else the duplicate route name drops the original (#27358).
      if (ctx.augmentedPages.has(route.file)) {
        delete routeMeta.name
        delete routeMeta.path
      }

      if (routeMeta.path !== undefined && routeMeta.path !== route.path) {
        ctx.originalPagePaths?.set(route, route.path)
      }

      Object.assign(route, routeMeta)
      ctx.augmentedPages.add(route.file)
    }

    if (route.children && route.children.length > 0) {
      await augmentPages(route.children, vfs, ctx)
    }
  }
  return ctx.augmentedPages
}

/** Page files whose component can have `__name` rewritten by the build-time transform. */
const PAGE_COMPONENT_FILE_RE = /\.vue$/

/**
 * Map each transformable page file to the `__name` to assign to its component at build time.
 * A file is omitted, or mapped to `undefined`, when its route name cannot be known until runtime
 * (a dynamic `definePageMeta` name, `scanPageMeta` disabled, several routes sharing the file with
 * different names, or a non-component file), so the runtime assignment keeps applying to it.
 */
export function getPageComponentNames (pages: NuxtPage[], nuxt = useNuxt()): Map<string, string | undefined> {
  const pageNames = new Map<string, string | undefined>()
  if (!nuxt || !nuxt.options.experimental.scanPageMeta) {
    return pageNames
  }
  const dynamicPageMeta = dynamicPageMetaCache(nuxt)
  const namedViews = new Set<string>()
  const visit = (page: NuxtPage) => {
    if (page.file && PAGE_COMPONENT_FILE_RE.test(page.file)) {
      const file = normalize(page.file)
      const name = page.name && !getDynamicPageMeta(page, dynamicPageMeta).has('name') && !isSymlink(file, nuxt)
        ? page.name
        : undefined
      if (!pageNames.has(file)) {
        pageNames.set(file, name)
      } else if (pageNames.get(file) !== name) {
        // Several routes can reuse one file under different names; a single build-time name
        // cannot express both.
        pageNames.set(file, undefined)
      }
    }
    for (const [view, viewFile] of Object.entries(page.components || {})) {
      if (view !== 'default' && PAGE_COMPONENT_FILE_RE.test(viewFile)) {
        namedViews.add(normalize(viewFile))
      }
    }
    if (page.children?.length) {
      for (const child of page.children) { visit(child) }
    }
  }
  for (const page of pages) { visit(page) }
  // The runtime assignment only renames the resolved default (or its client clone), never a
  // named view's component, so a file shared with a named view keeps it.
  for (const file of namedViews) {
    pageNames.set(file, undefined)
  }
  return pageNames
}

const symlinkCache = new WeakMap<Nuxt, { version: number, files: Map<string, boolean> }>()

/** Drop the cached symlink check for `file`, which an in-place change does not invalidate. */
export function invalidatePageSymlink (nuxt: Nuxt, file: string): void {
  symlinkCache.get(nuxt)?.files.delete(normalize(file))
}

function isSymlink (file: string, nuxt: Nuxt): boolean {
  const version = getAppStructureVersion(nuxt)
  let cache = symlinkCache.get(nuxt)
  if (!cache || cache.version !== version) {
    cache = { version, files: new Map() }
    symlinkCache.set(nuxt, cache)
  }
  let result = cache.files.get(file)
  if (result === undefined) {
    try {
      result = normalize(fs.realpathSync(file)) !== file
    } catch {
      return false
    }
    cache.files.set(file, result)
  }
  return result
}

function serializeRouteValue (value: any, skipSerialisation = false) {
  if (skipSerialisation || value === undefined) { return undefined }
  return JSON.stringify(value)
}

/** A route record with every field serialized to a JavaScript expression. */
export type NormalizedRoute = Partial<Record<Exclude<keyof NuxtPage, 'file' | 'children'>, string>> & { component?: string }
type NormalizedRouteKeys = (keyof NormalizedRoute)[]
export interface NormalizedRouteEntry {
  page: NuxtPage
  route: NormalizedRoute
  children?: NormalizedRouteEntry[]
  /** The `definePageMeta` keys whose value is only known at runtime. */
  dynamic: ReadonlySet<string>
}
export interface NormalizeRoutesOptions {
  overrideMeta?: boolean
  /** Pages whose component can only render in one environment, keyed by the stub to use elsewhere. */
  restrictedPages?: ReadonlyMap<NuxtPage, keyof typeof PAGE_STUBS>
  serverComponentRuntime: string
  clientComponentRuntime: string
  /** Page files with a build-time `__name`, threaded through nested routes. */
  pageComponentNames?: Map<string, string | undefined>
}

// A page that can only render in one environment is imported there and stubbed
// in the other, dropping its component from the bundle it can never be used in.
const PAGE_STUBS = {
  // Navigation to a `noScripts` route is a document load (see the guard in
  // `runtime/plugins/router.ts`); the stub only recovers the right document if
  // the route is somehow reached anyway.
  noScripts: {
    env: 'server',
    name: '_noScriptsPageStub',
    declaration: '\nconst _noScriptsPageStub = { mounted: () => window.location.reload(), render: () => null };',
  },
  // The server only ever emits the SPA shell for an `ssr: false` route.
  spaOnly: {
    env: 'client',
    name: '_spaOnlyPageStub',
    declaration: '\nconst _spaOnlyPageStub = { render: () => null };',
  },
} as const

interface PageComponentName {
  /** Expression resolving to the route name assigned as `__name`. */
  name: string
  /** Identifier of the statically imported page component, if the page is imported synchronously. */
  syncImport?: string
}

function normalizeComponent (page: NuxtPage, pageImport: string, routeName: string | undefined, islandKey: string | undefined, assignName?: PageComponentName): string {
  const withName = (component: string) => `Object.assign(${component}, { __name: ${assignName!.name} })`
  if (assignName?.syncImport) {
    return withName(assignName.syncImport)
  }
  // Server components already receive the name via createIslandPage(name)
  if (page.mode === 'server') {
    return `() => createIslandPage(${routeName}, ${islandKey})`
  }
  // Dropping the loader on the server keeps the page chunk out of that bundle;
  // `createClientPage` falls back to a placeholder without it.
  if (page.mode === 'client') {
    const component = `() => createClientPage(import.meta.client ? ${pageImport} : undefined)`
    return assignName ? `${component}.then((c) => ${withName('c')})` : component
  }
  return assignName ? `${pageImport}.then((m) => ${withName('m.default')})` : pageImport
}

/** The route records of `routes` with every field serialized, adding the imports they need to `metaImports`. */
export function normalizeRouteEntries (routes: NuxtPage[], metaImports: Set<string>, options: NormalizeRoutesOptions): NormalizedRouteEntry[] {
  const nuxt = useNuxt()
  const dynamicPageMeta = dynamicPageMetaCache(nuxt)
  const pageNames = options.pageComponentNames ?? getPageComponentNames(routes, nuxt)
  return routes.map((page): NormalizedRouteEntry => {
    const markedDynamic = getDynamicPageMeta(page, dynamicPageMeta)
    const metaFiltered: Record<string, any> = {}
    let skipMeta = true
    for (const key in page.meta || {}) {
      if (page.meta![key] !== undefined) {
        skipMeta = false
        metaFiltered[key] = page.meta![key]
      }
    }

    const skipAlias = toArray(page.alias).every(val => !val)

    const route: NormalizedRoute = {
      path: serializeRouteValue(page.path),
      props: serializeRouteValue(page.props),
      name: serializeRouteValue(page.name),
      meta: serializeRouteValue(metaFiltered, skipMeta),
      alias: serializeRouteValue(toArray(page.alias), skipAlias),
      redirect: serializeRouteValue(page.redirect),
    }

    for (const key of [...defaultExtractionKeys, 'meta'] satisfies NormalizedRouteKeys) {
      if (route[key] === undefined) {
        delete route[key]
      }
    }

    const children = page.children?.length
      ? normalizeRouteEntries(page.children, metaImports, { ...options, pageComponentNames: pageNames })
      : undefined

    // Without a file, we can't use `definePageMeta` to extract route-level meta from the file
    if (!page.file) {
      return { page, route, children, dynamic: markedDynamic }
    }

    const file = normalize(page.file)
    const relativeFile = relative(nuxt.options.rootDir, file)
    const pageImportName = genSafeVariableName(filename(file) + hash(relativeFile).replace(/-/g, '_'))
    const metaImportName = pageImportName + 'Meta'
    const metaImport = genImport(`${file}?macro=true`, [{ name: 'default', as: metaImportName }])

    const restriction = options.restrictedPages?.get(page)
    const stub = restriction ? PAGE_STUBS[restriction] : undefined
    if (stub) {
      metaImports.add(stub.declaration)
    }
    const restrictToEnvironment = (loader: string) => stub
      ? `import.meta.${stub.env} ? ${loader} : () => Promise.resolve(${stub.name})`
      : loader

    // A statically imported page would be linked into the bundle it is being
    // dropped from even when its component is never referenced there, so
    // environment-restricted pages fall back to a droppable dynamic import
    if (page._sync && !stub) {
      metaImports.add(genImport(file, [{ name: 'default', as: pageImportName }]))
    }

    const isSyncImport = page._sync && page.mode !== 'client' && !stub
    const pageImport = isSyncImport ? pageImportName : genDynamicImport(file)
    // Mirror whatever the route's own `name` resolves to below, so that a name extracted at
    // build time does not pull in the macro module purely to set `__name`. That import is the
    // only static import in the route table, so keeping it costs one browser request per page
    // before the router can be created.
    const metaRouteName = options?.overrideMeta && !markedDynamic.has('name')
      ? route.name ?? `${metaImportName}?.name`
      : `${metaImportName}?.name ?? ${route.name}`

    // we use this to validate that a server page is rendering the correct url
    const islandKey = page.mode === 'server'
      ? JSON.stringify(getPageIslandKey(nuxt.options.rootDir, file))
      : undefined

    // A page whose name is known at build time already carries it in its own chunk, so the
    // route table can import it without mutating it here.
    const assignName = nuxt.options.experimental.normalizePageNames && pageNames.get(file) === undefined
      ? { name: metaRouteName, syncImport: isSyncImport ? pageImportName : undefined }
      : undefined
    const component = restrictToEnvironment(normalizeComponent(page, pageImport, route.name, islandKey, assignName))

    // Named views from the `name@view.vue` filename convention. The scanner
    // emits `components: { default: <file>, <view>: <file> }`.
    // https://router.vuejs.org/guide/essentials/named-views.html
    let componentsObject: string | undefined
    if (page.components) {
      const viewEntries: string[] = []
      for (const viewName in page.components) {
        if (viewName === 'default') { continue }
        const viewFile = normalize(page.components[viewName]!)
        viewEntries.push(`${JSON.stringify(viewName)}: ${restrictToEnvironment(genDynamicImport(viewFile))}`)
      }
      if (viewEntries.length > 0) {
        componentsObject = `{ default: ${component}, ${viewEntries.join(', ')} }`
      }
    }

    const metaRoute: NormalizedRoute = {
      name: metaRouteName,
      path: `${metaImportName}?.path ?? ${route.path}`,
      props: `${metaImportName}?.props ?? ${route.props ?? false}`,
      meta: `${metaImportName} || {}`,
      alias: `${metaImportName}?.alias || []`,
      redirect: `${metaImportName}?.redirect`,
      component,
    }
    if (componentsObject) {
      metaRoute.components = componentsObject
    }

    if (page.mode === 'server') {
      metaImports.add(`
let _createIslandPage
async function createIslandPage (name, islandKey) {
  _createIslandPage ||= await import(${JSON.stringify(options?.serverComponentRuntime)}).then(r => r.createIslandPage)
  return _createIslandPage(name, islandKey)
};`)
    } else if (page.mode === 'client') {
      metaImports.add(`
let _createClientPage
async function createClientPage(loader) {
  _createClientPage ||= await import(${JSON.stringify(options?.clientComponentRuntime)}).then(r => r.createClientPage)
  return _createClientPage(loader);
}`)
    }

    if (route.meta) {
      metaRoute.meta = `{ ...(${metaImportName} || {}), ...${route.meta} }`
    }

    if (options?.overrideMeta) {
      // skip and retain fallback if marked dynamic
      // set to extracted value or fallback if none extracted
      for (const key of ['name', 'path'] satisfies NormalizedRouteKeys) {
        if (markedDynamic.has(key)) { continue }
        metaRoute[key] = route[key] ?? `${metaImportName}?.${key}`
      }

      // set to extracted value or delete if none extracted
      for (const key of ['meta', 'alias', 'redirect', 'props'] satisfies NormalizedRouteKeys) {
        if (markedDynamic.has(key)) { continue }

        if (route[key] == null) {
          delete metaRoute[key]
          continue
        }

        metaRoute[key] = route[key]
      }
    } else {
      if (route.alias != null) {
        metaRoute.alias = `${route.alias}.concat(${metaImportName}?.alias || [])`
      }

      if (route.redirect != null) {
        metaRoute.redirect = route.redirect
      }
    }

    // Nested routes reference their own macro modules, so they are excluded here.
    if (Object.values(metaRoute).some(field => field?.includes(metaImportName))) {
      metaImports.add(metaImport)
    }

    return { page, route: metaRoute, children, dynamic: markedDynamic }
  })
}

const OPTIONAL_PARAM_RE = /^\/?:.*(?:\?|\(\.\*\)\*)$/
// a required catch-all matches an empty value at the root: `/` for `/:slug(.*)`
const ROOT_CATCH_ALL_RE = /^\/:\w+\(\.\*\)$/

/** The paths of the pages without params, which can be prerendered without knowing any param. */
export function collectStaticPagePaths (pages: NuxtPage[], currentPath = '/', paths = new Set<string>()): Set<string> {
  for (const page of pages) {
    // Skip internal stub routes (redirects, test routes) from prerendering
    if (page._sync) { continue }

    // Add root of optional dynamic paths and catchalls
    if ((OPTIONAL_PARAM_RE.test(page.path) || (currentPath === '/' && ROOT_CATCH_ALL_RE.test(page.path))) && !page.children?.length) {
      paths.add(currentPath)
    }

    // Skip dynamic paths
    if (page.path.includes(':')) { continue }

    const route = joinURL(currentPath, page.path)
    paths.add(route)

    if (page.children) {
      collectStaticPagePaths(page.children, route, paths)
    }
  }
  return paths
}

export function resolveRoutePaths (page: NuxtPage, parent = '/'): string[] {
  return [
    joinURL(parent, page.path),
    ...page.children?.flatMap(child => resolveRoutePaths(child, joinURL(parent, page.path))) || [],
  ]
}
