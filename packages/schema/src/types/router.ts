import type { RouterHistory, RouterOptions as _RouterOptions } from 'vue-router'

export type RouterOptions = Partial<Omit<_RouterOptions, 'history' | 'routes' | 'end'>> & {
  history?: (baseURL?: string) => RouterHistory | null | undefined
  /** @deprecated Add or change routes with the `pages:extend` hook instead, so that they are known when the app is built. */
  routes?: (_routes: _RouterOptions['routes']) => _RouterOptions['routes'] | Promise<_RouterOptions['routes']>
  /** @deprecated Use a catch-all page, such as `pages/docs/[...slug].vue`, to match the paths below a route. */
  end?: boolean
  hashMode?: boolean
  scrollBehaviorType?: 'smooth' | 'auto'
  /**
   * Whether page paths match case-sensitively. Replaces `sensitive`, which the experimental
   * router does not support. Only read from `router.options` in `nuxt.config`.
   *
   * @default true
   */
  caseSensitive?: boolean
  /**
   * How the experimental router matches a trailing slash: `'never'` only matches paths without
   * one, `'always'` only paths with one, which it also adds to the paths it builds, and `'ignore'`
   * matches both. Catch-all routes ignore it. The router does not redirect a path that does not
   * match. Replaces `strict`. Only read from `router.options` in `nuxt.config`.
   *
   * @default 'never'
   */
  trailingSlash?: 'always' | 'never' | 'ignore'
}

export type RouterConfig = RouterOptions

/**
 * Only JSON serializable router options are configurable from nuxt config
 */
export type RouterConfigSerializable = Pick<RouterConfig, 'linkActiveClass' | 'linkExactActiveClass' | 'end' | 'sensitive' | 'caseSensitive' | 'strict' | 'trailingSlash' | 'hashMode' | 'scrollBehaviorType'>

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
  /**
   * An option to either add or remove trailing slashes in the `href`.
   * If unset or not matching the valid values `append` or `remove`, it will be ignored.
   * Not supported by the experimental router, which builds paths with `router.options.trailingSlash`.
   */
  trailingSlash?: 'append' | 'remove'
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
