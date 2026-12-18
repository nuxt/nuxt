import { onScopeDispose } from 'vue'
import { joinURL } from 'ufo'
import { NavigationFailureType, isNavigationFailure } from 'vue-router'
import type { RouteLocationGeneric, RouteLocationNormalized } from 'vue-router'
import { defineNuxtPlugin, useRuntimeConfig } from '../nuxt'
import type { ObjectPlugin, Plugin } from '../nuxt'
import { addRouteMiddleware, useRouter } from '../composables/router'
import { reloadNuxtApp } from '../composables/chunk'

function navigationKey (to: RouteLocationNormalized): RouteLocationGeneric {
  return to.redirectedFrom ?? to
}

const plugin: Plugin & ObjectPlugin = defineNuxtPlugin({
  name: 'nuxt:chunk-reload',
  setup (nuxtApp) {
    const router = useRouter()
    const config = useRuntimeConfig()

    const chunkErrors = new Set<Error>()
    const startedNavigations = new WeakSet<RouteLocationGeneric>()
    const activeNavigations = new Set<RouteLocationGeneric>()
    let isLeaving = false
    let isTrackingUnload = false

    function onLeave () {
      isLeaving = true
    }

    function onPageShow (event: PageTransitionEvent) {
      if (event.persisted) {
        isLeaving = false
      }
    }

    function startTrackingUnload () {
      if (isTrackingUnload) { return }
      isTrackingUnload = true
      window.addEventListener('beforeunload', onLeave)
      window.addEventListener('pagehide', onLeave)
      window.addEventListener('pageshow', onPageShow)
    }

    function stopTrackingUnload () {
      if (isTrackingUnload) {
        isTrackingUnload = false
        window.removeEventListener('beforeunload', onLeave)
        window.removeEventListener('pagehide', onLeave)
        window.removeEventListener('pageshow', onPageShow)
      }
      activeNavigations.clear()
      chunkErrors.clear()
      isLeaving = false
    }

    function finishNavigation (to: RouteLocationNormalized, clearAll = false) {
      if (clearAll) {
        stopTrackingUnload()
        return
      }
      activeNavigations.delete(navigationKey(to))
      if (activeNavigations.size === 0) {
        stopTrackingUnload()
      }
    }

    function startNavigation (to: RouteLocationNormalized) {
      const key = navigationKey(to)
      if (activeNavigations.has(key)) { return }
      if (activeNavigations.size === 0) {
        chunkErrors.clear()
        isLeaving = false
        startTrackingUnload()
      }
      activeNavigations.add(key)
      startedNavigations.add(key)
    }

    onScopeDispose(stopTrackingUnload, true)

    addRouteMiddleware(startNavigation)
    router.beforeEach(startNavigation)

    router.afterEach((to, _from, failure) => {
      const committed = !failure
      const duplicated = !startedNavigations.has(navigationKey(to)) && isNavigationFailure(failure, NavigationFailureType.duplicated)
      finishNavigation(to, committed || duplicated)
    })

    nuxtApp.hook('app:chunkError', ({ error }) => { chunkErrors.add(error) })

    function reloadAppAtPath (to: RouteLocationNormalized) {
      if (isLeaving) { return }
      const path = joinURL(config.app.baseURL, to.fullPath)

      reloadNuxtApp({ path, persistState: true })
    }

    nuxtApp.hook('app:manifest:update', () => {
      router.beforeResolve(reloadAppAtPath)
    })

    router.onError((error, to) => {
      const key = navigationKey(to)
      const isStale = startedNavigations.has(key) && !activeNavigations.has(key)
      if (chunkErrors.has(error) && !isStale) {
        reloadAppAtPath(to)
      }
      finishNavigation(to)
    })
  },
})

export default plugin
