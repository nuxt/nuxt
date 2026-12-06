import { ALL_SERVER_ROUTE_METHODS, BUILTIN_SERVER_ROUTE_METADATA_FIELDS, resolveTypeImportSpecifier, serverRouteSegmentKey } from '@nuxt/kit/internal'
import { compileRoutes } from 'fetchdts/compiler'
import type { Route } from 'fetchdts/compiler'
import type { Nuxt, NuxtPage, ServerRequestTypes, ServerRouteHandler, ServerRouteInfo, ServerRouteMetadata, ServerRouteMetadataExtensions, ServerRouteSegment } from 'nuxt/schema'

declare module 'fetchdts/compiler' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface RouteMetadataExtension extends ServerRouteMetadataExtensions {}
}

export type { ServerRouteInfo }

/** The key used for handlers that answer every method, rather than one in particular. */
export const ALL_METHODS = ALL_SERVER_ROUTE_METHODS

function mergeRouteMetadata (target: Record<string, ServerRouteMetadata>, method: string, metadata?: ServerRouteMetadata): void {
  if (!metadata) { return }
  for (const [field, type] of Object.entries(metadata)) {
    if (!BUILTIN_SERVER_ROUTE_METADATA_FIELDS.has(field) && typeof type === 'string' && type) {
      const entry = (target[method] ||= {}) as Record<string, string>
      entry[field] = type
    }
  }
}

/**
 * Groups route handlers by the pattern they match and the method they answer, dropping the ones
 * that do not describe a fetchable route, so that a template can emit one entry per route.
 *
 * Middleware is dropped because it does not serve a route of its own, and handlers without
 * segments or a file are dropped because there is nothing to emit for them. Routes and methods
 * are sorted so that regenerating types for an unchanged project produces an unchanged file.
 */
export function collectServerRoutes (handlers: ServerRouteHandler[]): ServerRouteInfo[] {
  const routes = new Map<string, ServerRouteInfo>()

  for (const handler of handlers) {
    if (handler.middleware || !handler.segments?.length || !handler.handler) { continue }

    const key = serverRouteSegmentKey(handler.segments)
    const info = routes.get(key) ?? { segments: handler.segments, routes: [], handlers: {} }

    if (handler.route && !info.routes.includes(handler.route)) {
      info.routes.push(handler.route)
    }

    const method = handler.method ? handler.method.toLowerCase() : ALL_METHODS
    const files = info.handlers[method] ??= []
    if (!files.includes(handler.handler)) {
      files.push(handler.handler)
    }

    if (handler.metadata) {
      info.metadata ||= {}
      mergeRouteMetadata(info.metadata, method, handler.metadata)
    }

    routes.set(key, info)
  }

  return [...routes.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, info]) => {
      const metadata = info.metadata && Object.keys(info.metadata).length > 0
        ? Object.fromEntries(Object.entries(info.metadata).sort(([a], [b]) => a.localeCompare(b)))
        : undefined
      return {
        segments: info.segments,
        routes: [...info.routes].sort(),
        handlers: Object.fromEntries(Object.entries(info.handlers).sort(([a], [b]) => a.localeCompare(b))),
        ...metadata ? { metadata } : {},
      }
    })
}

/** A reference to the handler's own type, which its request and response types are read from. */
function handlerType (handlerFile: string, typesDir: string) {
  return `typeof import(${JSON.stringify(resolveTypeImportSpecifier(handlerFile, typesDir))}).default`
}

/** The type of a handler's resolved response, as the client receives it. */
function responseType (handlerFile: string, typesDir: string, requestTypes?: ServerRequestTypes) {
  const handler = handlerType(handlerFile, typesDir)
  return requestTypes?.response ? `Serialize<${requestTypes.response}<${handler}>>` : `Serialize<Awaited<ReturnType<${handler}>>>`
}

function methodKey (method: string) {
  return method === ALL_METHODS ? 'ALL' : method.toUpperCase()
}

type RouteMetadataEntry = NonNullable<NonNullable<Route['metadata']>[keyof NonNullable<Route['metadata']>]>

