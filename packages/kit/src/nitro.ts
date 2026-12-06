import { normalize } from 'pathe'
import type { DevServerHandler, DevServerHandlerInput, NitroInstance, Nuxt, NuxtHooks, NuxtImport, RendererPluginEntry, RendererPluginInput, ServerApi, ServerApiVariants, ServerHandler, ServerHandlerInput, ServerHandlerMethod, ServerPlugin, ServerPluginInput, ServerRouteInfo, ServerRouteMetadata } from '@nuxt/schema'

import { tryUseNuxt, useNuxt } from './context.ts'
import { getNitroVersion } from './compatibility.ts'
import { getServerBuilderMeta } from './internal/server-builder.ts'
import { toArray } from './utils.ts'
import { kitDiagnostics } from './diagnostics/kit-api.ts'
import { ALL_SERVER_ROUTE_METHODS, BUILTIN_SERVER_ROUTE_METADATA_FIELDS, routeSegmentKeys, serverRouteSegmentKey } from './internal/server-routes.ts'

const SERVER_APIS = new Set<ServerApi>(['nitro2', 'nitro3', 'nuxt'])
// `nuxt/server` has no plugin surface, so a startup plugin is written against a nitro major
const NITRO_APIS = new Set<ServerApi>(['nitro2', 'nitro3'])
const NITRO_SERVER_BUILDER_RE = /(?:^|[\\/])(?:@nuxt\/)?nitro(?:pack)?-server(?:$|[\\/.])/

/**
 * The server APIs the configured `server.builder` runs, most preferred first, or
 * `undefined` when nothing identifies it. Read from the server builder's `meta`, or on a host
 * that does not load it before modules run, from the Nitro version of the default builder.
 * @internal
 */
export function getHostServerApis (nuxt: Nuxt = useNuxt()): ServerApi[] | undefined {
  const meta = getServerBuilderMeta(nuxt)
  if (meta) {
    return [...meta.serverApis]
  }
  const builder = (nuxt.options as { server?: { builder?: unknown } }).server?.builder
  if (builder !== undefined && !(typeof builder === 'string' && NITRO_SERVER_BUILDER_RE.test(builder))) {
    return ['nuxt']
  }
  switch (getNitroVersion(nuxt)) {
    case 3: return ['nitro3', 'nuxt', 'nitro2']
    case 2: return ['nitro2', 'nuxt']
    default: return undefined
  }
}

/**
 * Returns the variant the configured server prefers, or `undefined` (with a warning)
 * when it runs none of them.
 *
 * @example
 * ```ts
 * const server = resolveServerVariant({
 *   nuxt: resolver.resolve('./runtime/server'),
 *   nitro2: resolver.resolve('./runtime/server.legacy'),
 * })
 * ```
 */
export function resolveServerVariant<T> (variants: Partial<Record<ServerApi, T>>): T | undefined {
  return resolveVariant<T, ServerApi>('resolveServerVariant', variants, value => value, SERVER_APIS)?.value
}

/** An unidentifiable host is, in practice, an older Nuxt on nitro v2. */
const UNIDENTIFIED_HOST_APIS: ServerApi[] = ['nitro2', 'nuxt', 'nitro3']

/**
 * The server API a registration was resolved for, and the variants the host does not run.
 *
 * Symbol-keyed and non-enumerable, so that an entry is exactly what a server builder
 * expects to find in `serverHandlers`, including one that hands it straight to nitro.
 * @internal
 */
export const kServerApi = Symbol.for('nuxt.serverApi')
/** @internal */
export const kUnusedVariants = Symbol.for('nuxt.serverApiUnused')

interface ResolvedVariant<T> {
  value: T
  api?: ServerApi
  unused: T[]
}

/**
 * The variant of a registration this host runs, or `undefined` when it runs none of them.
 *
 * Resolved here rather than by the server builder, because kit is installed against hosts
 * whose builder knows nothing about variants.
 */
