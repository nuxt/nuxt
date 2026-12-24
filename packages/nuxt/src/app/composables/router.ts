import { getCurrentInstance, getCurrentScope, hasInjectionContext, inject, onActivated, onDeactivated, onScopeDispose } from 'vue'
import type { ComponentInternalInstance, ComputedRef, EffectScope } from 'vue'
import type { NavigationFailure, NavigationGuard, NavigationGuardReturn, RouteLocationNormalized, RouteLocationRaw, RouteRecordNormalized, Router, useRoute as _useRoute, useRouter as _useRouter } from 'vue-router'
import { decodePath, joinURL, parseURL, stringifyParsedURL } from 'ufo'

import type { NuxtLayouts } from '../../pages/runtime/composables'

import { isInComponentSetup, tryUseNuxtApp, useNuxtApp } from '../nuxt'
import { PageRouteSymbol } from '../components/injections'
import { sanitizeStatusCode } from '../utils/http-status'
import { untrack } from '../utils/untrack'
import { getScriptProtocol, getUserTrace, isAbsoluteHref } from '../utils'
import type { NuxtError } from './error'
import { createError, showError } from './error'
import { navigationDiagnostics } from '../diagnostics/navigation'
import { navigateToDefaults, tracingChannelNuxt } from '#build/nuxt.config.mjs'
import { baseURL } from '#internal/nuxt/paths'
import type { MakeSerializableObject } from '../../pages/runtime/utils'

import { matchedRouteKey, parseQuery, stringifyQuery } from '#build/pages'

/**
 * Augmented by Nuxt with the router methods that `experimental.staticRoutes` or
 * `experimental.early404` remove from the router returned by `useRouter`, as the
 * route table they change is fixed at build time.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface RemovedRouterMethods {}

type NuxtUseRouter = keyof RemovedRouterMethods extends never
  ? typeof _useRouter
  : () => Router & { [K in keyof RemovedRouterMethods & keyof Router]: never }

/** @since 3.0.0 */
export const useRouter: NuxtUseRouter = (() => {
  return useNuxtApp()?.$router as unknown as Router
}) as unknown as NuxtUseRouter

/**
 * Whether the current effect scope is (a descendant of) the component instance's scope.
 * A detached scope (e.g. `createSharedComposable`) outlives the component, so the
 * per-page route injected there would freeze after navigation (#18903).
 */
function getParentScope (scope: EffectScope): EffectScope | undefined {
  // Vue <= 3.5 tracks the parent scope directly; Vue >= 3.6 links it as the scope's sole subscriber.
  const internal = scope as EffectScope & { parent?: EffectScope, subs?: { sub?: EffectScope } }
  return internal.parent ?? internal.subs?.sub
}

function isScopeWithinInstance (instance: ComponentInternalInstance): boolean {
  // `scope` and the scope-parent linkage are internal to vue
  const instanceScope = (instance as ComponentInternalInstance & { scope: EffectScope }).scope
  let scope: EffectScope | undefined = getCurrentScope()
  while (scope) {
    if (scope === instanceScope) { return true }
    scope = getParentScope(scope)
  }
  return false
}

/** @since 3.0.0 */
export const useRoute: typeof _useRoute = (() => {
  const nuxtApp = useNuxtApp()
  if (import.meta.dev && !getCurrentInstance() && isProcessingMiddleware()) {
    if (!isInComponentSetup(nuxtApp)) {
      const middleware = nuxtApp._processingMiddleware
      const trace = getUserTrace().map(({ source, line, column }) => `at ${source}:${line}:${column}`).join('\n')
      navigationDiagnostics.NUXT_E2005({ middleware: typeof middleware === 'string' ? middleware : undefined, trace })
    }
  }
  if (hasInjectionContext()) {
    const instance = getCurrentInstance()
    if (!instance || isScopeWithinInstance(instance)) {
      return inject(PageRouteSymbol, nuxtApp._route)
    }
  }
  return nuxtApp._route
}) as unknown as typeof _useRoute

