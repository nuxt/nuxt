import type { ComponentInternalInstance } from 'vue'
import { ssrContextKey } from 'vue'
import { isOn } from '@vue/shared'
import { PROTOTYPE_KEYS, VNODE_RESERVED_PROPS } from '../utils/markers'
import type { NuxtSSRContext } from '#app/types'

// Slot that a `<slot>` alone in a `<Transition>` is calling. Vue calls it synchronously.
let transitionSlot: unknown

export function ssrContextOf (parent: ComponentInternalInstance): NuxtSSRContext | undefined {
  return parent.appContext.provides[ssrContextKey]
}

export function markerProps (
  props: Record<string, any> | null | undefined,
): Record<string, any> | null {
  if (!props) { return null }
  const result: Record<string, any> = {}
  let hasObject = false
  for (const key of Object.keys(props)) {
    const value = props[key]
    const type = typeof value
    if (isOn(key) || type === 'function' || type === 'symbol' || type === 'bigint' || value === undefined) { continue }
    if (VNODE_RESERVED_PROPS.has(key) || PROTOTYPE_KEYS.has(key)) { continue }
    if (type === 'object' && value !== null) { hasObject = true }
    result[key] = value
  }
  if (hasObject) {
    try {
      JSON.stringify(result)
    } catch {
      for (const key of Object.keys(result)) {
        if (typeof result[key] === 'object' && result[key] !== null && !isJsonSerializable(result[key])) {
          delete result[key]
        }
      }
    }
  }
  return result
}

/**
 * Run `render` while `slot` is the slot of a `<slot>` alone in a `<Transition>`.
 * The client `<Transition>` renders only one element of it, so such a slot gets no slot call comments.
 */
export function renderTransitionSlot<T> (slot: unknown, render: () => T): T {
  transitionSlot = slot
  try {
    return render()
  } finally {
    transitionSlot = undefined
  }
}

/**
 * Tell whether `slot` is called by a `<slot>` alone in a `<Transition>`, and clear that state.
 */
export function takeTransitionSlot (slot: unknown): boolean {
  if (transitionSlot !== slot) { return false }
  transitionSlot = undefined
  return true
}

function isJsonSerializable (value: unknown): boolean {
  try {
    JSON.stringify(value)
    return true
  } catch {
    return false
  }
}
