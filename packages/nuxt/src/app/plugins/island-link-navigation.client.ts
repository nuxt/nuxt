import type { RouterHistory } from 'vue-router'
import { defineNuxtPlugin } from '../nuxt'
import type { ObjectPlugin, Plugin } from '../nuxt'
import { useClassicRouter } from '../composables/router'
import { onNuxtReady } from '../composables/ready'
import { prefetchRouteComponents } from '../composables/preload'
import { guardEvent, useObserver } from '../components/nuxt-link'
import { canPrefetch } from '../internal/prefetch-util'
import { documentURL } from '../internal/location'

import { componentIslands } from '#build/nuxt.config.mjs'

const plugin: Plugin & ObjectPlugin = defineNuxtPlugin({
  name: 'nuxt:island-link-navigation',
  setup (nuxtApp) {
    if (!componentIslands) { return }

    const router = useClassicRouter()

    function resolveInternalLink (anchor: HTMLAnchorElement) {
      const href = anchor.getAttribute('href')
      if (!href || href.startsWith('#')) { return }

      const documentLocation = documentURL()
      const url = new URL(anchor.href, documentLocation)
      if (url.origin !== documentLocation.origin) { return }

      let path = url.pathname
      // the experimental history type has no `base`, but the history Nuxt creates has one
      const base = ((router.options.history as RouterHistory).base || '').replace(/\/$/, '')
      if (base) {
        if (path === base) {
          path = '/'
        } else if (path.startsWith(base + '/')) {
          path = path.slice(base.length)
        } else {
          return
        }
      }

      const route = router.resolve(path + url.search + url.hash)
      if (route.matched.length) { return route }
    }

    function onClick (e: MouseEvent) {
      const anchor = (e.target as Element | null)?.closest('a')
      if (!anchor || !anchor.hasAttribute('data-internal') || anchor.hasAttribute('download')) { return }

      if (!guardEvent(e, anchor)) { return }

      const route = resolveInternalLink(anchor)
      if (!route) { return }

      e.preventDefault()
      if (anchor.getAttribute('data-internal')!.split(' ').includes('replace')) {
        router.replace(route.fullPath)
      } else {
        router.push(route.fullPath)
      }
    }

    document.addEventListener('click', onClick)

    if (!canPrefetch()) { return }

    const unobservers = new Map<Element, () => void>()

    function observeAnchors (root: Element) {
      const observer = useObserver()
      if (!observer) { return }

      const selector = 'a[data-internal~="prefetch"]'
      const anchors = [...root.querySelectorAll<HTMLAnchorElement>(selector)]
      if (root.matches(selector)) { anchors.push(root as HTMLAnchorElement) }

      for (const anchor of anchors) {
        if (unobservers.has(anchor)) { continue }
        const unobserve = observer.observe(anchor, () => {
          unobservers.get(anchor)?.()
          unobservers.delete(anchor)
          const route = resolveInternalLink(anchor)
          if (!route) { return }
          nuxtApp.hooks.callHook('link:prefetch', route.fullPath)?.catch(() => {})
          if (!import.meta.dev) {
            prefetchRouteComponents(route.fullPath, router)
          }
        })
        unobservers.set(anchor, unobserve)
      }
    }

    function unobserveAnchors (root: Element) {
      for (const [anchor, unobserve] of unobservers) {
        if (root.contains(anchor)) {
          unobserve()
          unobservers.delete(anchor)
        }
      }
    }

    onNuxtReady(() => {
      observeAnchors(document.body)
      const mutationObserver = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.removedNodes) {
            if (node.nodeType === 1) { unobserveAnchors(node as Element) }
          }
          for (const node of mutation.addedNodes) {
            if (node.nodeType === 1) { observeAnchors(node as Element) }
          }
        }
      })
      mutationObserver.observe(document.body, { childList: true, subtree: true })
    })
  },
})

export default plugin