/**
 * The matched route record rendered by the component that is registering a guard.
 * Returns `undefined` outside a component setup, where the guard keeps its global behaviour.
 */
function useMatchedRouteRecord (): { matched: ComputedRef<RouteRecordNormalized | undefined> | undefined, isActive: () => boolean } {
  const matched = matchedRouteKey && hasInjectionContext()
    ? inject<ComputedRef<RouteRecordNormalized | undefined> | undefined>(matchedRouteKey, undefined)
    : undefined
  // A kept-alive page stays mounted after it is deactivated, and its injected record
  // then follows the page currently displayed. Skip its guards while it is inactive.
  let active = true
  if (getCurrentInstance()) {
    onActivated(() => { active = true })
    onDeactivated(() => { active = false })
  }
  return { matched, isActive: () => active }
}

function isSameRouteRecord (a: RouteRecordNormalized, b: RouteRecordNormalized): boolean {
  const left = a.aliasOf || a
  const right = b.aliasOf || b
  if (left === right) { return true }
  // experimental.staticRoutes provides a shallow clone of the matched record on the server.
  return left.path === right.path && left.name === right.name && left.components === right.components
}

function matchesRecord (route: RouteLocationNormalized, record: RouteRecordNormalized): boolean {
  return route.matched.some(matched => isSameRouteRecord(matched, record))
}

/**
 * Runs an in-component guard from a global `beforeEach` hook.
 * The hook takes two arguments so Vue Router treats its return value as the guard result.
 * A guard that uses the legacy `next` callback is supported by turning the `next` argument into that return value.
 */
async function runRouteGuard (guard: NavigationGuard, to: RouteLocationNormalized, from: RouteLocationNormalized): Promise<NavigationGuardReturn | void> {
  if (guard.length < 3) {
    const result = await guard(to, from, (() => {}) as never)
    return result
  }
  // Legacy guards declare next. Vue Router waits until next is called, even if the guard returns first.
  return new Promise<NavigationGuardReturn | void>((resolve, reject) => {
    let called = false
    const next = ((arg?: unknown) => {
      if (called) { return }
      called = true
      if (arg instanceof Error) {
        reject(arg)
      } else if (arg === false) {
        resolve(false)
      } else {
        resolve(arg === undefined || arg === true ? undefined : arg as NavigationGuardReturn)
      }
    }) as Parameters<NavigationGuard>[2]
    let result: ReturnType<NavigationGuard>
    try {
      result = guard(to, from, next)
    } catch (error) {
      reject(error)
      return
    }
    Promise.resolve(result).then(undefined, reject)
  })
}

/** @since 3.0.0 */
export const onBeforeRouteLeave = (guard: NavigationGuard): void => {
  const { matched, isActive } = useMatchedRouteRecord()
  const unsubscribe = useRouter().beforeEach((to, from) => {
    if (to === from || !isActive()) { return }
    // Only run when the route record of this component is left, not on navigations that reuse it.
    const record = matched?.value
    if (record && (!matchesRecord(from, record) || matchesRecord(to, record))) { return }
    return runRouteGuard(guard, to, from)
  })
  onScopeDispose(unsubscribe)
}

/** @since 3.0.0 */
export const onBeforeRouteUpdate = (guard: NavigationGuard): void => {
  const { matched, isActive } = useMatchedRouteRecord()
  const unsubscribe = useRouter().beforeEach((to, from) => {
    if (!isActive()) { return }
    // Only run when the route record of this component stays matched, i.e. the component is reused.
    const record = matched?.value
    if (record && (!matchesRecord(from, record) || !matchesRecord(to, record))) { return }
    return runRouteGuard(guard, to, from)
  })
  onScopeDispose(unsubscribe)
}

export interface RouteMiddleware {
  (to: RouteLocationNormalized, from: RouteLocationNormalized): ReturnType<NavigationGuard>
}