function resolveVariant<T, Api extends ServerApi> (api: string, variants: ServerApiVariants<T, Api>, normalizeValue: (value: T) => T, accepted: Set<ServerApi>, hostApis: ServerApi[] = getHostServerApis() ?? UNIDENTIFIED_HOST_APIS): ResolvedVariant<T> | undefined {
  const host = hostApis.filter(candidate => accepted.has(candidate))

  if (host.length === 0) {
    kitDiagnostics.NUXT_B8024({ api, declared: '', host: (getHostServerApis() ?? []).join('`, `') })
    return
  }

  if (variants === null || typeof variants !== 'object') {
    return { value: normalizeValue(variants as T), unused: [] }
  }

  const declared = new Map<ServerApi, T>()
  for (const key in variants) {
    if (!accepted.has(key as ServerApi)) {
      throw kitDiagnostics.NUXT_B8025({ api, value: key, accepted: [...accepted].join('`, `') }, { method: 'error' })
    }
    declared.set(key as ServerApi, normalizeValue((variants as Record<string, T>)[key]!))
  }

  const picked = host.find(candidate => declared.has(candidate))
  if (picked === undefined) {
    kitDiagnostics.NUXT_B8024({ api, declared: [...declared.keys()].join('`, `'), host: host.join('`, `') })
    return
  }

  const value = declared.get(picked)!
  declared.delete(picked)
  return { value, api: picked, unused: [...declared.values()] }
}

function withVariantMeta<T extends object, V> (entry: T, resolved: ResolvedVariant<V>): T {
  if (resolved.api !== undefined) {
    Object.defineProperty(entry, kServerApi, { value: resolved.api, configurable: true })
  }
  if (resolved.unused.length > 0) {
    Object.defineProperty(entry, kUnusedVariants, { value: resolved.unused, configurable: true })
  }
  return entry
}

const HANDLER_METHOD_RE = /\.(get|head|patch|post|put|delete|connect|options|trace|query)(\.\w+)*$/
const WILDCARD_SUFFIX_RE = /\/\*\*(?::\w+)?$/
const UNNAMED_WILDCARD_SUFFIX_RE = /\/\*\*$/

/**
 * h3 v1 routes with radix3, where `/fonts/**` matches every path below `/fonts` but not
 * `/fonts` itself; h3 v2 routes with rou3, where it matches both. A second registration on
 * the base path gives one wildcard route the same reach on either, and rou3 prefers the
 * static route, so the pair is unambiguous where both are registered.
 *
 * A named catch-all such as `/raw/**:slug` matches one or more segments on both routers, so
 * its base path is out of reach on either and it is not given a second registration.
 *
 * A handler already registered on the base path for the same method keeps it: a
 * method-specific handler there does not answer the other methods the wildcard covers.
 *
 * Not applied to middleware, which nitro v2 mounts with `app.use()` as a literal path prefix,
 * nor to `/**`, whose base would shadow the renderer on `/`.
 */
function addLegacyBaseRoute (nuxt: Nuxt, entry: ServerHandler, resolved: ResolvedVariant<string>): void {
  const route = entry.route
  if (!route || entry.middleware || getNitroVersion(nuxt) !== 2) {
    return
  }
  const base = route.replace(UNNAMED_WILDCARD_SUFFIX_RE, '')
  if (base === route || !base || base === '/') {
    return
  }
  const method = entry.method?.toUpperCase()
  const occupied = nuxt.options.serverHandlers.some(handler => handler.route === base && (!handler.method || handler.method.toUpperCase() === method))
  if (!occupied) {
    nuxt.options.serverHandlers.push(withVariantMeta({ ...entry, route: base }, resolved))
  }
}

const LITERAL_ROUTE_RE = /^[^:*]+$/

/**
 * Nitro v2 mounts dev handlers with `app.use()`, a literal prefix match that ignores method,
 * so a `/fonts/**` route needs a second registration on `/fonts` to reach anything.
 */
function addLegacyDevBaseRoute (nuxt: Nuxt, entry: DevServerHandler, resolved: ResolvedVariant<unknown>): void {
  const route = entry.route
  if (!route || getNitroVersion(nuxt) !== 2) {
    return
  }
  const base = route.replace(WILDCARD_SUFFIX_RE, '')
  if (base === route || !base || base === '/' || !LITERAL_ROUTE_RE.test(base)) {
    return
  }
  if (!nuxt.options.devServerHandlers.some(handler => handler.route === base)) {
    nuxt.options.devServerHandlers.push(withVariantMeta({ ...entry, route: base }, resolved))
  }
}

