import type { Ref } from 'vue'
import { computed, defineComponent, h, isReadonly, reactive } from 'vue'
import { isEqual, joinURL, parseQuery, stringifyParsedURL, stringifyQuery, withoutBase } from 'ufo'
import { defineNuxtPlugin } from '../nuxt'
import type { ObjectPlugin, Plugin } from '../nuxt'
import { getRouteRules } from '../composables/manifest'
import { checkRedirectChain } from '../utils/redirect-loop'
import { clearError, createError, showError } from '../composables/error'
import { encodeRoutePath, navigateTo } from '../composables/router'
import type { RouteMiddleware } from '../composables/router'
import { navigationDiagnostics } from '../diagnostics/navigation'
import { isAbsoluteHref, isRootedPath, sanitizeAnchorHref } from '../utils'

import { globalMiddleware } from '#build/middleware'
import { baseURL as appBaseURL } from '#internal/nuxt/paths'
import { tracingChannelNuxt } from '#build/nuxt.config.mjs'
import { traceAsync } from '../internal/tracing'
import { documentURL } from '../internal/location'

interface Route {
  /** Percentage encoded pathname section of the URL. */
  path: string
  /** The whole location including the `search` and `hash`. */
  fullPath: string
  /** Object representation of the `search` property of the current location. */
  query: Record<string, any>
  /** Hash of the current location. If present, starts with a `#`. */
  hash: string
  /** Name of the matched record */
  name: string | null | undefined
  /** Object of decoded params extracted from the `path`. */
  params: Record<string, any>
  /**
   * The location we were initially trying to access before ending up
   * on the current location.
   */
  redirectedFrom: Route | undefined
  /** Merged `meta` properties from all of the matched route records. */
  meta: Record<string, any>
  /** compatibility type for vue-router */
  matched: never[]
  /** Location to use as an anchor `href`, or `null` when it would not be safe to render. */
  href: string | null
}

