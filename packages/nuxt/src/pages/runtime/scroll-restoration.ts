import { SCROLL_RESTORATION_RESTORE_DEFAULT } from 'vue-router/experimental'
import type { EXPERIMENTAL_Router, ScrollRestorationContext, ScrollRestorationPosition, ScrollRestorationSessionEntry } from 'vue-router/experimental'
import type { RouteLocationNormalized } from 'vue-router'
import type { NuxtApp } from '#app/nuxt'
import { isChangingPage } from '#app/components/utils'
import routerOptions from '#build/router.options.mjs'

const TRAILING_SLASH_RE = /\/$/

/**
 * Creates the `restore` function of the `ScrollRestoration` plugin. It keeps the Nuxt behavior:
 * `scrollToTop` page meta, no scroll when only the query changes, hash targets with
 * `scroll-margin-top`, and no scroll before a page transition ends.
 */
export function createScrollRestore (nuxtApp: NuxtApp, router: EXPERIMENTAL_Router) {
  const hashBehavior: ScrollBehavior = routerOptions.scrollBehaviorType ?? 'auto'
  // `context.from` is not `START_LOCATION` on the first render: Nuxt replaces the initial route before it mounts
  let isFirstRender = true

  return function restore (saved: ScrollRestorationSessionEntry | null | undefined, context: ScrollRestorationContext): void {
    const { to, from, navigationType } = context
    const isInitial = isFirstRender
    isFirstRender = false
    // a link creates a new entry: only Back, Forward and reload restore a saved position
    const position = navigationType === 'traverse' || isInitial ? saved?.default : undefined
    const scroll = (position: ScrollRestorationPosition | undefined) => SCROLL_RESTORATION_RESTORE_DEFAULT(position ? { default: position } : null, { ...context, to: { ...to, hash: '' } as RouteLocationNormalized })

    if (isInitial) {
      if (position || !to.hash) {
        // keep the position of the page when nothing was saved
        return position && scroll(position)
      }
      return scroll(hashPosition(to.hash, 'instant'))
    }

    // same page: only the query or the hash changed
    if (to.path.replace(TRAILING_SLASH_RE, '') === from.path.replace(TRAILING_SLASH_RE, '')) {
      if (from.hash && !to.hash) {
        return scroll(position)
      }
      if (to.hash) {
        return scroll(hashPosition(to.hash, hashBehavior))
      }
      return
    }

    const scrollToTop = typeof to.meta.scrollToTop === 'function' ? to.meta.scrollToTop(to, from) : to.meta.scrollToTop
    if (scrollToTop === false) { return }

    const doScroll = () => {
      // a later navigation already displays another page (#34196)
      if (router.currentRoute.value.fullPath !== to.fullPath) { return }
      scroll(position ?? (to.hash ? hashPosition(to.hash, isChangingPage(to, from) ? hashBehavior : 'instant') : undefined))
    }
    const transitionPromise = nuxtApp['~transitionPromise']
    if (transitionPromise) {
      transitionPromise.then(() => requestAnimationFrame(doScroll))
    } else {
      doScroll()
    }
  }
}

/** The experimental router keeps `route.hash` percent-encoded. */
// TODO(v6): remove once the router exposes a decoded hash.
function decodeHash (hash: string): string {
  try {
    return decodeURIComponent(hash)
  } catch {
    return hash
  }
}

function hashPosition (hash: string, behavior: ScrollBehavior): ScrollRestorationPosition {
  const raw = hash.slice(1)
  const id = document.getElementById(raw) ? raw : decodeHash(raw)
  return { el: `#${id}`, top: getScrollMarginTop(document.getElementById(id)), behavior }
}

function getScrollMarginTop (element: HTMLElement | null): number {
  if (!element) { return 0 }
  return (Number.parseFloat(getComputedStyle(element).scrollMarginTop) || 0) + (Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0)
}