/**
 * Adds a server handler.
 *
 * `handler` is a path, or one path per server API for a module shipping an implementation
 * for each while it migrates: the host runs the one it prefers, and the registration is
 * skipped if it can run none of them.
 *
 * @example
 * ```ts
 * addServerHandler({
 *   route: '/api/test',
 *   handler: {
 *     nuxt: resolver.resolve('./runtime/test'),
 *     nitro2: resolver.resolve('./runtime/test.v2'),
 *   },
 * })
 * ```
 */
export function addServerHandler (handler: ServerHandlerInput): void {
  const nuxt = useNuxt()
  const resolved = resolveVariant('addServerHandler', handler.handler, normalize, SERVER_APIS)
  if (!resolved) {
    return
  }
  // retrieve method from handler file name
  const [, method = undefined] = resolved.value.match(HANDLER_METHOD_RE) || []
  const entry: ServerHandler = {
    // nitropack v2 writes the method into its route types as given, where requests are typed with lowercase methods
    method: (getNitroVersion(nuxt) === 2 ? method : method?.toUpperCase()) as ServerHandler['method'],
    ...handler,
    handler: resolved.value,
  }
  nuxt.options.serverHandlers.push(withVariantMeta(entry, resolved))
  addLegacyBaseRoute(nuxt, entry, resolved)
}

/**
 * Adds a server handler for development only.
 *
 * Variants per server API are resolved as for {@link addServerHandler}.
 */
export function addDevServerHandler (handler: DevServerHandlerInput): void {
  const nuxt = useNuxt()
  const resolved = resolveVariant('addDevServerHandler', handler.handler, value => value, SERVER_APIS)
  if (!resolved) {
    return
  }
  const entry: DevServerHandler = { ...handler, handler: resolved.value }
  nuxt.options.devServerHandlers.push(withVariantMeta(entry, resolved))
  addLegacyDevBaseRoute(nuxt, entry, resolved)
}

/**
 * Adds a nitro plugin, which runs once when the server starts.
 *
 * `plugin` is a path, or one path per nitro major, resolved as for
 * {@link addServerHandler}. A plugin that only registers render hooks is portable as a
 * renderer plugin: see {@link addRendererPlugin}.
 */
export function addNitroPlugin (plugin: ServerPluginInput): void {
  const resolved = resolveVariant('addNitroPlugin', plugin, normalize, NITRO_APIS)
  if (resolved) {
    registerNitroPlugin(useNuxt(), resolved)
  }
}

function registerNitroPlugin (nuxt: Nuxt, resolved: ResolvedVariant<string>): void {
  // a host without `_serverPlugins` is nitro v2, where the metadata has no reader
  const plugins = nuxt.options._serverPlugins as ServerPlugin[] | undefined
  if (Array.isArray(plugins)) {
    plugins.push({ plugin: resolved.value, compatibility: resolved.api, unused: resolved.unused })
    return
  }
  nuxt.options.nitro.plugins ||= []
  if (!nuxt.options.nitro.plugins.includes(resolved.value)) {
    nuxt.options.nitro.plugins.push(resolved.value)
  }
}

/** @deprecated Use {@link addNitroPlugin}: a startup plugin is nitro's, not a portable server API. */
export function addServerPlugin (plugin: ServerPluginInput): void {
  addNitroPlugin(plugin)
}

/**
 * Adds a renderer plugin, which every SSR renderer calls once, before it renders, with the
 * hooks it calls while rendering. It runs under any server builder, and in whatever
 * runtime the server renders in.
 *
 * The plugin default-exports a function taking `{ hooks }`. On a host that does not run
 * renderer plugins, the same file is registered as a nitro plugin instead, which nitro
 * calls with its app, whose `hooks` are the ones the renderer calls. Pass `nitro2` or
 * `nitro3` variants to register a different nitro plugin there.
 *
 * @example
 * ```ts
 * addRendererPlugin(resolver.resolve('./runtime/server/renderer'))
 * ```
 *
 * ```ts
 * // runtime/server/renderer.ts
 * import type { RendererPlugin } from 'nuxt/server'
 *
 * export default (({ hooks }) => {
 *   hooks.hook('render:html', (html) => {
 *     html.head.push('<meta name="my-module">')
 *   })
 * }) satisfies RendererPlugin
 * ```
 */
