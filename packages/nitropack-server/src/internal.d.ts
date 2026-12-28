declare module '#internal/nuxt.config.mjs'
declare module '#internal/nuxt/nitro-config.mjs'
declare module '#internal/nuxt/route-rules.mjs' {
  export const normalizeRouteRulePath: (path: string) => string
  export const normalizeRouteRuleHandlerPath: (path: string) => string
  export const routePathReadings: (path: string) => string[]
  export const matchRouteRuleKeys: (path: string) => Array<{ rank: number, data: string }>
  export const matchPayloadRouteRuleKeys: (path: string) => Array<{ rank: number, data: string }>
  export const serverHandlerRoutes: Array<[route: string, method: string, renderer: boolean]>
}
declare module '#internal/nuxt/entry-ids.mjs'
declare module '#internal/nuxt/app-config'
declare module '#internal/nuxt/paths'
declare module '#internal/entry-chunk.mjs'
declare module '#internal/nuxt/error-channel' {
  const errorChannel: typeof import('./runtime/utils/error-channel')
  export = errorChannel
}
declare module '#internal/nuxt/island-renderer.mjs'
declare module '#internal/unhead.config.mjs'
declare module '#internal/unhead-options.mjs'
declare module '#internal/dev-server-logs-options'
declare module '#internal/nuxt/vite-dev-options' {
  const options: import('./vite/socket-server').ViteDevOptions
  export default options
}
declare module '#nitro-internal-virtual/app-config' {
  export const appConfig: Record<string, unknown>
}
declare module '#internal/nuxt/runtime-config-schema' {
  const schema: import('@nuxt/schema/internal').RuntimeConfigSchemaObject
  export default schema
  export const runtimeConfig: import('nitropack/types').NitroRuntimeConfig
  export const skipEnvPaths: string[]
  export const buildTimeValues: Record<string, string>
}
