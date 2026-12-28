import { ReactiveEffect, effectScope } from 'vue'

export function untrack<T> (fn: () => T): T {
  const scope = effectScope(true)
  const effect = scope.run(() => new ReactiveEffect(fn))!
  try {
    return effect.run()
  } finally {
    scope.stop()
  }
}