// characters the `URL` parser leaves untouched in a pathname
const LITERAL_PATH_RE = /^\/[\w\-./~!$&'()*+,;=:@]*$/

/** Split a rooted path as the `URL` parser would, or `undefined` if it needs the parser. */
function splitLiteralPath (fullPath: string) {
  const hashIndex = fullPath.indexOf('#')
  const withoutHash = hashIndex === -1 ? fullPath : fullPath.slice(0, hashIndex)
  const searchIndex = withoutHash.indexOf('?')
  const path = searchIndex === -1 ? withoutHash : withoutHash.slice(0, searchIndex)
  if (path.includes('/.') || !LITERAL_PATH_RE.test(path)) {
    return
  }
  return {
    path,
    search: searchIndex === -1 ? '' : withoutHash.slice(searchIndex),
    // the parser reports no hash for a bare trailing `#`
    hash: hashIndex === -1 || hashIndex === fullPath.length - 1 ? '' : fullPath.slice(hashIndex),
  }
}

function getRouteFromPath (fullPath: string | Partial<Route>, baseURL: string = '/') {
  const route = fullPath && typeof fullPath === 'object' ? fullPath : {}

  if (typeof fullPath === 'object') {
    fullPath = stringifyParsedURL({
      pathname: fullPath.path || '',
      search: stringifyQuery(fullPath.query || {}),
      hash: fullPath.hash || '',
    })
  }

  const isRooted = isRootedPath(fullPath)
  let parts = isRooted ? splitLiteralPath(fullPath) : undefined
  if (!parts) {
    const url = new URL(fullPath, import.meta.client ? documentURL() : 'http://localhost')
    parts = { path: url.pathname, search: url.search, hash: url.hash }
  }

  return {
    path: parts.path,
    fullPath,
    query: parts.search ? parseQuery(parts.search) : {},
    hash: parts.hash,
    // stub properties for compat with vue-router
    params: route.params || {},
    name: undefined,
    matched: route.matched || [],
    redirectedFrom: undefined,
    meta: route.meta || {},
    href: isRooted ? (baseURL === '/' ? fullPath : joinURL(baseURL, fullPath)) : sanitizeAnchorHref(fullPath),
  }
}

type RouteGuardReturn = void | Error | string | boolean

interface RouteGuard {
  (to: Route, from: Route): RouteGuardReturn | Promise<RouteGuardReturn>
}

interface RouterHooks {
  'resolve:before': (to: Route, from: Route) => RouteGuardReturn | Promise<RouteGuardReturn>
  'navigate:before': (to: Route, from: Route) => RouteGuardReturn | Promise<RouteGuardReturn>
  'navigate:after': (to: Route, from: Route) => void | Promise<void>
  'error': (err: any) => void | Promise<void>
}

interface Router {
  currentRoute: Ref<Route>
  isReady: () => Promise<void>
  options: Record<string, unknown>
  install: () => Promise<void>
  // Navigation
  push: (url: string) => Promise<void>
  replace: (url: string) => Promise<void>
  back: () => void
  go: (delta: number) => void
  forward: () => void
  // Guards
  beforeResolve: (guard: RouterHooks['resolve:before']) => () => void
  beforeEach: (guard: RouterHooks['navigate:before']) => () => void
  afterEach: (guard: RouterHooks['navigate:after']) => () => void
  onError: (handler: RouterHooks['error']) => () => void
  // Routes
  resolve: (url: string | Partial<Route>) => Route
  addRoute: (parentName: string, route: Route) => void
  getRoutes: () => any[]
  hasRoute: (name: string) => boolean
  removeRoute: (name: string) => void
}

const plugin: Plugin<{ route: Route, router: Router }> & ObjectPlugin<{ route: Route, router: Router }> = defineNuxtPlugin<{ route: Route, router: Router }>({
  name: 'nuxt:router',
  enforce: 'pre',
  setup (nuxtApp) {
    const initialURL = import.meta.client
      ? withoutBase(window.location.pathname, appBaseURL()) + window.location.search + window.location.hash
      : nuxtApp.ssrContext!.url

    const routes: Route[] = []

    const hooks: { [key in keyof RouterHooks]: RouterHooks[key][] } = {
      'navigate:before': [],
      'resolve:before': [],
      'navigate:after': [],
      'error': [],
    }

    const registerHook = <T extends keyof RouterHooks> (hook: T, guard: RouterHooks[T]) => {
      hooks[hook].push(guard)
      return () => {
        const index = hooks[hook].indexOf(guard)
        if (index !== -1) { hooks[hook].splice(index, 1) }
      }
    }
    const baseURL = appBaseURL()

    const route: Route = reactive(getRouteFromPath(initialURL, baseURL))
    let navigationCounter = 0
    async function handleNavigation (url: string | Partial<Route>, replace?: boolean, redirectChain?: Set<string>): Promise<void> {
      const navigationId = ++navigationCounter
      try {
        // Resolve route
        const to = getRouteFromPath(url, baseURL)

        if ((import.meta.server || import.meta.dev) && redirectChain) {
          checkRedirectChain(redirectChain, to.fullPath)
        }

        // Run beforeEach hooks, bailing if a later navigation supersedes this one (#31762)
        for (const middleware of hooks['navigate:before']) {
          const result = await middleware(to, route)
          if (navigationId !== navigationCounter) { return }
          // Cancel navigation
          if (result === false || result instanceof Error) { return }
          // Redirect
          if (typeof result === 'string' && result.length) {
            if (import.meta.server || import.meta.dev) {
              return await handleNavigation(result, true, redirectChain ?? new Set<string>())
            }
            return await handleNavigation(result, true)
          }
        }

        for (const handler of hooks['resolve:before']) {
          await handler(to, route)
          if (navigationId !== navigationCounter) { return }
        }
        // Perform navigation
        Object.assign(route, to)
        if (import.meta.client) {
          window.history[replace ? 'replaceState' : 'pushState']({}, '', joinURL(baseURL, to.fullPath))
          if (!nuxtApp.isHydrating) {
            // Clear any existing errors
            await nuxtApp.runWithContext(clearError)
          }
        }
        // Run afterEach hooks
        for (const middleware of hooks['navigate:after']) {
          await middleware(to, route)
        }
      } catch (err: any) {
        if (import.meta.server) {
          const normalized = createError(err)
          if (normalized.fatal) {
            await nuxtApp.runWithContext(() => showError(normalized))
          }
        }

        if (import.meta.dev && !hooks.error.length) {
          navigationDiagnostics.NUXT_E2009({ cause: err })
        }

        for (const handler of hooks.error) {
          await handler(err)
        }
      } finally {
        if (navigationId === navigationCounter) {
          delete nuxtApp._middlewareTo
          if (import.meta.server) {
            delete nuxtApp._processingMiddleware
          }
        }
      }
    }

    const currentRoute = computed(() => route)

    const router: Router = {
      currentRoute,
      isReady: () => Promise.resolve(),
      // These options provide a similar API to vue-router but have no effect
      options: {},
      install: () => Promise.resolve(),
      // Navigation
      push: (url: string) => handleNavigation(url, false),
      replace: (url: string) => handleNavigation(url, true),
      back: () => window.history.go(-1),
      go: (delta: number) => window.history.go(delta),
      forward: () => window.history.go(1),
      // Guards
      beforeResolve: (guard: RouterHooks['resolve:before']) => registerHook('resolve:before', guard),
      beforeEach: (guard: RouterHooks['navigate:before']) => registerHook('navigate:before', guard),
      afterEach: (guard: RouterHooks['navigate:after']) => registerHook('navigate:after', guard),
      onError: (handler: RouterHooks['error']) => registerHook('error', handler),
      // Routes
      resolve: (url: string | Partial<Route>) => getRouteFromPath(url, baseURL),
      addRoute: (parentName: string, route: Route) => { routes.push(route) },
      getRoutes: () => routes,
      hasRoute: (name: string) => routes.some(route => route.name === name),
      removeRoute: (name: string) => {
        const index = routes.findIndex(route => route.name === name)
        if (index !== -1) {
          routes.splice(index, 1)
        }
      },
    }

    nuxtApp.vueApp.component('RouterLink', defineComponent({
      functional: true,
      props: {
        to: {
          type: String,
          required: true,
        },
        custom: Boolean,
        replace: Boolean,
        // Not implemented
        activeClass: String,
        exactActiveClass: String,
        ariaCurrentValue: String,
      },
      setup: (props, { slots }) => {
        const navigate = () => handleNavigation(props.to!, props.replace)
        const resolved = computed(() => router.resolve(props.to!))
        const isExternal = computed(() => isAbsoluteHref(props.to!))
        return () => {
          const href = resolved.value.href
          if (props.custom) {
            return slots.default?.({ href, navigate, route: resolved.value })
          }
          if (isExternal.value) {
            return h('a', { href }, slots)
          }
          return h('a', { href, onClick: (e: MouseEvent) => { e.preventDefault(); return navigate() } }, slots)
        }
      },
    }))

    if (import.meta.client) {
      window.addEventListener('popstate', (event) => {
        const location = (event.target as Window).location
        router.replace(withoutBase(location.pathname, baseURL) + location.search + location.hash)
      })
    }

    // @ts-expect-error vue-router types diverge from our Route type above
    nuxtApp._route = route

    // Handle middleware
    nuxtApp._middleware ||= {
      global: [],
      named: Object.create(null),
    }

    const initialLayout = nuxtApp.payload.state._layout
    const initialLayoutProps = nuxtApp.payload.state._layoutProps
    nuxtApp.hooks.hookOnce('app:created', async () => {
      let runningMiddleware = 0
      async function runMiddleware (to: Route, from: Route): Promise<RouteGuardReturn> {
        to.meta = reactive(to.meta || {})
        if (nuxtApp.isHydrating && initialLayout && !isReadonly(to.meta.layout)) {
          to.meta.layout = initialLayout
          to.meta.layoutProps = initialLayoutProps
        }
        nuxtApp._processingMiddleware = true
        nuxtApp._middlewareTo = to

        if (import.meta.client || !nuxtApp.ssrContext?.islandContext) {
          const middlewareEntries = new Set<RouteGuard>([...globalMiddleware, ...nuxtApp._middleware.global])

          const routeRules = getRouteRules({ path: to.path })
          if (routeRules.appMiddleware) {
            for (const key in routeRules.appMiddleware) {
              const guard = nuxtApp._middleware.named[key] as RouteGuard | undefined
              if (!guard) { continue }

              if (routeRules.appMiddleware[key]) {
                middlewareEntries.add(guard)
              } else {
                middlewareEntries.delete(guard)
              }
            }
          }

          for (const middleware of middlewareEntries) {
            if (import.meta.dev) {
              nuxtApp._processingMiddleware = (middleware as any)._path || true
            }
            const run = () => nuxtApp.runWithContext(() => middleware(to, from))
            const result = await (import.meta.server && tracingChannelNuxt
              ? traceAsync('nuxt.middleware', {
                  middleware: {
                    name: (middleware as any)._name as string | undefined || middleware.name || undefined,
                    path: (middleware as any)._path as string | undefined,
                    global: globalMiddleware.includes(middleware) || nuxtApp._middleware.global.includes(middleware as RouteMiddleware),
                  },
                }, run)
              : run())
            if (import.meta.server) {
              if (result === false || result instanceof Error) {
                const error = result || createError({
                  status: 404,
                  statusText: `Page Not Found: ${initialURL}`,
                  data: {
                    path: initialURL,
                  },
                })
                delete nuxtApp._processingMiddleware
                delete nuxtApp._middlewareTo
                return nuxtApp.runWithContext(() => showError(error))
              }
            }
            if (result === true) { continue }
            if (result || result === false) { return result }
          }
        }
      }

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

      if (import.meta.server) {
        router.afterEach(() => {
          delete nuxtApp._processingMiddleware
          delete nuxtApp._middlewareTo
        })
      }

      await router.replace(initialURL)
      if (!isEqual(route.fullPath, initialURL)) {
        if (import.meta.server) {
          await nuxtApp.runWithContext(() => navigateTo(route.fullPath))
        } else if (!nuxtApp._processingMiddleware) {
          await router.push(encodeRoutePath(route.fullPath))
        }
      }
    })

    return {
      provide: {
        route,
        router,
      },
    }
  },
})

export default plugin