/** @since 3.0.0 */
/* @__NO_SIDE_EFFECTS__ */
export function defineNuxtRouteMiddleware (middleware: RouteMiddleware): RouteMiddleware {
  return middleware
}

export interface AddRouteMiddlewareOptions {
  global?: boolean
}

interface AddRouteMiddleware {
  (name: string, middleware: RouteMiddleware, options?: AddRouteMiddlewareOptions): () => void
  (middleware: RouteMiddleware): () => void
}

const noop = () => {}

/**
 * Register a route middleware at runtime.
 * @returns a function that unregisters the middleware again
 * @since 3.0.0
 */
export const addRouteMiddleware: AddRouteMiddleware = (name: string | RouteMiddleware, middleware?: RouteMiddleware, options: AddRouteMiddlewareOptions = {}) => {
  const nuxtApp = useNuxtApp()
  const global = options.global || typeof name !== 'string'
  const mw = typeof name !== 'string' ? name : middleware
  if (!mw) {
    navigationDiagnostics.NUXT_E2006({ cause: name })
    return noop
  }
  if (global) {
    if (import.meta.server && tracingChannelNuxt && typeof name === 'string') {
      Object.defineProperty(mw, '_name', { value: name, configurable: true })
    }
    const middlewares = nuxtApp._middleware.global
    middlewares.push(mw)
    let registered = true
    return () => {
      if (!registered) { return }
      registered = false
      const index = middlewares.lastIndexOf(mw)
      if (index !== -1) { middlewares.splice(index, 1) }
    }
  }
  const named = nuxtApp._middleware.named
  named[name] = mw
  let registered = true
  return () => {
    if (!registered) { return }
    registered = false
    if (named[name] === mw) {
      delete named[name]
    }
  }
}

/** @since 3.0.0 */
const isProcessingMiddleware = () => {
  try {
    if (useNuxtApp()._processingMiddleware) {
      return true
    }
  } catch {
    return false
  }
  return false
}

const isNavigationPending = () => {
  const nuxtApp = tryUseNuxtApp()
  return !!(nuxtApp?._processingMiddleware || nuxtApp?._middlewareTo)
}

// Conditional types, either one or other
type Without<T, U> = { [P in Exclude<keyof T, keyof U>]?: never }
type XOR<T, U> = (T | U) extends object ? (Without<T, U> & U) | (Without<U, T> & T) : T | U

export type OpenWindowFeatures = {
  popup?: boolean
  noopener?: boolean
  noreferrer?: boolean
} & XOR<{ width?: number }, { innerWidth?: number }>
  & XOR<{ height?: number }, { innerHeight?: number }>
  & XOR<{ left?: number }, { screenX?: number }>
  & XOR<{ top?: number }, { screenY?: number }>

export type OpenOptions = {
  target?: '_blank' | '_parent' | '_self' | '_top' | (string & {})
  windowFeatures?: OpenWindowFeatures
}

export interface NavigateToOptions {
  /**
   * Whether or not the given route should replace the current route in the navigation history, rather than push it.
   */
  replace?: boolean
  /**
   * The status code to emit with the navigation. Defaults to `302 Found` when used on server side redirects.
   */
  redirectCode?: number
  /**
   * Whether or not the given route is a website/resource from a different origin. By default, navigating to external resources without setting `external: true` would result in an error.
   */
  external?: boolean
  open?: OpenOptions
}

