import { onScopeDispose } from 'vue'
import type { RouteLocationNormalized } from 'vue-router'
import { joinURL } from 'ufo'
import { defineNuxtPlugin, useRuntimeConfig } from '../nuxt'
import type { ObjectPlugin, Plugin } from '../nuxt'
import { reloadNuxtApp } from '../composables/chunk'
import { addRouteMiddleware, useRouter } from '../composables/router'

// See https://github.com/nuxt/nuxt/issues/23612 for more context
const plugin: Plugin & ObjectPlugin = defineNuxtPlugin({
  name: 'nuxt:chunk-reload-immediate',
  setup (nuxtApp) {
    const router = useRouter()
    // Remember `to.path` when navigating to a new path: A `chunkError` may occur during navigation, we then want to then reload at `to.path`
    let currentlyNavigationTo: RouteLocationNormalized | null = null
    let isLeaving = false
    let pendingManifestUpdate = false

    function onLeave () {
      isLeaving = true
    }

    function onPageShow (event: PageTransitionEvent) {
      if (event.persisted) {
        isLeaving = false
        if (pendingManifestUpdate) {
          pendingManifestUpdate = false
          reloadAppAtPath(nuxtApp._route)
        }
      }
    }

    window.addEventListener('beforeunload', onLeave)
    window.addEventListener('pagehide', onLeave)
    window.addEventListener('pageshow', onPageShow)

    onScopeDispose(() => {
      window.removeEventListener('beforeunload', onLeave)
      window.removeEventListener('pagehide', onLeave)
      window.removeEventListener('pageshow', onPageShow)
    }, true)

    addRouteMiddleware((to) => {
      currentlyNavigationTo = to
      isLeaving = false
    })

    router.beforeResolve((to) => {
      if (pendingManifestUpdate && !isLeaving) {
        pendingManifestUpdate = false
        reloadAppAtPath(to)
      }
    })

    const config = useRuntimeConfig()

    function reloadAppAtPath (to: RouteLocationNormalized) {
      if (isLeaving) { return }
      const path = joinURL(config.app.baseURL, to.fullPath)

      reloadNuxtApp({ path, persistState: true })
    }

    // Reload when a `chunkError` is thrown
    nuxtApp.hook('app:chunkError', () => reloadAppAtPath(currentlyNavigationTo ?? nuxtApp._route))

    // Reload when the app manifest updates
    nuxtApp.hook('app:manifest:update', () => {
      if (isLeaving) {
        pendingManifestUpdate = true
        return
      }
      reloadAppAtPath(nuxtApp._route)
    })
  },
})

export default plugin
