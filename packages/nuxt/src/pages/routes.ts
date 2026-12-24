import { comparePathScore, compileHashMatcher, compileQueryMatcher, compileStringPathMatcher, compileTreeNodeMatcher, generateParamParserDeclarations } from 'vue-router/unplugin'
import type { CompiledPathMatcher, ParamParserRegistry } from 'vue-router/unplugin'
import { genImport, genObjectFromRawEntries } from 'knitwork'
import { withTrailingSlash } from 'ufo'
import type { NuxtPage } from 'nuxt/schema'
import { toArray } from '../utils.ts'
import { collectStaticPagePaths, getPageSource, isParentOnlyPage, normalizeRouteEntries, pageSourcesCache } from './utils.ts'
import type { NormalizeRoutesOptions, NormalizedRouteEntry } from './utils.ts'

export type TrailingSlash = 'always' | 'never' | 'ignore'

export interface RoutesOptions extends NormalizeRoutesOptions {
  /** Whether paths are matched case-sensitively. */
  caseSensitive: boolean
  /** How paths match a trailing slash. Catch-all routes always ignore it. */
  trailingSlash: TrailingSlash
  /** `'dynamic'` creates a resolver for each app that accepts routes at runtime. */
  resolver?: 'fixed' | 'dynamic'
  /** The custom param parsers, e.g. `date` for `[when=date].vue`. */
  paramParsers?: ParamParserRegistry
  /** Called for a page whose `definePageMeta` sets `path` or `alias` with a value unknown at build time. */
  onRuntimePath?: (page: NuxtPage, keys: string[]) => void
}

/** A record of the resolver: a page at one of its full paths (the page path or an alias). */
interface FlatRecord {
  entry: NormalizedRouteEntry
  path: string
  parent?: FlatRecord
  aliasOf?: FlatRecord
  children?: FlatRecord[]
  isMatchable?: boolean
  /** An index child matches the path of the record. */
  isCovered?: boolean
}

/**
 * Compiles the page routes for `createFixedResolver()` or `createDynamicResolver()` from
 * `vue-router/experimental`, with the path matchers and ranking of `vue-router/unplugin`.
 */
