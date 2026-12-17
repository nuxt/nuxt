import { START_LOCATION } from 'vue-router'
import type { RouteLocationNormalized, RouterScrollBehavior } from 'vue-router'
import type { RouterConfig } from 'nuxt/schema'
import { useNuxtApp } from '#app/nuxt'
import { isChangingPage } from '#app/components/utils'
import { useRouter } from '#app/composables/router'

type ScrollPosition = Awaited<ReturnType<RouterScrollBehavior>>

// Default router options
// https://router.vuejs.org/api/interfaces/routeroptions
export default <RouterConfig>{
  // eslint-disable-next-line @typescript-eslint/no-deprecated
  scrollBehavior (to, from, savedPosition) {
    const nuxtApp = useNuxtApp()
    const router = useRouter()
    // @ts-expect-error untyped, nuxt-injected option
    const hashScrollBehaviour = router.options?.scrollBehaviorType ?? 'auto'

    // keep the position the browser restored on load (see `scrollRestoration` in the router plugin)
    if (from === START_LOCATION && !savedPosition && !to.hash) {
      return false
    }

    // Hash routes on the same page, no page hook is fired so resolve here
    if (to.path.replace(/\/$/, '') === from.path.replace(/\/$/, '')) {
      if (from.hash && !to.hash) {
        return savedPosition ?? { left: 0, top: 0 }
      }
      if (to.hash && (to.hash !== from.hash || to.fullPath === from.fullPath)) {
        const hash = hashTarget(to.hash)
        return { el: hash, top: _getHashElementScrollMarginTop(hash), behavior: hashScrollBehaviour }
      }
      // The route isn't changing so keep current scroll position
      return false
    }

    const routeAllowsScrollToTop = typeof to.meta.scrollToTop === 'function' ? to.meta.scrollToTop(to, from) : to.meta.scrollToTop

    if (routeAllowsScrollToTop === false) { return false }

    if (from === START_LOCATION) {
      return _calculatePosition(to, from, savedPosition, hashScrollBehaviour)
    }

    return new Promise((resolve) => {
      const doScroll = () => {
        requestAnimationFrame(() => {
          // A later navigation may have superseded this one while we waited for the
          // page transition to finish; scrolling now would apply the old destination's
          // position to the current page, so skip it (#34196).
          if (router.currentRoute.value.fullPath !== to.fullPath) {
            resolve(false)
            return
          }
          resolve(_calculatePosition(to, from, savedPosition, hashScrollBehaviour))
        })
      }
      nuxtApp.hooks.hookOnce('page:loading:end', () => {
        const transitionPromise = nuxtApp['~transitionPromise']
        if (transitionPromise) {
          transitionPromise.then(doScroll)
        } else {
          doScroll()
        }
      })
    })
  },
}

/** The experimental router keeps `route.hash` percent-encoded. */
// TODO(v6): remove once the router exposes a decoded hash or simplifies scroll handling.
function decodeHash (hash: string): string {
  try {
    return decodeURIComponent(hash)
  } catch {
    return hash
  }
}

function hashElement (hash: string): HTMLElement | null {
  const id = hash.slice(1)
  return document.getElementById(id) ?? document.getElementById(decodeHash(id))
}

function hashTarget (hash: string): string {
  return document.getElementById(hash.slice(1)) ? hash : decodeHash(hash)
}

function _getHashElementScrollMarginTop (hash: string): number {
  const elem = hashElement(hash)
  if (!elem) {
    return 0
  }
  return (Number.parseFloat(getComputedStyle(elem).scrollMarginTop) || 0) + (Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0)
}

function _calculatePosition (
  to: RouteLocationNormalized,
  from: RouteLocationNormalized,
  savedPosition: ScrollPosition | null,
  defaultHashScrollBehaviour: ScrollBehavior,
): ScrollPosition {
  // By default when the returned position is falsy or an empty object, vue-router will retain the current scroll position
  // savedPosition is only available for popstate navigations (back button)
  if (savedPosition) {
    return savedPosition
  }

  // Scroll to the element specified in the URL hash, if present
  if (to.hash) {
    const hash = hashTarget(to.hash)
    return {
      el: hash,
      top: _getHashElementScrollMarginTop(hash),
      behavior: isChangingPage(to, from) ? defaultHashScrollBehaviour : 'instant',
    }
  }

  return {
    left: 0,
    top: 0,
  }
}
