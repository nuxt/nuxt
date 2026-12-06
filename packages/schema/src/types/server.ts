import type { SharedAppConfig } from './config.ts'

/**
 * Extension point through which the configured `server.builder` contributes the type of the
 * request event its runtime hands to the app layer.
 *
 * `@nuxt/nitro-server` declares `event` here as h3's `H3Event` and `routeRules` as its own
 * `NitroRouteRules`, and Nuxt references its
 * declarations from the generated `.nuxt` types. Declaring the event where it is constructed
 * keeps the resolved shape accurate without the app layer depending on a server runtime.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ServerTypes {}

/** @internal */
export type ResolveServerEventHandler<T> = T extends { eventHandler: infer H } ? H : (...args: any[]) => unknown

/**
 * A handler the server runtime can mount, which is why the runtime declares it: it is the
 * shape a bundler's dev middleware is handed over in through `server:devHandler`.
 */
export type ServerEventHandler = ResolveServerEventHandler<ServerTypes>

/**
 * The route tree `$fetch` and `useFetch` resolve a request against.
 *
 * The routes the configured `server.builder` reports are compiled into this interface through the
 * generated `.nuxt` types, so `$fetch` and `useFetch` stay accurate without the app layer
 * depending on a particular server runtime. A route the builder cannot report, such as one a
 * plugin registers at runtime, can be declared by augmenting it in the same shape.
 *
 * @example
 * ```ts
 * import type { Endpoint } from 'nuxt/app'
 *
 * declare module '@nuxt/schema' {
 *   interface ServerRoutes {
 *     '/api/hello': {
 *       [Endpoint]: {
 *         GET: { response: { message: string } }
 *       }
 *     }
 *   }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ServerRoutes {}

/**
 * Extension point for custom metadata fields attached to generated server route types.
 *
 * Modules augment this interface with each custom field they attach through
 * `addServerRouteMetadata` or the `server:routes:resolved` hook so generated route schemas accept
 * the field and route metadata lookups resolve its type.
 *
 * Only the key names are consulted when generating route schemas; each route entry supplies the
 * TypeScript type expression emitted for that route and method.
 *
 * @example
 * ```ts
 * declare module '@nuxt/schema' {
 *   interface ServerRouteMetadataExtensions {
 *     invalidates: readonly string[]
 *   }
 * }
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ServerRouteMetadataExtensions {}

type BuiltinServerRouteMetadataField =
  | 'response'
  | 'body'
  | 'query'
  | 'headers'
  | 'errorResponse'
  | 'ambiguousResponse'
  | 'responseHeaders'

/**
 * Custom type expressions attached to one HTTP method (or `'default'` for all methods) of a
 * server route, keyed by {@link ServerRouteMetadataExtensions}.
 */
export type ServerRouteMetadata = Partial<Record<Exclude<Extract<keyof ServerRouteMetadataExtensions, string>, BuiltinServerRouteMetadataField>, string>>

/**
 * One part of a route pattern, as matched by the server's router.
 *
 * A static segment may span several path segments (`/api/users`), which keeps the generated type
 * tree shallow. Parameters are described by how much they match rather than by name, because a
 * name cannot narrow a response type.
 */
export type ServerRouteSegment =
  | { type: 'static', value: string }
  | { type: 'dynamic' }
  | { type: 'wildcard' }

/**
 * Types the configured `server.builder` contributes for reading a handler's validated request
 * shapes and its response, named as `Type<typeof handler>` in generated declarations.
 *
 * Reading these means naming the server runtime's own event type, so the builder supplies them
 * rather than the app layer deriving them. A builder that omits a key contributes no typing for
 * it, leaving that part of the request as permissive as it was.
 */
export interface ServerRequestTypes {
  /** Module the types are imported from, resolvable from the project. */
  module: string
  /** Name of the type resolving a handler's validated body. */
  body?: string
  /** Name of the type resolving a handler's validated query. */
  query?: string
  /** Name of the type resolving a handler's validated headers. */
  headers?: string
  /**
   * Name of the type resolving the value a request to a handler resolves to before it is
   * serialised. Without one, that is the handler's awaited return type.
   */
  response?: string
}

/**
 * A route handler the configured `server.builder` will serve.
 *
 * Contributed by the builder through the `server:routes` hook, which is how Nuxt learns about
 * handlers it did not register itself: file-based handlers are discovered by the builder's own
 * scan, so it is the only party that knows the full set.
 */
export interface ServerRouteHandler {
  /**
   * The pattern split into the segments the builder's router matches on.
   *
   * The builder derives these from its own router so that the types Nuxt generates and the
   * routing that serves the request cannot disagree. Route syntax (`:param`, `**`, optional
   * parameters and constraints) is therefore the builder's to interpret, not Nuxt's.
   */
  segments: ServerRouteSegment[]
  /** The route as originally written, for diagnostics. */
  route?: string
  /** Lowercased HTTP method the handler answers, or `undefined` when it answers every method. */
  method?: string
  /** Absolute path to the file whose default export implements the handler. */
  handler: string
  /** Whether the handler runs for every request instead of serving a route of its own. */
  middleware?: boolean
  /** Custom type metadata fields contributed for this handler, keyed by {@link ServerRouteMetadataExtensions}. */
  metadata?: ServerRouteMetadata
}

/**
 * The handlers serving one route pattern, grouped by the method they answer.
 *
 * A method can have more than one handler when several patterns match the same way -- either the
 * same route registered twice, or two patterns the router cannot tell apart, such as
 * `/users/:id(\d+)` and `/users/:slug([a-z]+)` -- in which case the route resolves to the union
 * of their return types.
 */
