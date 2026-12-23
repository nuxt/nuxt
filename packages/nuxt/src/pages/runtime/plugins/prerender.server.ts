import type { RouteRecordRaw } from 'vue-router'
import { joinURL } from 'ufo'

import { defineNuxtPlugin } from '#app/nuxt'
import type { ObjectPlugin, Plugin } from '#app/nuxt'
import { prerenderRoutes } from '#app/composables/ssr'
import { getRouteRules } from '#app/composables/manifest'
import _routes from '#build/routes'
import routerOptions, { hashMode } from '#build/router.options.mjs'
import { crawlLinks } from '#build/nuxt.config.mjs'

let routes: string[]

const plugin: Plugin & ObjectPlugin = defineNuxtPlugin({
  name: 'nuxt:prerender',
  async setup () {
    if (!import.meta.server || !import.meta.prerender || hashMode) {
      return
    }
    if (routes && !routes.length) { return }

    // eslint-disable-next-line @typescript-eslint/no-deprecated
    routes ||= Array.from(processRoutes(await routerOptions.routes?.(_routes) ?? _routes))
    const batch = routes.splice(0, 10)
    prerenderRoutes(batch)
  },
})

export default plugin

// Implementation

const OPTIONAL_PARAM_RE = /^\/?:.*(?:\?|\(\.\*\)\*)$/

function shouldPrerender (path: string) {
  return crawlLinks || !!getRouteRules({ path }).prerender
}

function processRoutes (routes: readonly RouteRecordRaw[], currentPath = '/', routesToPrerender = new Set<string>()) {
  for (const route of routes) {
    // Add root of optional dynamic paths and catchalls
    if (OPTIONAL_PARAM_RE.test(route.path) && !route.children?.length && shouldPrerender(currentPath)) {
      routesToPrerender.add(currentPath)
    }
    // Skip dynamic paths
    if (route.path.includes(':')) {
      continue
    }
    const fullPath = joinURL(currentPath, route.path)
    if (shouldPrerender(fullPath)) {
      routesToPrerender.add(fullPath)
    }
    if (route.children) {
      processRoutes(route.children, fullPath, routesToPrerender)
    }
  }
  return routesToPrerender
}
