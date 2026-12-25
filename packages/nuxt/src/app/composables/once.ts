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

  const navigationId = options?.mode === 'navigation' ? nuxtApp._navigationId || 0 : 0
  const lastRunId = nuxtApp._onceNavigations?.get(_key) || 0

  // If key already ran
  if (nuxtApp.payload.once.has(_key) && lastRunId >= navigationId) {
    // Allow re-execution during HMR
    if (!import.meta.dev || !_isHmrUpdating) {
      return
    }
  }

  const pendingKey = navigationId ? `${navigationId}:${_key}` : _key
  const promise = nuxtApp._once[pendingKey] ||= fn() || true
  try {
    await promise
    nuxtApp.payload.once.add(_key)
    if (navigationId) {
      const ids = nuxtApp._onceNavigations ||= new Map()
      ids.set(_key, Math.max(ids.get(_key) || 0, navigationId))
    }
  } finally {
    if (nuxtApp._once[pendingKey] === promise) {
      delete nuxtApp._once[pendingKey]
    }
  }
}

/**
 * Sets the id of the navigation that navigation-mode `callOnce` calls run in.
 * @internal
 */
export function trackNavigationId (nuxtApp: NuxtApp) {
  let lastId = 0
  let settledId = 0
  let overlaps = false
  return {
    start (isMiddlewareRunning: boolean) {
      overlaps = isMiddlewareRunning
      nuxtApp._navigationId = ++lastId
    },
    end (failed: boolean) {
      if (!failed) {
        // middleware of a superseded navigation may have run with this id, so the page gets a new one
        settledId = overlaps ? ++lastId : nuxtApp._navigationId || 0
      }
      nuxtApp._navigationId = settledId
    },
  }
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
