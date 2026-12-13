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
  for (const key in props) {
    if (isOn(key) || typeof props[key] === 'function') { continue }
    if (VNODE_RESERVED_PROPS.has(key) || PROTOTYPE_KEYS.has(key)) { continue }
    result[key] = props[key]
  }
  return result
}
