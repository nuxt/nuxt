declare module '#build/router.options.mjs' {
  import type { RouterOptions } from '@nuxt/schema'

  export const hashMode: boolean
  /** Whether the `ScrollRestoration` plugin is installed. */
  export const scrollRestoration: boolean
  const _default: RouterOptions
  export default _default
}

declare module '#build/routes' {
  import type { EXPERIMENTAL_Router, EXPERIMENTAL_RouterOptions } from 'vue-router/experimental'

  /** Keeps the router to replace its resolver on HMR. */
  export const handleHotUpdate: (router: EXPERIMENTAL_Router) => void

  /** Returns the shared resolver, or a new one when `router.options.resolver` is `'dynamic'`. */
  export const createResolver: () => EXPERIMENTAL_RouterOptions['resolver']
  /** The paths of the pages without params. */
  export const prerenderPaths: string[]
  /** The path patterns of the pages, without catch-all routes. */
  export const pagePaths: string[]
}
