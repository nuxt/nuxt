/// <reference path="./internal.d.ts" />
import type {} from 'nitropack'
import type { Nitro, NitroConfig, NitroDevEventHandler, NitroEventHandler, NitroOptions, NitroRouteConfig, NitroRouteRules, NitroRuntimeConfig } from 'nitropack/types'
import type { EventHandler, H3Event } from 'h3'
import type { DevServerLog, NuxtIslandContext, NuxtIslandResponse, NuxtRenderChunkContext, NuxtRenderCloseContext, NuxtRenderDocumentContext, NuxtRenderHTMLContext, NuxtRenderRouteContext } from '#app/types'
import type { NuxtRequestContext, RequestEvent, RouteRuleConfigExtensions, RuntimeConfig, RuntimeConfigApp, TracingChannelOptions } from 'nuxt/schema'

/**
 * The event the app layer and the render hooks receive: an h3 v1 event that h3 helpers
 * accept, with the web-standard `req`, `res` and `url` of {@link RequestEvent}.
 */
export interface NuxtNitropackEvent extends Omit<H3Event, 'req' | 'res' | 'context'>, Omit<RequestEvent, 'req' | 'res' | 'context'> {
  /** The request, in the web-standard shape. Read the node request from `event.node.req`. */
  readonly req: RequestEvent['req'] & H3Event['req']
  /** The response status and headers. Write to the node response through `event.node.res`. */
  readonly res: RequestEvent['res'] & H3Event['res']
  readonly context: RequestEvent['context'] & H3Event['context']
}

/** The channels this package's runtime forwards, alongside the Nuxt-owned ones. */
interface NitroTracingChannels {
  srvx?: boolean
  h3?: boolean
  unstorage?: boolean
}

/**
 * Per-channel toggles for `tracingChannel`: the channels this runtime forwards, plus the
 * Nuxt-owned channels.
 *
 * @experimental Channel names, payload shapes, and option keys may change.
 */
export type NuxtTracingChannelOptions = TracingChannelOptions

/**
 * Dev-only access to the SSR bundle's transformed modules, registered by the bundler that
 * evaluates them in the Nitro process.
 *
 * @experimental
 */
export interface SSRSourceMaps {
  /** Transformed code of an SSR module as it was evaluated. */
  getCode: (file: string) => string | undefined
  /** Position in generated code a source position was mapped from. */
  getCompiledPosition?: (file: string, line: number, column?: number) => { file: string, line: number, column: number } | undefined
}

declare global {
  interface ImportMeta {
    dev: boolean
    test: boolean
  }
}

declare module 'nitropack' {
  interface NitroRouteRules {
    ssr?: boolean
    streaming?: boolean
    noScripts?: boolean
    /** @deprecated Use `noScripts` instead */
    experimentalNoScripts?: boolean
    appMiddleware?: Record<string, boolean>
  }
  interface NitroConfig {
    tracingChannel?: boolean | NuxtTracingChannelOptions
  }
}

declare module 'nitropack/types' {
  interface NitroRouteRules {
    ssr?: boolean
    streaming?: boolean
    noScripts?: boolean
    /** @deprecated Use `noScripts` instead */
    experimentalNoScripts?: boolean
    appMiddleware?: Record<string, boolean>
  }
  interface NitroConfig {
    tracingChannel?: boolean | NuxtTracingChannelOptions
  }
}

