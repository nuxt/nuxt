declare module '#internal/nuxt.config.mjs'
declare module '#internal/nuxt/nitro-config.mjs'
declare module '#internal/nuxt/app-config'
declare module '#internal/nuxt/app-config-schema' {
  const schema: import('@nuxt/schema/internal').RuntimeConfigSchemaObject
  export default schema
  export const reported: Record<string, unknown>
}
declare module '#internal/nuxt/dev-client-css'
declare module '#internal/nuxt/error-channel' {
  const errorChannel: typeof import('./runtime/utils/error-channel')
  export = errorChannel
}
declare module '#internal/nuxt/host' {
  const host: typeof import('./runtime/host/nuxt4')
  export = host
}
declare module '#internal/nuxt/island-renderer.mjs'
declare module '#internal/nuxt/paths'
declare module '#internal/dev-server-logs-options'
declare module '#internal/nuxt/runtime-config-schema' {
  const schema: import('@nuxt/schema/internal').RuntimeConfigSchemaObject
  export default schema
  export const strictPaths: string[] | undefined
  export const skipEnvPaths: string[]
  export const buildTimeValues: Record<string, string>
}
declare module '#nitro/virtual/routing' {
  /** Set how a `_payload.json` request path resolves to the path of the page whose rules it matches, or to `undefined` when it is not a payload request. */
  export const setPayloadPageResolver: (resolver: (method: string, path: string) => string | undefined) => void
  /** The rules a request path matches as written, without the alternate readings h3 merges in. */
  export const getServedRouteRules: (method: string, path: string) => import('h3/rules').ResolvedRouteRules
  /**
   * The rules each reading of a request path resolves to on its own, the path as written first.
   * With `serve`, each other reading resolves to the rules `serve` returns for a request to it.
   */
  export const getServedReadingRouteRules: (method: string, path: string, serve?: (method: string, reading: string) => import('h3/rules').ResolvedRouteRules) => import('h3/rules').ResolvedRouteRules[]
}
declare module '#nitro/virtual/runtime-config' {
  export const runtimeConfig: import('nitro/types').NitroRuntimeConfig
}
declare module '#nuxt-compat/runtime' {
  const compat: typeof import('./runtime/utils/compat-stub')
  export = compat
}
