import type { ComponentInternalInstance } from 'vue'
import { toRaw } from 'vue'
import { ssrRenderSlot as vueSsrRenderSlot, ssrRenderSlotInner as vueSsrRenderSlotInner } from 'vue/server-renderer'
import { type IslandSlotMarker, writeSlotMarker } from '../utils/markers'
import type { SSRBuffer } from '#app/components/ssr-buffer'
import { markerProps, renderTransitionSlot, ssrContextOf } from './render-state'
import { type PushFn, type SSRSlots, chain, unroll } from './buffer'

/**
 * A compiled slot fallback. The islands compiler in `ssr-slot-fallback.ts` gives it a `push` parameter.
 * It can then render into a separate buffer.
 */
type SlotFallback = (push: PushFn) => void

/**
 * Render a slot like Vue's `ssrRenderSlot`.
 * Each `<slot>` of the island's root component becomes an empty placeholder for the page's content.
 * Other `<slot>`s render as with Vue. See `IslandSlotMarker`.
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
  if (!renderIslandPlaceholder(slots, slotName, slotProps, fallbackRenderFn, push, parentComponent, slotScopeId)) {
    vueSsrRenderSlot(slots as Parameters<typeof vueSsrRenderSlot>[0], slotName, slotProps, fallbackRenderFn && (() => fallbackRenderFn(push)), push, parentComponent, slotScopeId)
  }
}

/**
 * Render a slot like Vue's `ssrRenderSlotInner`, which renders a `<slot>` that is the only child of a `<Transition>`.
 * An island root `<slot>` becomes a placeholder as with `ssrRenderSlot`.
 */
export function ssrRenderSlotInner (
  slots: SSRSlots,
  slotName: string,
  slotProps: Record<string, unknown>,
  fallbackRenderFn: SlotFallback | null,
  push: PushFn,
  parentComponent: ComponentInternalInstance,
  slotScopeId?: string,
  transition?: boolean,
): void {
  if (!renderIslandPlaceholder(slots, slotName, slotProps, fallbackRenderFn, push, parentComponent, slotScopeId)) {
    const render = () => vueSsrRenderSlotInner(slots as Parameters<typeof vueSsrRenderSlotInner>[0], slotName, slotProps, fallbackRenderFn && (() => fallbackRenderFn(push)), push, parentComponent, slotScopeId, transition)
    if (transition) { renderTransitionSlot(slots[slotName], render) } else { render() }
  }
}

function renderIslandPlaceholder (
  slots: SSRSlots,
  slotName: string,
  slotProps: Record<string, unknown>,
  fallbackRenderFn: SlotFallback | null,
  push: PushFn,
  parentComponent: ComponentInternalInstance,
  slotScopeId: string | undefined,
): boolean {
  const islands = ssrContextOf(parentComponent)?.islands
  // A root `<slot>` placed in a child's slot content has the child as parent.
  // Compare against the root's slots object instead.
  if (!islands || toRaw(slots) !== islands.root?.component?.slots) { return false }

  // Buffer filled once the fallback HTML is known.
  // As an array, it also stops Vue from treating a slot holding only this placeholder as empty.
  const marker: SSRBuffer = []
  marker.hasAsync = true
  push(marker)
  const fallback: SSRBuffer = []
  const fallbackPush: PushFn = item => fallback.push(item)
  if (fallbackRenderFn) { fallbackRenderFn(fallbackPush) }
  marker.push(chain(unroll(fallback), (html): SSRBuffer => {
    const normalizedScopeId = slotScopeId?.trim().replace(/\s+/g, ' ') || null
    const tuple: IslandSlotMarker = [slotName, markerProps(slotProps), normalizedScopeId, html]
    return [writeSlotMarker(islands.markers, tuple)]
  }))
  return true
}