const HTML_ATTR_UNSAFE_RE = /[&"'<>]/g
const HTML_ATTR_ENCODE_MAP: Record<string, string> = {
  '&': '&amp;',
  '"': '&quot;',
  '\'': '&#x27;',
  '<': '&lt;',
  '>': '&gt;',
}
function encodeForHtmlAttr (value: string): string {
  return value.replace(HTML_ATTR_UNSAFE_RE, c => HTML_ATTR_ENCODE_MAP[c]!)
}

/**
 * A helper that aids in programmatic navigation within your Nuxt application.
 *
 * Can be called on the server and on the client, within pages, route middleware, plugins, and more.
 * @param {RouteLocationRaw | undefined | null} [to] - The route to navigate to. Accepts a route object, string path, `undefined`, or `null`. Defaults to '/'.
 * @param {NavigateToOptions} [options] - Optional customization for controlling the behavior of the navigation.
 * @returns {Promise<void | NavigationFailure | false> | false | void} The navigation result, which varies depending on context and options.
 * @see https://nuxt.com/docs/5.x/api/utils/navigate-to
 * @since 3.0.0
 */
export function navigateTo (to: RouteLocationRaw | undefined | null, options?: NavigateToOptions): Promise<void | NavigationFailure | false> | false | void
export function navigateTo (to: RouteLocationRaw | undefined | null, options?: NavigateToOptions): Promise<void | NavigationFailure | false> | false | void | RouteLocationRaw {
  to ||= '/'

  const isPathForm = typeof to === 'string' || 'path' in to
  const toPath = typeof to === 'string' ? to : 'path' in to ? resolveRouteObject(to) : useRouter().resolve(to).href

  // Early open handler
  if (options?.open) {
    const protocol = getScriptProtocol(toPath)
    if (protocol !== null) {
      throw navigationDiagnostics.NUXT_E2002({ toPath, protocol })
    }
    if (!options.external && isAbsoluteHref(toPath)) {
      throw navigationDiagnostics.NUXT_E2001({ toPath })
    }

    if (import.meta.server) {
      return Promise.resolve()
    }

    // route objects with a `name` are already resolved against the router base by `router.resolve`
    const isInternal = isPathForm && !isAbsoluteHref(toPath) && !toPath.startsWith('#')
    const openPath = isInternal ? joinURL(baseURL(), toPath) : toPath

    const { target = '_blank', windowFeatures = {} } = options.open

    const features: string[] = []
    for (const [feature, value] of Object.entries(windowFeatures)) {
      if (value !== undefined) {
        features.push(`${feature.toLowerCase()}=${value}`)
      }
    }
    if (navigateToDefaults.noopener && windowFeatures.noopener === undefined) {
      features.push('noopener=true')
    }

    const featuresString = features.join(', ')
    untrack(() => open(openPath, target, featuresString))
    return Promise.resolve()
  }

  const isExternalHost = isAbsoluteHref(toPath)
  const isExternal = options?.external || isExternalHost
  if (isExternal) {
    if (!options?.external) {
      throw navigationDiagnostics.NUXT_E2001({ toPath })
    }
    const protocol = getScriptProtocol(toPath)
    if (protocol !== null) {
      throw navigationDiagnostics.NUXT_E2002({ toPath, protocol })
    }
  }

  const inMiddleware = isProcessingMiddleware()

  // Early redirect on client-side
  if (import.meta.client && !isExternal && inMiddleware) {
    if (options?.replace) {
      if (typeof to === 'string') {
        const { pathname, search, hash } = parseURL(to)
        return {
          path: pathname,
          ...(search && { query: parseQuery(search) }),
          ...(hash && { hash }),
          replace: true,
        }
      }
      return { ...to, replace: true }
    }
    return to
  }

  const router = useRouter()

  const nuxtApp = useNuxtApp()

  if (import.meta.server) {
    if (nuxtApp.ssrContext) {
      const fullPath = typeof to === 'string' || isExternal ? toPath : router.resolve(to).fullPath || '/'
      let location = isExternal ? toPath : joinURL(baseURL(), fullPath)

      const redirect = async function (response: any) {
        const encodedHeader = encodeURL(location, isExternalHost)
        const encodedLoc = encodeForHtmlAttr(encodedHeader)

        nuxtApp.ssrContext!['~renderResponse'] = new Response(
          `<!DOCTYPE html><html><head><meta http-equiv="refresh" content="0; url=${encodedLoc}"></head></html>`,
          {
            status: sanitizeStatusCode(options?.redirectCode || 302, 302),
            headers: { location: encodedHeader },
          },
        )
        // TODO: consider deprecating in favour of `app:rendered` and removing
        await nuxtApp.callHook('app:redirected')
        return response
      }

      // We wait to perform the redirect last in case any other middleware will intercept the redirect
      // and redirect somewhere else instead.
      if (!isExternal && inMiddleware) {
        // vue-router normalises queries so in this case we need to resolve instead of directly comparing
        let expectedPath = fullPath
        if (typeof to === 'string' && toPath.includes('?')) {
          const target = router.resolve(to)
          expectedPath = router.resolve({ path: target.path, query: target.query, hash: target.hash }).fullPath || '/'
          location = joinURL(baseURL(), expectedPath)
        }
        router.afterEach(final => final.fullPath === expectedPath ? redirect(false) : undefined)
        return to
      }
      return redirect(!inMiddleware ? undefined : /* abort route navigation */ false)
    }
  }

  // Client-side redirection using vue-router
  if (isExternal) {
    if (nuxtApp._cookieWriters?.size) {
      untrack(() => {
        nuxtApp._cookieWriters!.forEach(write => write())
      })
    }
    window.addEventListener('pagehide', (event) => {
      if (!event.persisted) { nuxtApp._scope.stop() }
    }, { once: true })
    const replace = options?.replace
    untrack(() => {
      if (replace) {
        location.replace(toPath)
      } else {
        location.href = toPath
      }
    })
    // Within in a Nuxt route middleware handler
    if (inMiddleware) {
      // Abort navigation when app is hydrated
      if (!nuxtApp.isHydrating) {
        return false
      }
      // When app is hydrating (i.e. on page load), we don't want to abort navigation as
      // it would lead to a 404 error / page that's blinking before location changes.
      return new Promise(() => {})
    }
    return Promise.resolve()
  }

  // Encode the path portion of string locations so that decoded paths like
  // `/café` match vue-router's encoded route records.
  const encodedTo = typeof to === 'string' ? encodeRoutePath(to) : to
  return options?.replace ? router.replace(encodedTo) : router.push(encodedTo)
}

/**
 * Produces the render function returned from `setup()` when
 * `experimental.navigateToEarlyReturn` short-circuits after a successful navigation.
 *
 * The returned function renders a placeholder comment both as a client render function
 * and as an inline `ssrRender` (where it is called with a `push` function). On the server
 * it is also assigned to `instance.ssrRender`, because the server renderer prefers the
 * component's compiled `ssrRender` over a render function returned from `setup()`, and the
 * compiled template must not run against the empty setup state left by the early return.
 * @internal
 */
export function _navigateToEarlyReturn () {
  const render = (_ctx?: unknown, push?: unknown) => {
    if (typeof push === 'function') {
      push('<!---->')
      return
    }
    return null
  }
  if (import.meta.server) {
    const instance = getCurrentInstance() as (ComponentInternalInstance & { ssrRender?: typeof render }) | null
    if (instance) {
      instance.ssrRender = render
    }
  }
  return render
}

/**
 * This will abort navigation within a Nuxt route middleware handler.
 * @since 3.0.0
 */
export const abortNavigation = (err?: string | Partial<NuxtError>) => {
  if (import.meta.dev && !isNavigationPending()) {
    throw navigationDiagnostics.NUXT_E2003()
  }

  if (!err) { return false }

  err = createError(err)

  if (err.fatal) {
    useNuxtApp().runWithContext(() => showError(err))
  }

  throw err
}

/**
 * Sets the layout for the current page.
 * @since 3.0.0
 */
export const setPageLayout = <Layout extends keyof NuxtLayouts | false>(layout: unknown extends Layout ? string | false : Layout, props?: Layout extends keyof NuxtLayouts ? MakeSerializableObject<NuxtLayouts[Layout]> : never): void => {
  const nuxtApp = useNuxtApp()
  if (import.meta.server) {
    if (import.meta.dev && isInComponentSetup(nuxtApp) && nuxtApp.payload.state._layout !== layout) {
      navigationDiagnostics.NUXT_E2007()
    }
    nuxtApp.payload.state._layout = layout
    nuxtApp.payload.state._layoutProps = props
  }
  if (import.meta.dev && nuxtApp.isHydrating && nuxtApp.payload.serverRendered && nuxtApp.payload.state._layout !== layout) {
    navigationDiagnostics.NUXT_E2008()
  }
  const inMiddleware = isNavigationPending()
  const middlewareTo = import.meta.server && inMiddleware && nuxtApp._middlewareTo
  if (middlewareTo) {
    middlewareTo.meta.layout = layout as any
    middlewareTo.meta.layoutProps = props
  }
  if (inMiddleware || import.meta.server || nuxtApp.isHydrating) {
    const unsubscribe = useRouter().beforeResolve((to) => {
      to.meta.layout = layout as any
      to.meta.layoutProps = props
      unsubscribe()
    })
  }
  if (!inMiddleware) {
    const route = useRoute()
    route.meta.layout = layout as any
    route.meta.layoutProps = props
    if (import.meta.client) {
      const unsubscribe = useRouter().beforeResolve((to, from) => {
        if (to.path === from.path) {
          to.meta.layout = layout as any
          to.meta.layoutProps = props
        } else {
          unsubscribe()
        }
      })
      onScopeDispose(unsubscribe, true)
    }
  }
}

/**
 * @internal
 */
export function resolveRouteObject (to: Exclude<RouteLocationRaw, string>): string {
  const parsed = parseURL(to.path || '')
  const search = stringifyQuery({ ...(parsed.search && parseQuery(parsed.search)), ...to.query })
  parsed.search = search && '?' + search
  return stringifyParsedURL(parsed) + (to.hash || '')
}

/**
 * @internal
 */
export function encodeURL (location: string, isExternalHost = false): string {
  const url = new URL(location, 'http://localhost')
  if (!isExternalHost) {
    // Collapse leading slashes to keep the redirect same-origin (CWE-601).
    const pathname = url.pathname.replace(/^\/{2,}/, '/')
    return pathname + url.search + url.hash
  }
  if (location.startsWith('//')) {
    return url.toString().replace(url.protocol, '')
  }
  return url.toString()
}

/**
 * Encode the pathname of a route location string. Ensures decoded paths like
 * `/café` are percent-encoded to match vue-router's encoded route records.
 * Already-encoded paths are not double-encoded.
 * @internal
 */
export function encodeRoutePath (url: string): string {
  const parsed = parseURL(url)
  return encodeVueRouterPath(decodePath(parsed.pathname)) + parsed.search + parsed.hash
}

const ENC_PIPE_RE = /%7C/g
const ENC_BRACKET_OPEN_RE = /%5B/g
const ENC_BRACKET_CLOSE_RE = /%5D/g
const ENC_ENC_SLASH_RE = /%252F/gi
const HASH_RE = /#/g
const QUESTION_MARK_RE = /\?/g

/**
 * Apply vue-router's own path encoding, which leaves sub-delimiters like `&`
 * and `+` literal. This must stay in sync with `encodeVueRouterPath` in
 * `unrouting`, which encodes the route records we need to match against.
 */
function encodeVueRouterPath (value: string): string {
  return encodeURI(value)
    .replace(ENC_PIPE_RE, '|')
    .replace(ENC_BRACKET_OPEN_RE, '[')
    .replace(ENC_BRACKET_CLOSE_RE, ']')
    .replace(HASH_RE, '%23')
    .replace(QUESTION_MARK_RE, '%3F')
    .replace(ENC_ENC_SLASH_RE, '%2F')
}
