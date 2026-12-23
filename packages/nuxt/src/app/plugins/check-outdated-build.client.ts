import { defineNuxtPlugin } from '../nuxt'
import type { ObjectPlugin, Plugin } from '../nuxt'
import type { NuxtAppManifestMeta } from '../composables/manifest'
import { onNuxtReady } from '../composables/ready'
import { buildAssetsURL } from '#internal/nuxt/paths'
import { outdatedBuildInterval } from '#build/nuxt.config.mjs'

const plugin: Plugin & ObjectPlugin = defineNuxtPlugin({
  name: 'nuxt:check-outdated-build',
  setup (nuxtApp) {
    if (import.meta.test) { return }

    const currentBuildId = nuxtApp.$config.app.buildId
    if (!currentBuildId) { return }

    async function getLatestManifest () {
      let meta: NuxtAppManifestMeta | undefined
      try {
        const res = await fetch(buildAssetsURL('builds/latest.json') + `?${Date.now()}`, { priority: 'low' })
        if (res.ok) {
          meta = await res.json() as NuxtAppManifestMeta
        }
      } catch {
        // fail gracefully on network issue
      }
      if (typeof meta?.id === 'string' && meta.id && meta.id !== currentBuildId) {
        // There is a newer build which we will let the user handle
        nuxtApp.hooks.callHook('app:manifest:update', meta)
        return
      }
      setTimeout(getLatestManifest, outdatedBuildInterval)
    }

    onNuxtReady(() => { setTimeout(getLatestManifest, outdatedBuildInterval) })
  },
})

export default plugin
