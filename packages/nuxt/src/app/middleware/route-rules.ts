import { defineNuxtRouteMiddleware, navigateTo } from '../composables/router'
import type { RouteMiddleware } from '../composables/router'
import { getRouteRules } from '../composables/manifest'
import { useNuxtApp } from '../nuxt'
import { isAbsoluteHref } from '../utils'
import { hasRedirects } from '#build/route-rules.mjs'

const middleware: RouteMiddleware = defineNuxtRouteMiddleware((to) => {
  // nitro applies `redirect` rules to page requests, but not to the page a `page_*` island renders
  if (import.meta.server ? !useNuxtApp().ssrContext?.islandContext : import.meta.test) { return }
  if (!hasRedirects) { return }
  const rules = getRouteRules({ path: to.path })
  if (rules.redirect) {
    // append the query as it is, like the server does
    const search = to.fullPath.match(/^[^?#]*(\?[^#]*)/)?.[1] || ''
    const [, target = '', hash = to.hash] = rules.redirect.match(/^([^#]*)(#.*)?$/) || []
    const path = target + (target.includes('?') ? search.replace('?', '&') : search) + hash
    if (import.meta.server) {
      return navigateTo(path, { external: isAbsoluteHref(path) })
    }
    if (isAbsoluteHref(path)) {
      window.location.href = path
      return false
    }
    return path
  }
})

export default middleware