export function genRoutes (pages: NuxtPage[], imports: Set<string>, options: RoutesOptions): string {
  const entries = normalizeRouteEntries(pages, imports, options)
  const reported = new Set<NormalizedRouteEntry>()
  const matchable: FlatRecord[] = []
  flattenEntries(entries, undefined, undefined, matchable, (entry) => {
    const runtimeKeys = ['path', 'alias'].filter(key => entry.dynamic.has(key))
    if (runtimeKeys.length && !reported.has(entry)) {
      reported.add(entry)
      options.onRuntimePath?.(entry.page, runtimeKeys)
    }
  })

  const pageSources = pageSourcesCache()
  const compiled = new Map<string, CompiledPathMatcher & { id: string }>()
  const compile = ({ path, entry }: FlatRecord) => {
    const node = getPageSource(entry.page.file, pageSources)?.node
    const fromFile = node?.fullPath === path && !!node.options.caseSensitive === !!options.caseSensitive && (node.options.trailingSlash ?? 'never') === (options.trailingSlash ?? 'never')
    // the string syntax has no param parsers, so a path that is not in the file name takes them from there
    const parsersFrom = node?.pathParams.some(param => param.parser) ? node : undefined
    const key = fromFile ? `\0${path}` : parsersFrom ? `${path}\0${parsersFrom.fullPath}` : path
    let matcher = compiled.get(key)
    if (!matcher) {
      matcher = { ...(fromFile ? compileTreeNodeMatcher(node!, { paramParsers: options.paramParsers }) : compileStringPathMatcher(path, { ...options, parsersFrom })), id: `p${compiled.size}` }
      compiled.set(key, matcher)
    }
    return matcher
  }
  // like the resolver vue-router generates for file-based routes; the sort is stable, so an index
  // child, emitted before its parent, matches first
  const depth = (path: string) => path.split('/').filter(Boolean).length
  const ranked = matchable
    .map(record => ({ record, score: compile(record).score, depth: depth(record.path) }))
    .sort((a, b) => comparePathScore(a.score, b.score) || b.depth - a.depth)
    .map(({ record }) => record)

  const code: string[] = []
  const matcherImports = new Set<string>()
  const usedParamParsers = new Set<string>()
  const emitted = new Set<CompiledPathMatcher>()
  const pathId = (record: FlatRecord) => {
    const matcher = compile(record)
    if (!emitted.has(matcher)) {
      emitted.add(matcher)
      matcher.imports.forEach(name => matcherImports.add(name))
      matcher.paramParsers.forEach(name => usedParamParsers.add(name))
      code.push(`const ${matcher.id} = ${matcher.code}`)
    }
    return matcher.id
  }

  const records = new Map<FlatRecord, string>()
  const recordId = (record: FlatRecord): string => {
    let id = records.get(record)
    if (id) { return id }
    const parent = record.parent && recordId(record.parent)
    const aliasOf = record.aliasOf && recordId(record.aliasOf)
    id = `r${records.size}`
    records.set(record, id)
    const path = pathId(record)
    const queryHashFields: [string, string][] = []
    const node = getPageSource(record.entry.page.file, pageSources)?.node
    if (node) {
      const query = compileQueryMatcher(node, { paramParsers: options.paramParsers })
      if (query) {
        query.imports.forEach(name => matcherImports.add(name))
        query.paramParsers.forEach(name => usedParamParsers.add(name))
        queryHashFields.push(['query', query.code])
      }
      const hash = compileHashMatcher(node, { paramParsers: options.paramParsers })
      if (hash) {
        hash.imports.forEach(name => matcherImports.add(name))
        hash.paramParsers.forEach(name => usedParamParsers.add(name))
        queryHashFields.push(['hash', hash.code])
      }
    }
    const fields = aliasOf
      // an alias shares everything but its path and position in the tree with the original
      ? `{ ...${aliasOf}, path: ${path}, parent: ${parent ?? 'undefined'}, aliasOf: ${aliasOf} }`
      : genObjectFromRawEntries([...genRecordFields(record), ...queryHashFields, ['path', path], ...parent ? [['parent', parent] as [string, string]] : []])
    code.push(`const ${id} = normalizeRouteRecord(${fields})`)
    return id
  }

  const rankedIds = ranked.map(recordId)
  const paramParsers = generateParamParserDeclarations(options.paramParsers ?? new Map(), usedParamParsers)

  const prerenderPaths = [...collectStaticPagePaths(pages)]
  const dynamic = options.resolver === 'dynamic'
  return [
    genImport('vue-router/experimental', [dynamic ? 'createDynamicResolver' : 'createFixedResolver', 'normalizeRouteRecord', ...matcherImports]),
    ...imports,
    ...paramParsers.imports.map(({ from, name, as }) => genImport(from, [{ name, as }])),
    paramParsers.code,
    ...code,
    `export const records = [${rankedIds.join(', ')}]`,
    ...dynamic
      // routes added at runtime must not leak into other requests
      ? [`export const createResolver = () => createDynamicResolver(records, ${JSON.stringify({ caseSensitive: options.caseSensitive, trailingSlash: options.trailingSlash })})`]
      : ['const resolver = createFixedResolver(records)', 'export const createResolver = () => resolver'],
    `export const prerenderPaths = ${JSON.stringify(options.trailingSlash === 'always' ? prerenderPaths.map(path => withTrailingSlash(path)) : prerenderPaths)}`,
    `export const pagePaths = ${JSON.stringify([...new Set(ranked.map(record => record.path).filter(path => !path.includes('(.*)')))])}`,
    ROUTES_HMR_CODE,
  ].join('\n')
}

/**
 * Expands the entries into a record per full path, as the classic `addRoute()` did: an alias of a
 * parent gets a copy of each child, aliased to the original child. Matchable records are pushed
 * after their children.
 */
