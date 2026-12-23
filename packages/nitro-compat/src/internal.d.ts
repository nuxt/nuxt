declare module '#nuxt-compat/host' {
  export const docsVersion: string
  export function rethrowWithResponseHeaders (event: import('nitro/h3').H3Event, error: unknown): never
}
declare module '#nuxt-compat/route-rules' {
  export function getRouteRules (event: import('@nuxt/schema').RequestEvent): import('@nuxt/schema').AppRouteRules
}
declare module '#nuxt-compat/app-config' {
  export function useAppConfig (event?: import('nitro/h3').H3Event): import('@nuxt/schema').SharedAppConfig
}
declare module '#nuxt-compat/import-meta' {
  export const entryURL: string
}
declare module '#nuxt-compat/flags' {
  /** Whether the app has any nitro v2 code, so the compat runtime is wanted. */
  export const legacyCompat: boolean
  /** Whether responses carry the headers Nitro v2 sent with them: `nitroLegacy.config` on a Nuxt 4 host. */
  export const legacyResponseHeaders: boolean
  /** Whether v2 code runs on a cloudflare preset, so `event.context.cloudflare` is wanted. */
  export const cloudflareCompat: boolean
}
