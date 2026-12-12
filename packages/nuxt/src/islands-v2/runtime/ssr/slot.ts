import type { ComponentInternalInstance } from 'vue'
import { toRaw } from 'vue'
import { ssrRenderSlotInner, ssrRenderSlot as vueSsrRenderSlot } from 'vue/server-renderer'
import { type IslandSlotMarker, encodeMarker } from '../utils/markers'
import type { SSRBuffer } from '#app/components/ssr-buffer'
import { markerProps, markersOf, ssrContextOf } from './render-state'
import { type PushFn, type SSRSlots, chain, unroll } from './buffer'

/**
 * A compiled slot fallback. The islands compiler gives it a `push` parameter
 * (see `ssr-slot-fallback.ts`), so it can render into a separate buffer.
 */
type SlotFallback = (push: PushFn) => void

/**
 * Vue's `ssrRenderSlot` that writes an empty slot placeholder (see `IslandSlotMarker`) for each
 * `<slot>` of the island's root component, so the page can render its own slot content there.
 * Other `<slot>`s render as with Vue.
 */
export function ssrRenderSlot (
  slots: SSRSlots,
  slotName: string,
  slotProps: Record<string, unknown>,
  fallbackRenderFn: SlotFallback | null,
  push: PushFn,
  parentComponent: ComponentInternalInstance,
  slotScopeId?: string,
): void {
  const vueSlots = slots as Parameters<typeof vueSsrRenderSlot>[0]
  const markers = markersOf(parentComponent)
  // A root `<slot>` placed in a child's slot content has the child as parent,
  // so compare against the root's slots object instead.
  if (!markers || toRaw(slots) !== ssrContextOf(parentComponent)?.islands?.root?.component?.slots) {
    vueSsrRenderSlot(vueSlots, slotName, slotProps, fallbackRenderFn && (() => fallbackRenderFn(push)), push, parentComponent, slotScopeId)
    return
  }

  // Buffer filled once the fallback HTML is known. Being an array, not a string, it also
  // stops Vue from treating a slot that holds only this placeholder as empty.
  const marker: SSRBuffer = []
  marker.hasAsync = true
  push(marker)
  const fallback: SSRBuffer = []
  const fallbackPush: PushFn = (item) => {
    fallback.push(item)
  }
  ssrRenderSlotInner(vueSlots, slotName, slotProps, fallbackRenderFn && (() => fallbackRenderFn(fallbackPush)), fallbackPush, parentComponent, slotScopeId)
  marker.push(chain(unroll(fallback), (html): SSRBuffer => {
    const tuple: IslandSlotMarker = [slotName, markerProps(slotProps), slotScopeId || null, html]
    return [`<!--${markers.slot}${encodeMarker(tuple)}--><!--${markers.slotEnd}-->`]
  }))
}