function flattenEntries (entries: NormalizedRouteEntry[], parent: FlatRecord | undefined, originals: FlatRecord[] | undefined, matchable: FlatRecord[], visit: (entry: NormalizedRouteEntry) => void): FlatRecord[] {
  return entries.map((entry, i) => {
    visit(entry)
    const { page, route } = entry
    const hasView = !!(route.component || route.components) || route.redirect !== undefined
    const isRoute = !!page.name || (hasView && !isParentOnlyPage(page))
    const original = originals?.[i]
    let main: FlatRecord | undefined
    for (const path of [page.path, ...toArray(page.alias).filter(Boolean) as string[]]) {
      const record: FlatRecord = { entry, path: path[0] === '/' ? path : joinPath(parent?.path ?? '/', path), parent, aliasOf: original ?? main }
      main ??= record
      if (entry.children) {
        record.children = flattenEntries(entry.children, record, original ? original.children : record === main ? undefined : main.children, matchable, visit)
      }
      record.isCovered = record.children?.some(child => child.path === record.path && (child.isMatchable || child.isCovered))
      // vue-router does not match a record without a name, and an index child owns the name of its parent
      record.isMatchable = isRoute && (!!page.name || !record.isCovered)
      if (record.isMatchable) { matchable.push(record) }
    }
    return main!
  })
}

function joinPath (parentPath: string, path: string): string {
  return parentPath + (path && (parentPath.endsWith('/') ? '' : '/') + path)
}

function genRecordFields ({ entry, path, isMatchable }: FlatRecord): [string, string][] {
  const { page, route } = entry
  const fields: [string, string][] = []
  if (page.name) {
    fields.push(['name', route.name!])
  } else if (isMatchable) {
    // the resolver finds records by name
    fields.push(['name', `${route.name ? `${route.name} ?? ` : ''}Symbol(${JSON.stringify(path)})`])
  }
  if (route.meta !== undefined) { fields.push(['meta', route.meta]) }
  if (route.redirect !== undefined) { fields.push(['redirect', route.redirect]) }
  if (route.components) {
    fields.push(['components', route.components])
    // `props` can have a value for each view, otherwise it is for the view of the page file
    if (route.props !== undefined) { fields.push(['props', page.props && typeof page.props === 'object' ? route.props : `{ default: ${route.props} }`]) }
  } else if (route.component) {
    fields.push(['components', `{ default: ${route.component} }`])
    if (route.props !== undefined) { fields.push(['props', `{ default: ${route.props} }`]) }
  }
  return fields
}

const ROUTES_HMR_CODE = /* js */`
if (import.meta.hot) {
  import.meta.hot.accept((mod) => {
    // the new module has a syntax error
    if (!mod) { return }
    const router = import.meta.hot.data.router
    if (!router?._hmrReplaceResolver) {
      import.meta.hot.invalidate('[nuxt] Cannot replace routes because there is no active router. Reloading.')
      return
    }
    const resolver = mod.createResolver()
    if (resolver.addRoute) {
      // keep the routes added at runtime
      const generated = new Set(records)
      for (const record of router.options.resolver.getRoutes()) {
        if (generated.has(record)) { continue }
        for (const key of ['parent', 'aliasOf']) {
          if (generated.has(record[key])) { record[key] = resolver.getRoute(record[key].name) || record[key] }
        }
        resolver.addRoute(record)
      }
    }
    router._hmrReplaceResolver(resolver)
    router.options.resolver = resolver
    const route = router.currentRoute.value
    const newRoute = router.resolve(route.fullPath)
    const locationKey = ({ name, params, matched }) => JSON.stringify([name, params, matched.map(record => record.name)], (_, value) =>
      typeof value === 'symbol' || typeof value === 'bigint' ? typeof value + String(value) : value)
    if (locationKey(route) !== locationKey(newRoute)) {
      router.replace({ path: route.path, query: route.query, hash: route.hash, force: true }).catch(() => {})
      return
    }
    // a navigation would mount the page again and lose its state
    for (const key of Object.keys(route.meta)) {
      delete route.meta[key]
    }
    Object.assign(route.meta, newRoute.meta)
  })
}

export function handleHotUpdate (router) {
  if (import.meta.hot) {
    (import.meta.hot.data ||= {}).router = router
  }
}
`
