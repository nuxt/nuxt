import { useNuxtApp } from '../nuxt'
import type { NuxtApp } from '../nuxt'
import { stateDiagnostics } from '../diagnostics/state'

type CallOnceOptions = {
  mode?: 'navigation' | 'render'
}

let _isHmrUpdating = false

/**
 * An SSR-friendly utility to call a method once
 * @param key a unique key ensuring the function can be properly de-duplicated across requests
 * @param fn a function to call
 * @param options Setup the mode, e.g. to re-execute on navigation
 * @see https://nuxt.com/docs/5.x/api/utils/call-once
 * @since 3.9.0
 */
export function callOnce (key?: string, fn?: (() => any | Promise<any>), options?: CallOnceOptions): Promise<void>
export function callOnce (fn?: (() => any | Promise<any>), options?: CallOnceOptions): Promise<void>
export async function callOnce (...args: any[]): Promise<void> {
  const autoKey = typeof args[args.length - 1] === 'string' ? args.pop() : undefined
  if (typeof args[0] !== 'string') { args.unshift(autoKey) }
  const [_key, fn, options] = args as [string, (() => any | Promise<any>), CallOnceOptions | undefined]
  if (!_key || typeof _key !== 'string') {
    throw stateDiagnostics.NUXT_E7010({ key: _key })
  }
  if (fn !== undefined && typeof fn !== 'function') {
    throw stateDiagnostics.NUXT_E7008({ type: typeof fn })
  }
  const nuxtApp = useNuxtApp()
  nuxtApp._once ||= {}

  if (options?.mode === 'navigation') {
    nuxtApp.payload.onceNav ||= new Set()
    nuxtApp.payload.onceNav.add(_key)
  }

  // If key already ran
  if (nuxtApp.payload.once.has(_key)) {
    // Allow re-execution during HMR
    if (!import.meta.dev || !_isHmrUpdating) {
      return
    }
  }

  let promise = nuxtApp._once[_key]
  try {
    if (!promise) {
      promise = (fn() || true) as Promise<any>
      // `fn` can start a navigation, which expires this run
      if (options?.mode !== 'navigation' || nuxtApp.payload.onceNav!.has(_key)) {
        nuxtApp._once[_key] = promise
      }
    }
    await promise
  } catch (e) {
    if (nuxtApp._once[_key] === promise) {
      delete nuxtApp._once[_key]
      if (!nuxtApp.payload.once.has(_key)) {
        nuxtApp.payload.onceNav?.delete(_key)
      }
    }
    throw e
  }
  if (nuxtApp._once[_key] === promise) {
    nuxtApp.payload.once.add(_key)
    delete nuxtApp._once[_key]
  }
}

/** @internal */
export function resetCallOnceNavigationKeys (nuxtApp: NuxtApp) {
  if (import.meta.server || nuxtApp.isHydrating) { return }
  const keys = nuxtApp.payload.onceNav
  if (!keys?.size) { return }
  for (const key of keys) {
    nuxtApp.payload.once.delete(key)
    delete nuxtApp._once?.[key]
  }
  keys.clear()
}

if (import.meta.hot) {
  import.meta.hot.on('vite:beforeUpdate', (payload) => {
    if (payload.updates.some((u: any) => u.type === 'js-update')) {
      _isHmrUpdating = true
    }
  })

  import.meta.hot.on('vite:afterUpdate', (payload) => {
    if (payload.updates.some((u: any) => u.type === 'js-update')) {
      _isHmrUpdating = false
    }
  })
}
