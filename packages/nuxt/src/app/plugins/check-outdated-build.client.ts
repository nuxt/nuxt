import { defineNuxtPlugin } from '../nuxt'
import type { ObjectPlugin, Plugin } from '../nuxt'
import { getAppManifest } from '../composables/manifest'
import type { NuxtAppManifestMeta } from '../composables/manifest'
import { onNuxtReady } from '../composables/ready'
import { buildAssetsURL } from '#internal/nuxt/paths'
import { outdatedBuildInterval } from '#build/nuxt.config.mjs'

const plugin: Plugin & ObjectPlugin = defineNuxtPlugin({
  name: 'nuxt:check-outdated-build',
  setup (nuxtApp) {
    if (import.meta.test) { return }

    let timeout: ReturnType<typeof setTimeout>

    async function getLatestManifest () {
      let currentManifest: NuxtAppManifestMeta | undefined
      try {
        currentManifest = await getAppManifest()
      } catch (e) {
        const err = e as { status?: number } & Error
        // The build is already outdated but the manifest was not cached
        if (!('status' in err && (err.status === 404 || err.status === 403))) {
          throw err
        }
      }
      if (timeout) { clearTimeout(timeout) }
      timeout = setTimeout(getLatestManifest, outdatedBuildInterval)
      try {
        const res = await fetch(buildAssetsURL('builds/latest.json') + `?${Date.now()}`, { priority: 'low' })
        if (!res.ok) { return }
        const meta = await res.json() as NuxtAppManifestMeta
        if (meta.id !== currentManifest?.id) {
          // There is a newer build which we will let the user handle
          nuxtApp.hooks.callHook('app:manifest:update', meta)
          if (timeout) { clearTimeout(timeout) }
        }
      } catch {
        // fail gracefully on network issue
      }
    }

    onNuxtReady(() => { timeout = setTimeout(getLatestManifest, outdatedBuildInterval) })
  },
})

export default plugin