export interface ServerRouteInfo {
  /** The pattern this route matches, as split by the server's router. */
  segments: ServerRouteSegment[]
  /** The routes as originally written that resolved to these segments, for diagnostics. */
  routes: string[]
  /** Files implementing the route, keyed by lowercased method or `'default'`. */
  handlers: Record<string, string[]>
  /** Custom type metadata attached per lowercased method or `'default'`, keyed by {@link ServerRouteMetadataExtensions}. */
  metadata?: Record<string, ServerRouteMetadata>
}

/**
 * Nuxt-owned per-request state, carried on the request event's context under `nuxt`.
 *
 * This is the channel the app layer and the SSR renderer use to communicate with the
 * configured `server.builder`, which is free to translate it into whatever its own runtime
 * understands (Nitro turns {@link NuxtRequestContext.prerenderRoutes} into the response header
 * its crawler reads).
 */
export interface NuxtRequestContext {
  'appConfig'?: SharedAppConfig
  'noSSR'?: boolean
  /**
   * Routes to additionally prerender, as raw paths, collected from `prerenderRoutes()` and from
   * the renderer's own hints while a route is prerendered.
   */
  'prerenderRoutes'?: string[]
  /** @internal */
  '~internal'?: boolean
  /** @internal */
  '~rendering-error'?: boolean
  /**
   * Dev-only: CSS module URLs the builder has loaded for this request, provided
   * by a dev integration so the SSR renderer can emit the right stylesheet
   * links / inline styles. @internal
   */
  '~devClientCss'?: string[]
  /**
   * Dev-only: reads the CSS module URLs the builder has loaded. The SSR renderer
   * calls it before and after the app renders, and uses its result over
   * `~devClientCss`. @internal
   */
  '~getDevClientCss'?: () => string[] | undefined | Promise<string[] | undefined>
  /** @internal */
  '~error-cause'?: unknown
  /** @internal */
  '~response-headers'?: Headers
}

/** The context of a {@link RequestEvent}, which carries Nuxt's own per-request state. */
export interface RequestEventContext extends Record<string, unknown> {
  nuxt?: NuxtRequestContext
  /**
   * The dynamic segments the server builder matched for the request. Read them with
   * `getRouterParams()`, which returns them percent-encoded as they appear in the URL.
   */
  params?: Record<string, string | undefined>
}

/**
 * The web-standard part of a request event, which every server runtime provides. Portable
 * server code is written against this, and the event resolves to it when no server builder
 * has contributed one.
 */
export interface RequestEvent {
  readonly req: Request
  url: URL
  readonly res: {
    status?: number
    statusText?: string
    readonly headers: Headers
  }
  readonly context: RequestEventContext
}

/**
 * Server runtime hooks declared by modules. Augment it to declare a hook.
 *
 * @example
 * ```ts
 * declare module 'nuxt/schema' {
 *   interface NuxtServerHooks {
 *     'my-module:request': (payload: { url: string }, event: RequestEvent) => void | Promise<void>
 *   }
 * }
 * ```
 *
 * @since 4.6.0
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface NuxtServerHooks {}

/**
 * Resolves the event type contributed to a {@link ServerTypes} registry, or
 * {@link RequestEvent} when the registry does not declare one. Exported for type tests;
 * not part of the public API.
 *
 * @internal
 */
export type ResolveRequestEvent<T> = T extends { event: infer E } ? E : RequestEvent

/**
 * The request event in the shape the configured `server.builder` provides (`H3Event` under
 * `@nuxt/nitro-server`), or {@link RequestEvent} when none has contributed one.
 *
 * Returned by server-side composables such as `useRequestEvent()`.
 */
export type NuxtRequestEvent = ResolveRequestEvent<ServerTypes>

/**
 * The route rules the app layer reads, as compiled into the route-rules matcher: keys the
 * server builder resolves for itself (headers, caching, proxying, and so on) are not part of
 * it, and rules the app layer normalises are described in their normalised form.
 *
 * A server builder contributes its own rules through the `routeRules` key of a
 * {@link ServerTypes} registry, and they are resolved into {@link AppRouteRules}.
 */
export interface AppRouteRulesBase {
  /** Whether the matched route is prerendered. */
  prerender?: boolean
  /** Path the matched route redirects to. */
  redirect?: string
  /** Whether a payload is cached for the matched route. */
  payload?: boolean
  /** Named app middleware to run (`true`) or skip (`false`) for the matched route. */
  appMiddleware?: Record<string, boolean>
  /** Whether the matched route is rendered on the server. */
  ssr?: boolean
  /** Whether the matched route is rendered without any scripts. */
  noScripts?: boolean
}

/**
 * Extension point for app-facing route rules that are not known statically, such as
 * `appLayout`, whose values Nuxt generates from the layouts it has scanned.
 *
 * Rules declared here take precedence over those the server builder contributes, so they
 * describe the value the app layer reads rather than the value the server was configured
 * with.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface AppRouteRulesExtensions {}

/**
 * Resolves the route rules contributed to a {@link ServerTypes} registry against the
 * app-facing rules, which win where both describe a rule. Exported for type tests; not part
 * of the public API.
 *
 * @internal
 */
export type ResolveAppRouteRules<T> = AppRouteRulesBase & AppRouteRulesExtensions & (T extends { routeRules: infer R } ? Omit<R, keyof AppRouteRulesBase | keyof AppRouteRulesExtensions> : unknown)

/**
 * The route rules matched for a route in the app, combining the rules the app layer itself
 * reads with those declared by the configured `server.builder`.
 */
export type AppRouteRules = ResolveAppRouteRules<ServerTypes>
