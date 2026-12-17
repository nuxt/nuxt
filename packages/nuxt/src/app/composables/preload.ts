import type { Component } from 'vue'
import type { RouteLocationRaw } from 'vue-router'
import type { EXPERIMENTAL_RouteRecordNormalized, EXPERIMENTAL_Router as Router } from 'vue-router/experimental'
import type { NuxtAppLiterals } from '../types'
import { tryUseNuxtApp, useNuxtApp } from '../nuxt'
import { renderDiagnostics } from '../diagnostics/render'
import { prefetchGroup } from '../internal/prefetch-util'
import { toArray } from '../utils'
import { useExperimentalRouter as useRouter } from './router'

/**
 * Preload a component or components that have been globally registered.
 * @param components Pascal-cased name or names of components to prefetch
 * @since 3.0.0
 */
export const preloadComponents = async (components: NuxtAppLiterals['componentName'] | Array<NuxtAppLiterals['componentName']>): Promise<void> => {
  if (import.meta.server) { return }
  const nuxtApp = useNuxtApp()

  components = toArray(components)
  await Promise.all(components.map((name) => {
    const component = nuxtApp.vueApp._context.components[name]
    if (component) {
      return _loadAsyncComponent(component)
    }
    if (import.meta.dev) {
      renderDiagnostics.NUXT_E4023({ name })
    }
  }))
}

/**
 * Prefetch a component or components that have been globally registered.
 * @param components Pascal-cased name or names of components to prefetch
 * @since 3.0.0
 */
export const prefetchComponents = (components: NuxtAppLiterals['componentName'] | Array<NuxtAppLiterals['componentName']>): Promise<void> | undefined => {
  if (import.meta.server) { return }

  // TODO
  return preloadComponents(components)
}

// --- Internal ---

export function _loadAsyncComponent (component: Component): unknown {
  if ((component as any)?.__asyncLoader && !(component as any).__asyncResolved) {
    return (component as any).__asyncLoader()
  }
}

function loadRouteComponents (matched: EXPERIMENTAL_RouteRecordNormalized[]): Promise<unknown> {
  return Promise.all(matched.map((route) => {
    const component = route.components?.default
    return typeof component === 'function' ? Promise.resolve((component as () => unknown)()).catch(() => {}) : undefined
  }))
}

/** @since 3.0.0 */
export async function preloadRouteComponents (to: RouteLocationRaw, router: Router = useRouter()): Promise<void> {
  if (import.meta.server) { return }

  const { matched } = router.resolve(to)

  if (matched.length) {
    await loadRouteComponents(matched)
  }
}

/**
 * Queued form of `preloadRouteComponents`, throttled and promoted with the destination's other work.
 * @internal
 */
export function prefetchRouteComponents (to: RouteLocationRaw, router: Router): void {
  const { fullPath, path, matched } = router.resolve(to)

  if (!matched.length) { return }

  const scheduler = tryUseNuxtApp()?._prefetch
  if (!scheduler) {
    void loadRouteComponents(matched)
    return
  }

  scheduler.schedule({
    // query variants share one component load, but belong to their own destination
    key: `route:${path}`,
    priority: 'route',
    scope: 'navigation',
    group: prefetchGroup(fullPath),
    // a duplicate or dequeued task does not load again; the first one owns the work
    run: signal => signal.aborted ? undefined : loadRouteComponents(matched),
  })
}
