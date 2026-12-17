import { START_LOCATION } from 'vue-router'
import { SCROLL_RESTORATION_RESTORE_DEFAULT } from 'vue-router/experimental'
import type { ScrollRestorationContext, ScrollRestorationSessionEntry } from 'vue-router/experimental'
import { isSamePath } from 'ufo'

/**
 * The default `restore` of Nuxt. It calls the default of the router, but keeps the position when only the
 * query changes or when `scrollToTop` is `false`, and restores a saved position only on Back, Forward and
 * the first render.
 */
export function restoreScroll (saved: ScrollRestorationSessionEntry | null | undefined, context: ScrollRestorationContext): void {
  const { to, from } = context
  if (from !== START_LOCATION) {
    // the same `fullPath` is a link to the current hash: it scrolls to the hash again
    if (to.hash === from.hash && to.fullPath !== from.fullPath && isSamePath(to.path, from.path)) { return }
    const scrollToTop = typeof to.meta.scrollToTop === 'function' ? to.meta.scrollToTop(to, from) : to.meta.scrollToTop
    if (scrollToTop === false) { return }
    // a link creates a new entry, which can reuse the saved position of an older entry
    if (context.navigationType === 'push') { saved = null }
  }
  SCROLL_RESTORATION_RESTORE_DEFAULT(saved, context)
}