// Note: Keep in sync with packages/nuxt/src/core/templates.ts
declare module 'nitropack' {
  interface NitroApp {
    /**
     * Only set in development, by bundlers that evaluate the SSR bundle within
     * the Nitro process.
     *
     * @experimental
     */
    ssrSourceMaps?: SSRSourceMaps
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface NitroRuntimeConfig extends RuntimeConfig {}
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface NitroRuntimeConfigApp extends RuntimeConfigApp {}
  // rules Nuxt generates types for are declared on `@nuxt/schema`, and bridged here so that
  // configuration typed by nitro accepts them too
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface NitroRouteConfig extends RouteRuleConfigExtensions {}
  interface NitroRouteConfig {
    ssr?: boolean
    streaming?: boolean
    noScripts?: boolean
    /** @deprecated Use `noScripts` instead */
    experimentalNoScripts?: boolean
  }
  interface NitroRuntimeHooks {
    'dev:ssr-logs': (ctx: { logs: DevServerLog[], path: string }) => void | Promise<void>
    'render:html': (htmlContext: NuxtRenderHTMLContext, context: { event: NuxtNitropackEvent, streaming?: boolean }) => void | Promise<void>
    'render:html:chunk': (chunkContext: NuxtRenderChunkContext, context: { event: NuxtNitropackEvent }) => void | Promise<void>
    'render:html:close': (closeContext: NuxtRenderCloseContext, context: { event: NuxtNitropackEvent }) => void | Promise<void>
    'render:document': (documentContext: NuxtRenderDocumentContext, context: { event: NuxtNitropackEvent }) => void | Promise<void>
    'render:route': (renderRouteContext: NuxtRenderRouteContext, context: { event: NuxtNitropackEvent }) => void | Promise<void>
    'render:island': (islandResponse: NuxtIslandResponse, context: { event: NuxtNitropackEvent, islandContext: NuxtIslandContext }) => void | Promise<void>
  }
}
declare module 'nitropack/types' {
  interface NitroApp {
    /**
     * Only set in development, by bundlers that evaluate the SSR bundle within
     * the Nitro process.
     *
     * @experimental
     */
    ssrSourceMaps?: SSRSourceMaps
  }
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface NitroRuntimeConfig extends RuntimeConfig {}
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface NitroRuntimeConfigApp extends RuntimeConfigApp {}
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface NitroRouteConfig extends RouteRuleConfigExtensions {}
  interface NitroRouteConfig {
    ssr?: boolean
    streaming?: boolean
    noScripts?: boolean
    /** @deprecated Use `noScripts` instead */
    experimentalNoScripts?: boolean
  }
  interface NitroRuntimeHooks {
    'dev:ssr-logs': (ctx: { logs: DevServerLog[], path: string }) => void | Promise<void>
    'render:html': (htmlContext: NuxtRenderHTMLContext, context: { event: NuxtNitropackEvent, streaming?: boolean }) => void | Promise<void>
    'render:html:chunk': (chunkContext: NuxtRenderChunkContext, context: { event: NuxtNitropackEvent }) => void | Promise<void>
    'render:html:close': (closeContext: NuxtRenderCloseContext, context: { event: NuxtNitropackEvent }) => void | Promise<void>
    'render:document': (documentContext: NuxtRenderDocumentContext, context: { event: NuxtNitropackEvent }) => void | Promise<void>
    'render:route': (renderRouteContext: NuxtRenderRouteContext, context: { event: NuxtNitropackEvent }) => void | Promise<void>
    'render:island': (islandResponse: NuxtIslandResponse, context: { event: NuxtNitropackEvent, islandContext: NuxtIslandContext }) => void | Promise<void>
  }
}

/** The types this package contributes to Nuxt's build-time registry. */
interface NitroSchemaTypes {
  instance: Nitro
  config: NitroConfig
  handler: NitroEventHandler
  devHandler: NitroDevEventHandler
  routeRuleConfig: NitroRouteConfig
  tracingChannels: NitroTracingChannels
}

/** The types this package's runtime contributes to the app layer. */
interface NitroServerTypes {
  event: NuxtNitropackEvent
  eventHandler: EventHandler
  routeRules: NitroRouteRules
}

declare module '@nuxt/schema' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface NitroTypes extends NitroSchemaTypes {}

  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface ServerTypes extends NitroServerTypes {}

  interface RuntimeConfig {
    /** Only available on the server. */
    nitro?: NitroRuntimeConfig['nitro']
  }

  interface NuxtDebugOptions {
    /** Debug options for Nitro */
    nitro?: NitroOptions['debug']
  }
}

declare module 'nuxt/schema' {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface NitroTypes extends NitroSchemaTypes {}

  // eslint-disable-next-line @typescript-eslint/no-empty-object-type
  interface ServerTypes extends NitroServerTypes {}

  interface RuntimeConfig {
    /** Only available on the server. */
    nitro?: NitroRuntimeConfig['nitro']
  }

  interface NuxtDebugOptions {
    /** Debug options for Nitro */
    nitro?: NitroOptions['debug']
  }
}

export type { NuxtRequestContext } from 'nuxt/schema'

declare module 'h3' {
  interface H3EventContext {
    nuxt?: NuxtRequestContext
  }
}

export {}