export function addRendererPlugin (plugin: RendererPluginInput): void {
  const nuxt = useNuxt()
  const variants = typeof plugin === 'string' ? { nuxt: plugin } : plugin
  const hostApis = getHostServerApis(nuxt) ?? UNIDENTIFIED_HOST_APIS
  // a host without `_rendererPlugins` predates them, and runs the `nuxt` variant as a nitro plugin
  const rendererPlugins = nuxt.options._rendererPlugins as RendererPluginEntry[] | undefined
  const supported = Array.isArray(rendererPlugins)
  const host: ServerApi[] = supported
    ? ['nuxt', ...hostApis.filter(api => api !== 'nuxt')]
    : hostApis.some(api => NITRO_APIS.has(api)) ? hostApis : []

  const resolved = resolveVariant('addRendererPlugin', variants, normalize, SERVER_APIS, host)
  if (!resolved) {
    return
  }
  if (supported && resolved.api === 'nuxt') {
    if (!rendererPlugins.some(entry => entry.plugin === resolved.value)) {
      rendererPlugins.push({ plugin: resolved.value, unused: resolved.unused })
    }
    return
  }
  registerNitroPlugin(nuxt, resolved)
}

/**
 * Adds routes to be prerendered
 */
export function addPrerenderRoutes (routes: string | string[]): void {
  const nuxt = useNuxt()

  routes = toArray(routes).filter(Boolean)
  if (!routes.length) {
    return
  }
  nuxt.hook('prerender:routes', (ctx) => {
    for (const route of routes) {
      ctx.routes.add(route)
    }
  })
}

/**
 * Access to the Nitro instance
 *
 * **Note:** You can call `useNitro()` only after `ready` hook.
 *
 * **Note:** Changes to the Nitro instance configuration are not applied.
 * @example
 *
 * ```ts
 * nuxt.hook('ready', () => {
 *   console.log(useNitro())
 * })
 * ```
 */
export function useNitro (): NitroInstance {
  const nitro = tryUseNitro()
  if (!nitro) {
    throw kitDiagnostics.NUXT_B8003({}, { method: 'error' })
  }
  return nitro
}

/**
 * Access to the Nitro instance, if there is one.
 *
 * Returns `undefined` before the `ready` hook has run, and for the lifetime of the
 * build when the configured `server.builder` is not backed by Nitro (such as the
 * static SPA builder). Prefer this over {@link useNitro} for anything that should
 * still work without a server runtime.
 */
export function tryUseNitro (): NitroInstance | undefined {
  return (tryUseNuxt() as any)?._nitro
}

/** A server import whose `from` may be one module per server API. */
export type ServerImportInput = Omit<NuxtImport, 'from'> & { from: ServerApiVariants<string> }

/**
 * Add server imports to be auto-imported in the server program.
 */
export function addServerImports (imports: ServerImportInput | ServerImportInput[]): void {
  const nuxt = useNuxt()
  const _imports: NuxtImport[] = []
  for (const entry of toArray(imports)) {
    const resolved = resolveVariant('addServerImports', entry.from, value => value, SERVER_APIS)
    if (resolved) {
      _imports.push({ ...entry, from: resolved.value })
    }
  }
  if (_imports.length === 0) {
    return
  }
  nuxt.hook('nitro:config', (config) => {
    config.imports ||= {}
    config.imports.imports ||= []
    config.imports.imports.push(..._imports)
  })
}

/**
 * Add directories to be scanned for auto-imports in the server program.
 */
export function addServerImportsDir (dirs: string | string[], opts: { prepend?: boolean } = {}): void {
  const nuxt = useNuxt()
  const _dirs = toArray(dirs)
  if (_dirs.length === 0) {
    return
  }
  nuxt.hook('nitro:config', (config) => {
    config.imports ||= {}
    config.imports.dirs ||= []
    config.imports.dirs[opts.prepend ? 'unshift' : 'push'](..._dirs)
  })
}

