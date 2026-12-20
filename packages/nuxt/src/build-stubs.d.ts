/**
 * opaque module stubs for `#build/*` virtuals so the workspace-level
 * `pnpm typecheck` can compile Nuxt's own runtime sources directly
 */
declare module '#build/app-component.mjs'
declare module '#build/app.config.mjs'
declare module '#build/component-chunk'
declare module '#build/component-chunk.mjs'
declare module '#build/component-names.mjs'
declare module '#build/components'
declare module '#build/components.islands'
declare module '#build/components.plugin.mjs'
declare module '#build/css'
declare module '#build/css.mjs'
declare module '#build/error-component.mjs'

declare module '#build/fetch' {
  const $fetch: import('./app/types/fetch').TypedFetch
  export { $fetch }
}
declare module '#build/fetch.client.mjs' {
  const $fetch: import('./app/types/fetch').TypedFetch
  export { $fetch }
}
declare module '#build/fetch.server.mjs' {
  const $fetch: import('./app/types/fetch').TypedFetch
  export { $fetch }
}
declare module '#build/fetch-setup'
declare module '#build/fetch-global'
declare module '#build/fetch-setup.client.mjs'
declare module '#build/fetch-setup.server.mjs'

declare module '#build/global-polyfills.mjs'
declare module '#build/island-renderer'
declare module '#build/island-renderer.mjs'
declare module '#build/layouts'
declare module '#build/layouts.mjs'
declare module '#build/middleware'
declare module '#build/middleware.mjs'
declare module '#build/nitro.client.mjs'
declare module '#build/nuxt-island'
declare module '#build/nuxt-island.mjs'
declare module '#build/island-slots' {
  export const renderIslandSlots: typeof import('./islands-v2/runtime/utils/render-island-slots').renderIslandSlots
}
declare module '#build/island-ssr' {
  export const prerenderRoutes: typeof import('./app/composables/ssr').prerenderRoutes
  export const useRequestFetch: typeof import('./app/composables/ssr').useRequestFetch
}
declare module '#build/nuxt.config.mjs'
declare module '#build/pages'
declare module '#build/pages.mjs'
declare module '#build/paths.mjs'
declare module '#build/render-checkpoint' {
  const renderCheckpoint: typeof import('./app/components/render-checkpoint').renderCheckpoint | undefined
  export default renderCheckpoint
}
declare module '#build/plugins'
declare module '#build/plugins.client.mjs'
declare module '#build/plugins.server.mjs'
declare module '#build/root-component.mjs'
declare module '#build/route-rules.mjs'
declare module '#build/test-component-wrapper.mjs'
declare module '#build/unhead-options.mjs'
declare module '#build/unhead-client.mjs' {
  export const createClientHead: () => import('@unhead/vue/types').VueHeadClient
  export const appComponentHead: import('@unhead/vue/types').SerializableHead[]
}
declare module '#build/unhead.config.mjs'

declare module '#components'
declare module '#imports'
declare module '#app-manifest'
declare module '#islands-v2-manifest' {
  export const importFn: import('./islands-v2/runtime/utils/import-fn').ImportFn
  /** Server only: client path of each `v-load-client` chunk for remote hosts, by chunk ref. */
  export const chunkPaths: Record<string, string>
}
declare module '#internal/*'