function appendCustomMetadata (entry: RouteMetadataEntry, custom?: ServerRouteMetadata): void {
  if (!custom) { return }
  const target = entry as Record<string, string>
  for (const [field, type] of Object.entries(custom)) {
    if (!BUILTIN_SERVER_ROUTE_METADATA_FIELDS.has(field) && typeof type === 'string' && type) {
      target[`${field}Type`] = type
    }
  }
}

/**
 * Turns collected routes into the input `compileRoutes` takes.
 *
 * The segments are passed through as the builder reported them: the compiler splits a static
 * segment spanning several path segments into one key each, resolves a request whose segment is
 * only known at runtime to the union of the static siblings it could have matched, and matches a
 * catch-all against its own prefix. None of that is Nuxt's to compute.
 */
export function buildServerRoutes (routes: ServerRouteInfo[], typesDir: string, requestTypes?: ServerRequestTypes): Route[] {
  return routes.map((route) => {
    const metadata: Route['metadata'] = {}
    const methods = [...new Set([...Object.keys(route.handlers), ...Object.keys(route.metadata ?? {})])].sort()
    for (const method of methods) {
      const handlers = route.handlers[method] ?? (method !== ALL_METHODS ? route.handlers[ALL_METHODS] : undefined)
      if (!handlers?.length) { continue }
      // a single handler describes the request; several answering one method cannot agree on one
      const handler = handlers.length === 1 ? handlerType(handlers[0]!, typesDir) : undefined
      const entry: RouteMetadataEntry = {
        responseType: handlers.map(file => responseType(file, typesDir, requestTypes)).join(' | '),
        ...handler && requestTypes?.body ? { bodyType: `${requestTypes.body}<${handler}>` } : {},
        ...handler && requestTypes?.query ? { queryType: `${requestTypes.query}<${handler}>` } : {},
        ...handler && requestTypes?.headers ? { headersType: `${requestTypes.headers}<${handler}>` } : {},
      }
      if (method !== ALL_METHODS) {
        appendCustomMetadata(entry, route.metadata?.[ALL_METHODS])
      }
      appendCustomMetadata(entry, route.metadata?.[method])
      metadata[methodKey(method) as 'ALL'] = entry
    }
    return { segments: route.segments, metadata }
  })
}

/**
 * Asks the configured `server.builder` for the routes it will serve, then notifies modules via
 * `server:routes:resolved` so they can inspect routes and attach custom type metadata.
 *
 * The builder is the only authority on routes: file-based handlers come from its own scan, and the
 * segments a pattern resolves to are its router's to decide. Without a builder that answers
 * `server:routes` there are no routes to type.
 */
export async function resolveServerRoutes (nuxt: Nuxt): Promise<{ routes: ServerRouteInfo[], requestTypes?: ServerRequestTypes, imports: string[] }> {
  const handlers: ServerRouteHandler[] = []
  const context: { requestTypes?: ServerRequestTypes } = {}
  await nuxt.callHook('server:routes', handlers, context)
  const routes = collectServerRoutes(handlers)
  const resolvedContext = {
    requestTypes: context.requestTypes,
    imports: [] as string[],
  }
  await nuxt.callHook('server:routes:resolved', routes, resolvedContext)
  return {
    routes,
    requestTypes: resolvedContext.requestTypes,
    imports: [...new Set(resolvedContext.imports)],
  }
}

/**
 * The routes the Vue router serves, as the segments the schema is emitted from.
 *
 * Nitro does not know about the Nuxt renderer, so a path answered by a page is invisible to a
 * schema built from server handlers alone - which is why an unrecognised path has to be accepted
 * unless the app says its routing is enumerable. Including pages closes that gap rather than
 * papering over it: they answer `GET` and return the rendered document.
 *
 * Paths are nested and relative in vue-router unless they start with a slash, so children are
 * joined onto their parent. Optional parameters match with and without the segment, so they
 * contribute two routes, as they do in the server's own router. An alias is served by the router
 * as well as the path it aliases, so it contributes a route of its own.
 */
