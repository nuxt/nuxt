import { isReadonly, reactive, shallowReactive, shallowRef } from 'vue'
import type { Ref, VNode } from 'vue'
import type { NavigationGuardReturn, RouteLocationNormalized, RouterScrollBehavior } from 'vue-router'
import type { EXPERIMENTAL_RouteLocationNormalized } from 'vue-router/experimental'
import { NavigationFailureType, START_LOCATION, createMemoryHistory, createWebHashHistory, createWebHistory, isNavigationFailure } from 'vue-router'
import { RouterLink, RouterView, SCROLL_RESTORATION_CAPTURE_DEFAULT, ScrollRestoration, experimental_createRouter } from 'vue-router/experimental'
import { OptionsApiPlugin } from 'vue-router/options-api'
import { isSamePath, withBase, withoutBase } from 'ufo'

import { defineNuxtPlugin } from '#app/nuxt'
import type { NuxtApp } from '#app/nuxt'
import type { RouteMiddleware } from '#app/composables/router'

import { generateRouteKey } from '../utils'
import { restoreScroll } from '../scroll-restoration'

import { getRouteRules } from '#app/composables/manifest'
import { _clearErrorAfterNavigation, _showErrorUnlessCrawler, createError, createErrorFromThrown, isNuxtError, showError, useError } from '#app/composables/error'
import { navigateTo } from '#app/composables/router'
import { navigationDiagnostics } from '../../../app/diagnostics/navigation'

import { createResolver, handleHotUpdate } from '#build/routes'
import routerOptions, { hashMode, scrollRestoration } from '#build/router.options.mjs'
import { globalMiddleware, namedMiddleware } from '#build/middleware'
import { pageIslandRoutes } from '#build/components.islands'
import { serverPathFallback, tracingChannelNuxt } from '#build/nuxt.config.mjs'
import { baseURL } from '#internal/nuxt/paths'
import { traceAsync } from '#app/internal/tracing'
import { toArray } from '#app/utils'
import { documentURL } from '#app/internal/location'

declare const __VUE_OPTIONS_API__: boolean

const ROUTE_TABLE_METHODS = ['addRoute', 'removeRoute', 'clearRoutes'] as const

