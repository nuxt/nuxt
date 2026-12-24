import fs from 'node:fs'

import { normalize, relative } from 'pathe'
import { joinURL } from 'ufo'
import { getLayerDirectories, resolveFiles, resolvePath, tryUseNuxt, useNuxt } from '@nuxt/kit'
import { pageDiagnostics } from '@nuxt/kit/internal'
import { genDynamicImport, genImport, genSafeVariableName } from 'knitwork'
import { filename } from 'pathe/utils'
import { hash } from 'ohash'
import { defu } from 'defu'
import type { TreeNode } from 'vue-router/unplugin'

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
  /** Owner of the page sources. */
  nuxt?: Nuxt
  /** Name `users/[id].vue` `users-id` instead of the vue-router name `/users/[id]`. */
  legacyRouteNames?: boolean
}

/** Where the page of a file is in the route tree. */
export interface PageSource {
  node: TreeNode
  /** Path of the page when it was emitted. */
  path: string
  /** Route path of the file, relative to its pages directory and without the extension. */
  routePath: string
}

const pageSourcesCaches = new WeakMap<object, Map<string, PageSource>>()
const detachedPageSources = new Map<string, PageSource>()

/** The source of each page file. The file is the key because modules copy and replace the page objects. */
export function pageSourcesCache (nuxt: Nuxt | null | undefined = tryUseNuxt()): Map<string, PageSource> {
  if (!nuxt) { return detachedPageSources }
  let cache = pageSourcesCaches.get(nuxt)
  if (!cache) {
    cache = new Map()
    pageSourcesCaches.set(nuxt, cache)
  }
  return cache
}

export function getPageSource (file: string | undefined, cache = pageSourcesCache()): PageSource | undefined {
  return file ? cache.get(normalize(file)) : undefined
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

  if (!ctx) {
    // `vue-router` is not installed in an app without pages
    if (!inputFiles.length) { return augmentAndResolve([], new Set(), nuxt, originalPagePaths, report) }
    const { createPagesContext } = await import('./context.ts')
    ctx = createPagesContext(getPagesContextOptions(nuxt, pagesDirs))
  }
  ctx.rebuild(inputFiles)

  return augmentAndResolve(ctx.emit(report), ctx.trackedFiles, nuxt, originalPagePaths, report)
}

/** The options of the pages context of a Nuxt app. */
export function getPagesContextOptions (nuxt: Nuxt, roots: string[]): PagesContextOptions {
  return {
    nuxt,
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
  const nuxt = ctx.nuxt ?? tryUseNuxt()
  const dynamicPageMeta = dynamicPageMetaCache(nuxt)
  const pageSources = pageSourcesCache(nuxt)
  for (const route of routes) {
    if (route.file && !ctx.pagesToSkip?.has(route.file)) {
      const fileContent = vfs[route.file] ?? fs.readFileSync(ctx.fullyResolvedPaths?.has(route.file) ? route.file : await resolvePath(route.file), 'utf-8')
      const definePage = await getDefinePageInfo(fileContent, route.file)
      const routeMeta = getRouteMeta(fileContent, route.file, ctx.extraExtractionKeys, { extractSerializable: ctx.extractSerializable }, definePage)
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

      if (!ctx.augmentedPages.has(route.file)) {
        // vue-router drops the param parsers of the file name when the page sets its own path
        getPageSource(route.file, pageSources)?.node.setCustomRouteBlock(route.file, {
          ...(definePage?.name === false && { name: false }),
          ...(routeMeta.path !== undefined && { path: routeMeta.path }),
          ...(definePage?.params && { params: definePage.params }),
          ...(definePage?.props !== undefined && { props: definePage.props }),
        })
      }

      if (routeMeta.path !== undefined && routeMeta.path !== route.path) {
        ctx.originalPagePaths?.set(route, route.path)
      }

      Object.assign(route, routeMeta)
      if (definePage?.name === false) { route.name = undefined }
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
      ? route.name
      : `${metaImportName}?.name ?? ${route.name}`

    // we use this to validate that a server page is rendering the correct url
    const islandKey = page.mode === 'server'
      ? JSON.stringify(getPageIslandKey(nuxt.options.rootDir, file))
      : undefined

    // A page whose name is known at build time already carries it in its own chunk, so the
    // route table can import it without mutating it here.
    const assignName = metaRouteName && nuxt.options.experimental.normalizePageNames && pageNames.get(file) === undefined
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
      ...metaRouteName && { name: metaRouteName },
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
      if (!markedDynamic.has('path')) { metaRoute.path = route.path }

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

/** Whether a page only renders its children, like `_parent.vue` and `definePage({ name: false })`. */
export function isParentOnlyPage (page: NuxtPage, pageSources = pageSourcesCache()): boolean {
  return !page.name && getPageSource(page.file, pageSources)?.node.name === false
}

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
    if (!isParentOnlyPage(page)) { paths.add(route) }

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
