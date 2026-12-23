import { getCurrentScope, isRef, onScopeDispose, toRef } from 'vue'
import type { Ref } from 'vue'
import { useNuxtApp } from '../nuxt'
import { toArray } from '../utils'
import { stateDiagnostics } from '../diagnostics/state'

import { useStateDefaults } from '#build/nuxt.config.mjs'

const useStateKeyPrefix = '$s'

/**
 * Create a global reactive ref that will be hydrated but not shared across ssr requests
 * @since 3.0.0
 * @param key a unique key ensuring that data fetching can be properly de-duplicated across requests
 * @param init a function that provides initial value for the state when it's not initiated. It is not cloned, so return a new object on each call.
 */
export function useState<T> (key?: string, init?: (() => T | Ref<T>)): Ref<T>
export function useState<T> (init?: (() => T | Ref<T>)): Ref<T>
export function useState<T> (...args: any): Ref<T> {
  const autoKey = typeof args[args.length - 1] === 'string' ? args.pop() : undefined
  if (typeof args[0] !== 'string') { args.unshift(autoKey) }
  const [_key, init] = args as [string, (() => T | Ref<T>)]
  if (!_key || typeof _key !== 'string') {
    throw stateDiagnostics.NUXT_E7009({ key: _key })
  }
  if (init !== undefined && typeof init !== 'function') {
    throw stateDiagnostics.NUXT_E7007({ type: typeof init })
  }
  const key = useStateKeyPrefix + _key

  const nuxtApp = useNuxtApp()
  const state = toRef(nuxtApp.payload.state, key)

  if (init) {
    const inits = nuxtApp._state[key] ||= new Map()
    const scope = getCurrentScope()
    if (!inits.has(scope)) {
      inits.set(scope, init)
      if (scope) {
        onScopeDispose(() => {
          inits.delete(scope)
          if (!inits.size && nuxtApp._state[key] === inits) {
            delete nuxtApp._state[key]
          }
        })
      }
    }
  }

  if (state.value === undefined && init) {
    const initialValue = init()
    if (isRef(initialValue)) {
      // vue will unwrap the ref for us
      nuxtApp.payload.state[key] = initialValue
      return state
    }
    state.value = initialValue
  }
  return state
}

export interface ClearNuxtStateOptions {
  /**
   * Reset the state to the initial value provided by the `init` function of `useState`
   * instead of setting it to `undefined`.
   *
   * When not specified, this defaults to the value of `experimental.defaults.useState.resetOnClear`
   * in your Nuxt config (which defaults to `true` with `compatibilityVersion: 5`).
   */
  reset?: boolean
}

/** @since 3.6.0 */
export function clearNuxtState (
  keys?: string | string[] | ((key: string) => boolean),
  opts?: ClearNuxtStateOptions,
): void {
  const reset = opts?.reset ?? useStateDefaults.resetOnClear

  const nuxtApp = useNuxtApp()
  const _allKeys = Object.keys(nuxtApp.payload.state)
    .filter(key => key.startsWith(useStateKeyPrefix))
    .map(key => key.substring(useStateKeyPrefix.length))

  const _keys: string[] = !keys
    ? _allKeys
    : typeof keys === 'function'
      ? _allKeys.filter(keys)
      : toArray(keys)

  for (const _key of _keys) {
    const key = useStateKeyPrefix + _key
    if (key in nuxtApp.payload.state) {
      const init = reset ? nuxtApp._state[key]?.values().next().value : undefined
      if (init) {
        nuxtApp.payload.state[key] = init()
      } else {
        delete nuxtApp.payload.state[key]
      }
    }
  }
}