const URL_SUFFIX_RE = /[?#].*$/

// matches a trailing slash on the path only, leaving query and hash significant
const PATH_TRAILING_SLASH_RE = /\/(?=$|[?#])/

// https://github.com/vuejs/router/blob/4a0cc8b9c1e642cdf47cc007fa5bbebde70afc66/packages/router/src/history/html5.ts#L37
function createCurrentLocation (
  base: string,
  location: Location,
  renderedPath?: string,
): string {
  const { pathname, search, hash } = location
  // allows hash bases like #, /#, #/, #!, #!/, /#!/, or even /folder#end
  const hashPos = base.indexOf('#')
  if (hashPos > -1) {
    const slicePos = hash.includes(base.slice(hashPos))
      ? base.slice(hashPos).length
      : 1
    let pathFromHash = hash.slice(slicePos)
    // prepend the starting slash to hash so the url starts with /#
    if (pathFromHash[0] !== '/') { pathFromHash = '/' + pathFromHash }
    return withoutBase(pathFromHash, '')
  }
  const displayedPath = withoutBase(pathname, base)
  const path = !renderedPath || isSamePath(displayedPath, renderedPath) ? displayedPath : renderedPath
  return path + (path.includes('?') ? '' : search) + hash
}

export default defineNuxtPlugin({
  name: 'nuxt:router',
  enforce: 'pre',
  async setup (nuxtApp) {
    let routerBase = baseURL()
    if (hashMode && !routerBase.includes('#')) {
      // allow the user to provide a `#` in the middle: `/base/#/app`
      routerBase += '#'
    }

    const history = routerOptions.history?.(routerBase) ?? (import.meta.client
      ? (hashMode ? createWebHashHistory(routerBase) : createWebHistory(routerBase))
      : createMemoryHistory(routerBase)
    )

    // a custom `scrollBehavior` (deprecated) replaces the `ScrollRestoration` plugin
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    const customScrollBehavior = routerOptions.scrollBehavior
    let startPosition: Parameters<RouterScrollBehavior>[2] | null

    const scrollBehavior: RouterScrollBehavior | undefined = customScrollBehavior && ((to, from, savedPosition) => {
      if (from === START_LOCATION) {
        startPosition = savedPosition
        return
      }
      // reset scroll behavior to initial value
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      router.options.scrollBehavior = customScrollBehavior
      if ('scrollRestoration' in window.history) {
        const unsub = router.beforeEach(() => {
          unsub()
          window.history.scrollRestoration = 'manual'
        })
      }
      return customScrollBehavior(to, START_LOCATION, startPosition || savedPosition)
    })

    const resolver = createResolver()

    // A static host can add or remove the trailing slash of the path that this document was rendered for.
    if (import.meta.client && !hashMode) {
      const path = history.location.replace(URL_SUFFIX_RE, '')
      const renderedPath = nuxtApp.payload.path?.replace(URL_SUFFIX_RE, '') ?? (path.endsWith('/') ? path.slice(0, -1) : path + '/')
      if (renderedPath && renderedPath !== path && isSamePath(renderedPath, path)) {
        const record = resolver.resolve(renderedPath as `/${string}`).matched.at(-1)
        if (record && record !== resolver.resolve(path as `/${string}`).matched.at(-1)) {
          history.replace(renderedPath + history.location.slice(path.length))
        }
      }
    }

    const { linkActiveClass, linkExactActiveClass } = routerOptions
    const router = experimental_createRouter({
      // `linkClass` replaces the classic class options in the experimental router
      ...(linkActiveClass || linkExactActiveClass) && {
        linkClass: state => ({ [linkActiveClass ?? 'router-link-active']: state > 0, [linkExactActiveClass ?? 'router-link-exact-active']: state > 1 }),
      },
      ...routerOptions,
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      scrollBehavior,
      history,
      resolver,
    })

    // the experimental router leaves the registration of its components to the app. `<NuxtLink>` renders `RouterLink`.
    nuxtApp.vueApp.component('RouterLink', RouterLink)
    nuxtApp.vueApp.component('RouterView', RouterView)

    if (import.meta.hot) {
      handleHotUpdate(router)
    }

    // the route table is compiled at build time
    for (const method of ROUTE_TABLE_METHODS) {
      (router as unknown as Record<typeof method, () => never>)[method] = () => { throw navigationDiagnostics.NUXT_E2014({ method }) }
    }

    if (import.meta.client) {
      if (scrollRestoration) {
        // must be installed before the router. Each page that `<NuxtPage>` renders calls `useScrollRestoration()`.
        nuxtApp.vueApp.use(ScrollRestoration, {
          router,
          capture: SCROLL_RESTORATION_CAPTURE_DEFAULT,
          restore: restoreScroll,
          ...routerOptions.scrollRestoration,
        })
      } else if ('scrollRestoration' in window.history) {
        window.history.scrollRestoration = 'auto'
      }
    }
    nuxtApp.vueApp.use(router)
    if (__VUE_OPTIONS_API__) {
      nuxtApp.vueApp.use(OptionsApiPlugin, { router })
    }

    const previousRoute = shallowRef(router.currentRoute.value)
    router.afterEach((_to, from) => {
      previousRoute.value = from
    })

    Object.defineProperty(nuxtApp.vueApp.config.globalProperties, 'previousRoute', {
      get: () => previousRoute.value,
    })

    const initialURL = import.meta.server
      ? nuxtApp.ssrContext!.url
      : createCurrentLocation(routerBase, window.location, nuxtApp.payload.path)

    // the path this document was served for (`initialURL` is the path it was rendered for)
    const documentPath = import.meta.client && serverPathFallback ? withoutBase(window.location.pathname, routerBase) : ''

    // Allows suspending the route object until page navigation completes
    const _route = shallowRef(router.currentRoute.value)
    const syncCurrentRoute = () => { _route.value = router.currentRoute.value }
    router.afterEach((to, from) => {
      // `_route` is usually re-synced by `<NuxtPage>`'s `Suspense.onResolve`. When no Suspense
      // remounts (leaf component reused, or navigating up the tree) we sync manually.
      const lastTo = to.matched.at(-1)?.components?.default
      const lastFrom = from.matched.at(-1)?.components?.default
      if (lastTo === lastFrom) {
        // Only sync eagerly when the reused page is not remounted (unchanged key). When the key
        // changes (e.g. catch-all/param navigation) the page remounts and `Suspense.onResolve`
        // syncs the route once it resolves; syncing here would update it too early (#33107).
        const toKey = generateRouteKey({ route: to, Component: { type: lastTo } as VNode })
        const fromKey = generateRouteKey({ route: from, Component: { type: lastFrom } as VNode })
        if (toKey === fromKey) {
          syncCurrentRoute()
        }
        return
      }
      if (to.matched.length < from.matched.length && to.matched.every((m, i) => m.components?.default === from.matched[i]?.components?.default)) {
        syncCurrentRoute()
      }
    })

    // https://github.com/vuejs/router/blob/8487c3e18882a0883e464a0f25fb28fa50eeda38/packages/router/src/router.ts#L1283-L1289
    const route = { sync: syncCurrentRoute } as NuxtApp['_route']
    for (const key in _route.value) {
      Object.defineProperty(route, key, {
        get: () => _route.value[key as keyof EXPERIMENTAL_RouteLocationNormalized],
        enumerable: true,
      })
    }

    nuxtApp._route = shallowReactive(route)

    nuxtApp._middleware ||= {
      global: [],
      named: Object.create(null),
    }

    const error = useError()
    const initialError = import.meta.client ? error.value : undefined
    let initialRoute: Pick<RouteLocationNormalized, 'path' | 'query' | 'hash'> | undefined
    // we only skip redirect handlers for component islands, not page islands
    const isServerPage = import.meta.server && nuxtApp.ssrContext?.islandContext?.name?.startsWith('page_')

    function endNavigation (to: RouteLocationNormalized) {
      if (import.meta.server) {
        delete nuxtApp._processingMiddleware
        delete nuxtApp._middlewareTo
      } else if (nuxtApp._middlewareTo && (nuxtApp._middlewareTo.redirectedFrom ?? nuxtApp._middlewareTo) === (to.redirectedFrom ?? to)) {
        delete nuxtApp._middlewareTo
      }
    }

    if (import.meta.client || !nuxtApp.ssrContext?.islandContext || isServerPage) {
      router.afterEach(async (to, _from, failure) => {
        endNavigation(to)

        if (import.meta.client && error.value && !isNavigationFailure(failure, NavigationFailureType.aborted | NavigationFailureType.cancelled)) {
          const redirectedFromInitialError = nuxtApp.isHydrating
            && !nuxtApp.payload.serverRendered
            && initialError !== undefined
            && error.value === initialError
            && !!initialRoute
            && (to.path !== initialRoute.path || to.hash !== initialRoute.hash || !isSameQuery(to.query, initialRoute.query))
          if (!nuxtApp.isHydrating || redirectedFromInitialError) {
            // a pending `clearError({ redirect })` clears its own error once its navigation settles
            await nuxtApp.runWithContext(_clearErrorAfterNavigation)
          }
        }
        if (failure) {
          await nuxtApp.callHook('page:loading:end')
        }
        if (import.meta.server && failure?.type === 4 /* ErrorTypes.NAVIGATION_ABORTED */) {
          return
        }

        if (import.meta.server && to.redirectedFrom && to.fullPath !== initialURL) {
          await nuxtApp.runWithContext(() => navigateTo(to.fullPath || '/'))
        }
      })
    }

    // vue-router logs a navigation failure to the console when no error handler is registered
    router.onError(async (_error, to) => {
      endNavigation(to)
      await nuxtApp.callHook('page:loading:end')
    })

    try {
      if (import.meta.server) {
        await router.push(initialURL)
      }
      await router.isReady()
    } catch (error: any) {
      // We'll catch 404s here
      await _showErrorUnlessCrawler(nuxtApp, error)
    }

    // #4920, #4982
    const resolvedInitialRoute = import.meta.client && initialURL !== router.currentRoute.value.fullPath
      ? router.resolve(initialURL)
      : router.currentRoute.value
    if (import.meta.client) {
      initialRoute = resolvedInitialRoute
    }

    // snapshot the starting route so a plugin that calls `navigateTo`
    // during `applyPlugins` is not clobbered later on
    const prePluginRoutePath = import.meta.client ? router.currentRoute.value.fullPath : ''

    // Detect if we're hydrating a prerendered page that doesn't match the current URL
    // (for example, if the browser URL has different query params than the
    // prerendered payload).
    const hasDeferredRoute = import.meta.client
      && nuxtApp.isHydrating
      && nuxtApp.payload.prerenderedAt !== undefined
      && nuxtApp.payload.path
      && initialURL.replace(PATH_TRAILING_SLASH_RE, '') !== nuxtApp.payload.path.replace(PATH_TRAILING_SLASH_RE, '')
      && isSamePath(router.currentRoute.value.path, nuxtApp.payload.path)

    syncCurrentRoute()

    if (import.meta.server && nuxtApp.ssrContext?.islandContext && !isServerPage) {
      // we don't need to handle middleware or redirections for non-page islands
      return { provide: { router } }
    }

    // Reflect the target route in the URL (matching SSR) so the back button
    // returns to the previous page after a fatal middleware error (#19954).
    function pushErroredRoute (to: { fullPath: string }) {
      if (import.meta.client && !nuxtApp.isHydrating && to.fullPath !== createCurrentLocation(routerBase, window.location)) {
        history.push(to.fullPath)
      }
    }

    // Routes served under a `noScripts` route rule must be loaded as full
    // documents: a client-side navigation would render them with (and keep
    // alive) the JavaScript they are meant to be served without
    if (import.meta.client) {
      router.beforeEach((to) => {
        if (nuxtApp.isHydrating) { return }
        if (getRouteRules({ path: to.path }).noScripts) {
          window.location.assign(router.resolve(to.fullPath).href)
          return false
        }
      })
    }

    if (import.meta.client && serverPathFallback && !hashMode) {
      router.beforeResolve((to) => {
        // never reload the path this document was served for, so an SPA fallback cannot loop
        if (to.matched.length || isSamePath(to.path, documentPath)) { return }
        const documentLocation = documentURL()
        const url = new URL(withBase(to.fullPath, routerBase), documentLocation)
        if (url.origin === documentLocation.origin) {
          window.location.assign(url)
          return false
        }
      })
    }

    const initialLayout = nuxtApp.payload.state._layout
    let runningMiddleware = 0
    router.beforeEach(async (to, from) => {
      if (import.meta.server) {
        return runMiddleware(to, from)
      }
      runningMiddleware++
      try {
        return await runMiddleware(to, from)
      } finally {
        if (--runningMiddleware === 0) {
          delete nuxtApp._processingMiddleware
        }
      }
    })

    async function runMiddleware (to: RouteLocationNormalized, from: RouteLocationNormalized): Promise<NavigationGuardReturn> {
      await nuxtApp.callHook('page:loading:start')
      to.meta = reactive(to.meta)
      if (nuxtApp.isHydrating && initialLayout && !isReadonly(to.meta.layout)) {
        to.meta.layout = initialLayout
      }
      nuxtApp._processingMiddleware = true
      nuxtApp._middlewareTo = to

      if (import.meta.client || !nuxtApp.ssrContext?.islandContext || isServerPage) {
        type MiddlewareDef = string | RouteMiddleware
        const middlewareEntries = new Set<MiddlewareDef>([...globalMiddleware, ...nuxtApp._middleware.global])
        for (const component of to.matched) {
          const componentMiddleware = component.meta.middleware as MiddlewareDef | MiddlewareDef[]
          if (!componentMiddleware) { continue }
          for (const entry of toArray(componentMiddleware)) {
            middlewareEntries.add(entry)
          }
        }

        const routeRules = getRouteRules({ path: to.path })

        if (routeRules.appMiddleware) {
          for (const key in routeRules.appMiddleware) {
            if (routeRules.appMiddleware[key]) {
              middlewareEntries.add(key)
            } else {
              middlewareEntries.delete(key)
            }
          }
        }

        for (const entry of middlewareEntries) {
          const middleware: RouteMiddleware = typeof entry === 'string' ? nuxtApp._middleware.named[entry] || await namedMiddleware[entry]?.().then((r: any) => r.default || r) : entry

          if (!middleware) {
            throw navigationDiagnostics.NUXT_E2004({
              entry: String(entry),
              validMiddleware: import.meta.dev ? Object.keys(namedMiddleware) : undefined,
            })
          }

          try {
            if (import.meta.dev) {
              nuxtApp._processingMiddleware = (middleware as any)._path || (typeof entry === 'string' ? entry : true)
            }
            const run = () => nuxtApp.runWithContext(() => middleware(to, from))
            const result = await (import.meta.server && tracingChannelNuxt
              ? traceAsync('nuxt.middleware', {
                  middleware: {
                    name: typeof entry === 'string' ? entry : (middleware as any)._name as string | undefined || middleware.name || undefined,
                    path: (middleware as any)._path as string | undefined,
                    global: typeof entry !== 'string' && (globalMiddleware.includes(entry) || nuxtApp._middleware.global.includes(entry)),
                  },
                }, run)
              : run())
            if (import.meta.server || (!nuxtApp.payload.serverRendered && nuxtApp.isHydrating)) {
              if (result === false || result instanceof Error) {
                const error = result || createError({
                  status: 404,
                  statusText: `Page Not Found: ${initialURL}`,
                })
                await nuxtApp.runWithContext(() => showError(error))
                return false
              }
            }

            if (result === true) { continue }
            if (result === false) {
              return result
            }
            if (result) {
              if (isNuxtError(result) && result.fatal) {
                await nuxtApp.runWithContext(() => showError(result))
                pushErroredRoute(to)
              }
              return result
            }
          } catch (err: any) {
            const error = createErrorFromThrown(err)
            if (error.fatal) {
              await nuxtApp.runWithContext(() => showError(error))
              pushErroredRoute(to)
            }
            return error
          }
        }
      }
    }

    if (isServerPage) {
      // validate that a server page is rendering the correct url
      router.beforeResolve((to) => {
        const expected = pageIslandRoutes[nuxtApp.ssrContext!.islandContext!.name]
        const matched = expected && to.matched.some(m => (m.components?.default as any)?.__nuxt_island === expected)
        if (!matched) {
          nuxtApp.ssrContext!['~renderResponse'] = new Response(null, {
            status: 400,
            statusText: 'Invalid island request path',
          })
          return false
        }
      })
    }

    router.afterEach((to, _from, failure) => {
      if (to.matched.length === 0 && !error.value && !isNavigationFailure(failure, NavigationFailureType.aborted | NavigationFailureType.cancelled)) {
        return nuxtApp.runWithContext(() => showError(createError({
          status: 404,
          fatal: false,
          statusText: `Page not found: ${to.fullPath}`,
          data: {
            path: to.fullPath,
          },
        })))
      }
    })

    nuxtApp.hooks.hookOnce('app:created', async () => {
      try {
        if ('name' in resolvedInitialRoute) {
          // clear the resolved route name so `router.replace` re-resolves it
          ;(resolvedInitialRoute as { name: unknown }).name = undefined
        }

        // respect a plugin that navigated away during boot
        const pluginNavigatedAway = import.meta.client && router.currentRoute.value.fullPath !== prePluginRoutePath

        if (pluginNavigatedAway) {
          // we don't need to push the previous route
        } else if (hasDeferredRoute) {
          // Hydrate against the query-less prerendered route to avoid a mismatch, then restore the
          // real route once the page has hydrated.
          const payloadRoute = router.resolve(nuxtApp.payload.path!)
          if ('name' in payloadRoute) {
            ;(payloadRoute as { name: unknown }).name = undefined
          }
          await router.replace({ ...payloadRoute, force: true })

          const restoreDeferredRoute = () => {
            if (!nuxtApp['~restoreDeferredRoute']) { return }
            nuxtApp['~restoreDeferredRoute'] = undefined
            // Assign synchronously: `router.replace` only finalises `currentRoute` a microtask
            // later, after mounted hooks flush. Resolve fresh so `route.name` survives.
            const currentRoute = router.currentRoute as Ref<EXPERIMENTAL_RouteLocationNormalized>
            const restoredRoute = router.resolve(initialURL) as EXPERIMENTAL_RouteLocationNormalized
            // Keep the hydrated meta, e.g. a layout set via `setPageLayout` in middleware (#36429)
            if (restoredRoute.matched.at(-1) === currentRoute.value.matched.at(-1)) {
              restoredRoute.meta = currentRoute.value.meta
            }
            currentRoute.value = restoredRoute
            syncCurrentRoute()
            router.replace({ ...resolvedInitialRoute, force: true }).catch(() => {})
          }
          // `<NuxtPage>` calls this before its mounted hooks flush; the hook is the fallback when
          // there is no page to render.
          nuxtApp['~restoreDeferredRoute'] = restoreDeferredRoute
          nuxtApp.hooks.hookOnce('app:suspense:resolve', restoreDeferredRoute)
        } else {
          await router.replace({
            ...resolvedInitialRoute,
            force: true,
          })
        }
        // reset scroll behavior to initial value
        // eslint-disable-next-line @typescript-eslint/no-deprecated
        router.options.scrollBehavior = customScrollBehavior
      } catch (error: any) {
        // We'll catch middleware errors or deliberate exceptions here
        await _showErrorUnlessCrawler(nuxtApp, error)
      }
    })

    return { provide: { router } }
  },
})

function isSameQuery (a: RouteLocationNormalized['query'], b: RouteLocationNormalized['query']): boolean {
  const keysA = Object.keys(a)
  if (keysA.length !== Object.keys(b).length) { return false }
  for (const key of keysA) {
    if (!(key in b)) { return false }
    const valA = toArray(a[key])
    const valB = toArray(b[key])
    if (valA.length !== valB.length || valA.some((v, i) => v !== valB[i])) { return false }
  }
  return true
}
