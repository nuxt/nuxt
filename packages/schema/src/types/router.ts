import type { RouterHistory, RouterOptions as _RouterOptions } from 'vue-router'
import type { LinkClass } from 'vue-router/experimental'

// the routes are compiled at build time, with `caseSensitive`, `trailingSlash`, `resolver` and `legacyRouteNames`
export type RouterOptions = Partial<Omit<_RouterOptions, 'history' | 'routes' | 'sensitive' | 'strict' | 'end' | 'parseQuery' | 'scrollBehavior'>> & {
  /**
   * Replaces the scroll restoration of Nuxt.
   *
   * @deprecated Call `useScrollRestoration()` from `vue-router/experimental` in a page or a layout instead.
   * @see https://router.vuejs.org/experimental/scroll-restoration.html
   */
  scrollBehavior?: _RouterOptions['scrollBehavior']
  history?: (baseURL?: string) => RouterHistory | null | undefined
  hashMode?: boolean
  scrollBehaviorType?: 'smooth' | 'auto'
  /**
   * Computes the class of every link from its active state. Replaces `linkActiveClass` and
   * `linkExactActiveClass` in the experimental router.
   */
  linkClass?: LinkClass
  /**
   * Whether page paths match case-sensitively. Replaces `sensitive`. Only read from
   * `router.options` in `nuxt.config`.
   *
   * @default true
   */
  caseSensitive?: boolean
  /**
   * How the router matches a trailing slash: `'never'` only matches paths without
   * one, `'always'` only paths with one, which it also adds to the paths it builds, and `'ignore'`
   * matches both. Catch-all routes ignore it. The router does not redirect a path that does not
   * match. Replaces `strict`. Only read from `router.options` in `nuxt.config`.
   *
   * @default 'never'
   */
  trailingSlash?: 'always' | 'never' | 'ignore'
  /**
   * The route resolver. `'fixed'` shares one resolver, compiled at build time, between all
   * requests. `'dynamic'` creates a resolver for each app, so that you can add and remove routes
   * at runtime with `useRouter().options.resolver`. It makes the client bundle larger, adds work to
   * each request and disables `experimental.early404`. Only read from `router.options` in
   * `nuxt.config`.
   *
   * @default 'fixed'
   */
  resolver?: 'fixed' | 'dynamic'
  /**
   * Use the Nuxt 4 route names (`users-id`) instead of the vue-router names (`/users/[id]`) for
   * page files. Only read from `router.options` in `nuxt.config`.
   *
   * @default false
   */
  legacyRouteNames?: boolean
}

export type RouterConfig = RouterOptions

/**
 * Only JSON serializable router options are configurable from nuxt config
 */
export type RouterConfigSerializable = Pick<RouterConfig, 'linkActiveClass' | 'linkExactActiveClass' | 'caseSensitive' | 'trailingSlash' | 'resolver' | 'legacyRouteNames' | 'hashMode' | 'scrollBehaviorType'>

/**
 * Create a NuxtLink component with given options as defaults.
 *
 * Declared without reference to `vue-router`'s link types, which would otherwise force a
 * (possibly duplicated) `vue-router` instance into every consuming program.
 * @see https://nuxt.com/docs/5.x/api/components/nuxt-link
 */
export interface NuxtLinkOptions {
  /**
   * The name of the component.
   * @default "NuxtLink"
   */
  componentName?: string
  /**
   * A default `rel` attribute value applied on external links. Defaults to `"noopener noreferrer"`. Set it to `""` to disable.
   */
  externalRelAttribute?: string | null
  /** A class to apply to active links. */
  activeClass?: string
  /** A class to apply to exact active links. */
  exactActiveClass?: string
  /** A class to apply to links that have been prefetched. */
  prefetchedClass?: string
  /** When enabled will prefetch middleware, layouts and payloads of links in the viewport. */
  prefetch?: boolean
  /**
   * Allows controlling default setting for when to prefetch links. By default, prefetch is triggered only on visibility.
   */
  prefetchOn?: Partial<{
    visibility: boolean
    interaction: boolean
  }>
}
