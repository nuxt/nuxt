import { executeAsync as executeUnctxAsync } from 'unctx'
import { unsetCurrentInstance } from './vue-instance'

/**
 * Helper for the `unctx` transform. Vue only restores its current instance after an `await` in
 * `<script setup>`, so an instance still set when transformed code resumes is left over from another
 * component and is unset along with restoring the Nuxt context.
 *
 * A rejection is rethrown from the restore function, which runs straight after the `await`, so that
 * a `catch` block resumes with the same context.
 */
export function executeAsync<T> (fn: () => Promise<T>): [Promise<T>, () => void] {
  const [awaitable, restoreUnctx] = executeUnctxAsync(fn)
  let rejection: { error: unknown } | undefined
  const restore = () => {
    restoreUnctx()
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