/**
 * Add directories to be scanned by Nitro. It will check for subdirectories,
 * which will be registered just like the `~~/server` folder is.
 */
export function addServerScanDir (dirs: string | string[], opts: { prepend?: boolean } = {}): void {
  const nuxt = useNuxt()
  nuxt.hook('nitro:config', (config) => {
    config.scanDirs ||= []

    for (const dir of toArray(dirs)) {
      config.scanDirs[opts.prepend ? 'unshift' : 'push'](dir)
    }
  })
}

/** Input for attaching custom type metadata to an existing server route. */
export interface ServerRouteMetadataInput {
  /**
   * Route pattern matching an existing server route (for example `'/api/articles'` or `'/api/users/:id'`).
   */
  route: string
  /**
   * HTTP method to attach metadata to, or omitted to apply metadata to every existing handler on the route.
   */
  method?: ServerHandlerMethod | Lowercase<ServerHandlerMethod>
  /**
   * Custom metadata fields (registered via `@nuxt/schema`'s `ServerRouteMetadataExtensions`) mapped to
   * TypeScript type expressions emitted into the generated server route schema.
   */
  metadata: ServerRouteMetadata
  /**
   * Optional type-only import statements to emit in the generated server route schema when a route matches.
   */
  imports?: string[]
}

/** Register a callback to inspect resolved server routes or attach custom type metadata to them. */
export function extendServerRoutes (cb: NuxtHooks['server:routes:resolved']): void {
  useNuxt().hook('server:routes:resolved', cb)
}

function collectMetadataFields (metadata: ServerRouteMetadata): ServerRouteMetadata | undefined {
  const fields: Record<string, string> = {}
  let hasFields = false
  for (const [key, value] of Object.entries(metadata)) {
    if (!BUILTIN_SERVER_ROUTE_METADATA_FIELDS.has(key) && typeof value === 'string' && value) {
      fields[key] = value
      hasFields = true
    }
  }
  return hasFields ? fields : undefined
}

function resolveTargetMethods (route: ServerRouteInfo, method?: string): string[] {
  if (method) {
    const normalized = method.toLowerCase()
    const servesMethod = normalized in route.handlers || ALL_SERVER_ROUTE_METHODS in route.handlers
    return servesMethod ? [normalized] : []
  }
  const metadataMethods = ALL_SERVER_ROUTE_METHODS in route.handlers ? Object.keys(route.metadata ?? {}) : []
  return [...new Set([...Object.keys(route.handlers), ...metadataMethods])]
}

/**
 * Attach custom TypeScript metadata fields to server routes Nuxt has discovered (whether from Nitro's
 * handler scan, `addServerHandler`, or any integration contributing via `server:routes`).
 *
 * Unmatched routes or methods that no handler serves are skipped so non-existent endpoints are never added.
 */
export function addServerRouteMetadata (input: ServerRouteMetadataInput | ServerRouteMetadataInput[]): void {
  const nuxt = useNuxt()
  const entries = toArray(input)
  if (entries.length === 0) {
    return
  }

  nuxt.hook('server:routes:resolved', (routes, context) => {
    const byKey = new Map<string, ServerRouteInfo[]>()
    for (const route of routes) {
      const key = serverRouteSegmentKey(route.segments)
      const list = byKey.get(key) ?? []
      list.push(route)
      byKey.set(key, list)
    }

    for (const entry of entries) {
      if (!entry.route) { continue }
      const fields = collectMetadataFields(entry.metadata)
      if (!fields) { continue }

      let matched = false
      for (const key of routeSegmentKeys(entry.route)) {
        for (const route of byKey.get(key) ?? []) {
          for (const method of resolveTargetMethods(route, entry.method)) {
            route.metadata ||= {}
            route.metadata[method] = { ...route.metadata[method], ...fields }
            matched = true
          }
        }
      }

      if (matched && entry.imports?.length) {
        for (const statement of entry.imports) {
          if (statement && !context.imports.includes(statement)) {
            context.imports.push(statement)
          }
        }
      }
    }
  })
}
