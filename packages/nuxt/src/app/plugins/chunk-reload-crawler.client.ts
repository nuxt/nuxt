import { onScopeDispose } from 'vue'
import { defineNuxtPlugin } from '../nuxt'
import type { ObjectPlugin, Plugin } from '../nuxt'
import { reloadNuxtApp } from '../composables/chunk'
import { isBotUserAgent } from '../utils'

// When a chunk fails to load during initial hydration, Vue replaces the
// server-rendered subtree with a comment node, so a crawler would index a blank
// page. Reload so the server re-renders and the crawler indexes the SSR HTML
// instead (#35338).
const plugin: Plugin & ObjectPlugin = defineNuxtPlugin({
  name: 'nuxt:chunk-reload-crawler',
  setup (nuxtApp) {
    if (!isBotUserAgent(navigator.userAgent)) { return }

    let isHydrating = true
    let isLeaving = false

    function onLeave () {
      isLeaving = true
    }

    function stopTrackingUnload () {
      window.removeEventListener('beforeunload', onLeave)
      window.removeEventListener('pagehide', onLeave)
    }

    window.addEventListener('beforeunload', onLeave)
    window.addEventListener('pagehide', onLeave)
    onScopeDispose(stopTrackingUnload, true)

    nuxtApp.hooks.hookOnce('app:suspense:resolve', () => {
      isHydrating = false
      stopTrackingUnload()
    })

    nuxtApp.hook('app:chunkError', () => {
      if (isHydrating && !isLeaving) {
        reloadNuxtApp()
      }
    })
  },
})

export default plugin
