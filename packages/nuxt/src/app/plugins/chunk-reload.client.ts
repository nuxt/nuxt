import { onScopeDispose } from 'vue'
import { joinURL } from 'ufo'
import { NavigationFailureType, isNavigationFailure } from 'vue-router'
import type { RouteLocationNormalized } from 'vue-router'
import { defineNuxtPlugin } from '../nuxt'
import type { ObjectPlugin, Plugin } from '../nuxt'
import { useRouter } from '../composables/router'
import { reloadNuxtApp } from '../composables/chunk'
import { baseURL } from '#internal/nuxt/paths'

const plugin: Plugin & ObjectPlugin = defineNuxtPlugin({
  name: 'nuxt:chunk-reload',
  setup (nuxtApp) {
    const router = useRouter()

    const chunkErrors = new Set<Error>()
    const startedNavigations = new WeakSet<RouteLocationNormalized>()
    let isLeaving = false
    let pendingNavigation: RouteLocationNormalized | undefined

    function onLeave () {
      isLeaving = true
    }

    function onPageShow (event: PageTransitionEvent) {
      if (event.persisted) {
        isLeaving = false
      }
    }

    function stopTrackingUnload () {
      window.removeEventListener('beforeunload', onLeave)
      window.removeEventListener('pagehide', onLeave)
      window.removeEventListener('pageshow', onPageShow)
      pendingNavigation = undefined
    }

    onScopeDispose(stopTrackingUnload, true)

    router.beforeEach((to) => {
      chunkErrors.clear()
      isLeaving = false
      pendingNavigation = to
      startedNavigations.add(to)
      window.addEventListener('beforeunload', onLeave)
      window.addEventListener('pagehide', onLeave)
      window.addEventListener('pageshow', onPageShow)
    })

    router.afterEach((to, _from, failure) => {
      if (
        pendingNavigation === to
        || to.redirectedFrom === pendingNavigation
        || (!startedNavigations.has(to) && isNavigationFailure(failure, NavigationFailureType.duplicated))
      ) {
        stopTrackingUnload()
      }
    })

    nuxtApp.hook('app:chunkError', ({ error }) => { chunkErrors.add(error) })

    function reloadAppAtPath (to: RouteLocationNormalized) {
      if (isLeaving) { return }
      const path = joinURL(baseURL(), to.fullPath)

      reloadNuxtApp({ path, persistState: true })
    }

    nuxtApp.hook('app:manifest:update', () => {
      router.beforeResolve(reloadAppAtPath)
    })

    router.onError((error, to) => {
      const isStale = startedNavigations.has(to) && pendingNavigation !== to
      if (chunkErrors.has(error) && !isStale) {
        reloadAppAtPath(to)
      }
      if (pendingNavigation === to || to.redirectedFrom === pendingNavigation) {
        stopTrackingUnload()
      }
    })
  },
})

export default plugin
