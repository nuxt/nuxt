import { Fragment, createElementVNode, createStaticVNode } from 'vue'
import type { Slots, VNode } from 'vue'
import type { MarkerSet } from '#app/types'
import { type IslandSlotMarker, findSlotMarkers } from './markers'
import { NO_SLOTS, type SlotPlaceholderBudget, claimPlaceholderSlots, expandsFallback, renderScopedSlot, startsWithLoneComment } from './render-slots'

/**
 * Render island HTML on the server with the page's slots in the island's slot placeholders.
 * The island HTML leaves those placeholders empty. See `IslandSlotMarker`.
 */
export function renderIslandSlots (html: string, markers: MarkerSet, slots: Slots): VNode {
  if (!html.includes(markers.slot)) {
    return startsWithLoneComment(html)
      ? createElementVNode(Fragment, null, [createStaticVNode(html, 1)])
      : createStaticVNode(html, 1)
  }
  const vnodes = renderParts(html, markers, slots, { count: 0 }, 0)
  // Several parts mean a placeholder, which is what `anchorsIslandRoot` finds without rendering.
  return vnodes.length > 1 || startsWithLoneComment(html) ? createElementVNode(Fragment, null, vnodes) : vnodes[0]!
}

function renderParts (html: string, markers: MarkerSet, slots: Slots | undefined, budget: SlotPlaceholderBudget, depth: number): VNode[] {
  const vnodes: VNode[] = []
  let from = 0
  for (const { marker, end } of findSlotMarkers(html, markers)) {
    vnodes.push(createStaticVNode(html.slice(from, end), 1), renderPlaceholder(marker, markers, slots, budget, depth))
    from = end
  }
  vnodes.push(createStaticVNode(html.slice(from), 1))
  return vnodes
}

function renderPlaceholder ([name, props, slotScopeId, fallback]: IslandSlotMarker, markers: MarkerSet, slots: Slots | undefined, budget: SlotPlaceholderBudget, depth: number): VNode {
  const placeholderSlots = claimPlaceholderSlots(slots, name, budget)
  const fallbackSlots = placeholderSlots ? undefined : slots
  const renderFallback = () => expandsFallback(fallback, depth + 1, markers, budget)
    ? renderParts(fallback, markers, fallbackSlots, budget, depth + 1)
    : [createStaticVNode(fallback, 1)]
  return renderScopedSlot(placeholderSlots ?? NO_SLOTS, name, props ?? {}, renderFallback, slotScopeId)
}
