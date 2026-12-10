import type { ComponentInternalInstance, VNode } from 'vue'
import { ssrContextKey } from 'vue'
import { isOn } from '@vue/shared'
import { type MarkerSet, PROTOTYPE_KEYS, VNODE_RESERVED_PROPS } from '../utils/markers'
import type { NuxtSSRContext } from '../../../types'

export interface IslandRenderState {
  markers: MarkerSet
  /**
   * nonce of the nested islands this render includes
   */
  nested: Set<string>
  /**
   * Client path of each chunk the `v-load-client` components of this render load, by chunk ref,
   * so a remote host can import them.
   */
  chunks: Record<string, string>
  /**
   * VNode of the island component itself
   */
  root?: VNode
}

export function ssrContextOf (parent: ComponentInternalInstance): NuxtSSRContext | undefined {
  return parent.appContext.provides[ssrContextKey]
}

export function markersOf (parent: ComponentInternalInstance): MarkerSet | undefined {
  return ssrContextOf(parent)?.islands?.markers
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