export function collectPageRoutes (pages: NuxtPage[], parent = ''): ServerRouteHandler[] {
  const handlers: ServerRouteHandler[] = []

  for (const page of pages) {
    const path = page.path.startsWith('/') ? page.path : `${parent}/${page.path}`.replace(/\/+/g, '/')

    if (page.file) {
      const aliases = !page.alias ? [] : typeof page.alias === 'string' ? [page.alias] : page.alias
      for (const aliasPath of [path, ...aliases]) {
        const resolved = aliasPath.startsWith('/') ? aliasPath : `${parent}/${aliasPath}`.replace(/\/+/g, '/')
        for (const route of expandOptionalSegments(resolved)) {
          handlers.push({ segments: toPageSegments(route), route, method: 'get', handler: page.file })
        }
      }
    }
    if (page.children?.length) {
      handlers.push(...collectPageRoutes(page.children, path === '/' ? '' : path))
    }
  }

  return handlers
}

/**
 * The module the app layer resolves requests through: the route tree, the exact-match table for the
 * fully static paths, the path union and the accessors, as the route compiler emits them, followed
 * by the augmentation that makes them reachable and the resolved answer for `strictRouteTypes`.
 */
export function emitServerRoutesModule (opts: {
  /** The routes the server builder reports it will serve. */
  routes: Route[]
  /** Pages, as `GET` routes, where they are part of the route set. */
  pages?: Route[]
  /** How the builder's types read a handler's validated request shapes and response. */
  requestTypes?: ServerRequestTypes
  /** Additional type-only import declarations required by custom metadata fields. */
  imports?: string[]
  /** Whether a path the route set does not describe is an error. */
  strict: boolean
}): string {
  const extractors = [...new Set([opts.requestTypes?.body, opts.requestTypes?.query, opts.requestTypes?.headers, opts.requestTypes?.response].filter(Boolean))]
  const moduleImports = [...new Set(opts.imports?.filter(Boolean) || [])]

  const compiled = compileRoutes([{ routes: [...opts.routes, ...opts.pages || []] }], {
    name: 'GeneratedServerRoutes',
    // `fetchdts` is not a dependency of user projects, so its vocabulary is named through the
    // re-exports in `#app/types`, which both the app and the server programs resolve
    moduleSpecifier: '#app/types',
    // the accessors resolve against the interface an app can augment, so a route added by
    // hand is found by the walk behind the exact-match table rather than being invisible
    resolveAgainst: 'ServerRoutes',
    imports: [
      'import type { ServerRoutes } from \'@nuxt/schema\'',
      'import type { Serialize, TypedFetchResolvedMeta } from \'#app/types\'',
      ...extractors.length && opts.requestTypes ? [`import type { ${extractors.sort().join(', ')} } from '${opts.requestTypes.module}'`] : [],
      ...moduleImports,
    ],
  })

  return [
    compiled.code,
    'export type Meta<Path_, Method extends AnyHTTPMethod | \'\' = \'\'> = TypedFetchResolvedMeta<ServerRoutes, Path_, Method>',
    'declare module \'@nuxt/schema\' {',
    '  interface ServerRoutes extends GeneratedServerRoutes {}',
    '}',
    // whether an unrecognised path is an error is a build-time decision, so the resolved answer
    // is emitted rather than the app layer branching on a type-level flag
    `export type StrictFetchPaths = ${opts.strict}`,
  ].join('\n')
}

/** A route per combination of the optional parameters in `path`, longest first. */
function expandOptionalSegments (path: string): string[] {
  const index = path.indexOf('?', 1)
  if (index === -1) { return [path || '/'] }

  const withParam = path.replace('?', '')
  const withoutParam = path.slice(0, path.lastIndexOf('/', index)) || '/'
  return [...expandOptionalSegments(withParam), ...expandOptionalSegments(withoutParam)]
}

/** Splits a vue-router path into segments, mapping `:param` and a trailing `*` or `:param(.*)`. */
function toPageSegments (path: string): ServerRouteSegment[] {
  const segments: ServerRouteSegment[] = []

  for (const part of path.split('/')) {
    if (!part) { continue }
    if (part === '*' || /^:.*\(\.\*\)\*?$/.test(part)) {
      segments.push({ type: 'wildcard' })
    } else if (part.startsWith(':')) {
      segments.push({ type: 'dynamic' })
    } else {
      segments.push({ type: 'static', value: `/${part}` })
    }
  }

  return segments.length ? segments : [{ type: 'static', value: '/' }]
}
