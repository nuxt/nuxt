// @ts-expect-error withAsyncContext is internal API
import { getCurrentInstance, withAsyncContext } from 'vue'
import type { NuxtApp } from '../nuxt'

/**
 * Unset Vue's current component instance. `withAsyncContext` unsets it synchronously; the returned
 * restore function is discarded.
 */
export function unsetCurrentInstance (): void {
  if (getCurrentInstance()) {
    withAsyncContext(() => undefined)
  }
}

/**
 * Unset Vue's current component instance if it belongs to another Nuxt app, which happens when a
 * component in a concurrent render has resumed after an `await` and Vue has not yet unset it.
 */
export function unsetForeignInstance (nuxtApp: NuxtApp): void {
  const instanceNuxtApp = getCurrentInstance()?.appContext.app.$nuxt
  if (instanceNuxtApp && instanceNuxtApp !== nuxtApp) {
    withAsyncContext(() => undefined)
  }
}
