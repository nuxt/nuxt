import { executeAsync as executeUnctxAsync } from 'unctx'
import { getNuxtAppCtx } from '../nuxt'
import { unsetCurrentInstance } from './vue-instance'

function unsetNuxtContext () {
  getNuxtAppCtx().unset()
}

/**
 * Helper for the `unctx` transform. Vue only restores its current instance after an `await` in
 * `<script setup>`, so an instance still set when transformed code resumes is left over from another
 * component and is unset along with restoring the Nuxt context.
 *
 * The Nuxt context is unset again once the code that follows the `await` has run synchronously.
 *
 * A rejection is rethrown from the restore function, which runs straight after the `await`, so that
 * a `catch` block resumes with the same context.
 */
export function executeAsync<T> (fn: () => Promise<T>): [Promise<T>, () => void] {
  // `unctx` also restores the context when a promise passed to it rejects, so it is not given one
  const [, restoreUnctx] = executeUnctxAsync(async () => {})
  const awaitable = fn()
  let rejection: { error: unknown } | undefined
  const restore = () => {
    restoreUnctx()
    queueMicrotask(unsetNuxtContext)
    unsetCurrentInstance()
    if (rejection) {
      throw rejection.error
    }
  }
  if (awaitable && typeof awaitable.then === 'function') {
    return [Promise.resolve(awaitable).then(undefined, (error) => { rejection = { error } }) as Promise<T>, restore]
  }
  return [awaitable, restore]
}
