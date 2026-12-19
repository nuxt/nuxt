import type { ComponentInternalInstance } from 'vue'
import { ssrContextKey } from 'vue'
import { isOn } from '@vue/shared'
import { PROTOTYPE_KEYS, VNODE_RESERVED_PROPS } from '../utils/markers'
import type { NuxtSSRContext } from '#app/types'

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

function isJsonSerializable (value: unknown): boolean {
  try {
    JSON.stringify(value)
    return true
  } catch {
    return false
  }
}
