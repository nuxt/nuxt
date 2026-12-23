import { Fragment, Teleport, createElementVNode, createStaticVNode, createVNode } from 'vue'
import type { Slots, VNode } from 'vue'
import type { MarkerSet } from '#app/types'
import { type IslandSlotMarker, findEnabledTeleportMarkers, findSlotMarkers } from './markers'
import { NO_SLOTS, type SlotPlaceholderBudget, claimPlaceholderSlots, expandsFallback, renderScopedSlot, startsWithLoneComment } from './render-slots'

/**
 * Render island HTML on the server with the page's slots in the island's slot placeholders
 * and enabled island teleports mounted into the page's SSR teleport targets.
 * The island HTML leaves slot placeholders empty. See `IslandSlotMarker` and `IslandTeleportMarker`.
 * Without `markers`, the HTML is known to hold none.
 */
export function renderIslandSlots (html: string, markers: MarkerSet | undefined, slots: Slots, remote = false): VNode {
  if (!markers || (!html.includes(markers.slot) && (remote || !html.includes(markers.teleport)))) {
    return startsWithLoneComment(html)
      ? createElementVNode(Fragment, null, [createStaticVNode(html, 1)])
      : createStaticVNode(html, 1)
  }
  const vnodes = renderParts(html, markers, slots, { count: 0 }, { count: 0 }, 0, remote)
  // Several parts mean a placeholder or teleport, which is what `anchorsIslandRoot` finds without rendering.
  return vnodes.length > 1 || startsWithLoneComment(html) ? createElementVNode(Fragment, null, vnodes) : vnodes[0]!
}

function renderParts (
  html: string,
  markers: MarkerSet,
  slots: Slots | undefined,
  budget: SlotPlaceholderBudget,
  teleportBudget: SlotPlaceholderBudget,
  depth: number,
  remote: boolean,
): VNode[] {
  const slotMatches = html.includes(markers.slot) ? [...findSlotMarkers(html, markers)] : []
  const teleportMatches = !remote && html.includes(markers.teleport) ? [...findEnabledTeleportMarkers(html, markers)] : []
  if (slotMatches.length === 0 && teleportMatches.length === 0) {
    return [createStaticVNode(html, 1)]
  }
  const vnodes: VNode[] = []
  let from = 0
  let si = 0
  let ti = 0
  while (si < slotMatches.length || ti < teleportMatches.length) {
    const nextSlot = slotMatches[si]
    const nextTeleport = teleportMatches[ti]
    if (nextSlot && (!nextTeleport || nextSlot.end <= nextTeleport.commentEnd)) {
      si++
      if (nextSlot.end < from) { continue }
      vnodes.push(createStaticVNode(html.slice(from, nextSlot.end), 1), renderPlaceholder(nextSlot.marker, markers, slots, budget, teleportBudget, depth, remote))
      from = nextSlot.end
    } else if (nextTeleport) {
      ti++
      if (nextTeleport.commentEnd < from) { continue }
      const [to, , teleportHtml = ''] = nextTeleport.marker
      const teleportChildren = teleportHtml
        ? renderParts(teleportHtml, markers, slots, teleportBudget, teleportBudget, depth, remote)
        : []
      vnodes.push(
        createStaticVNode(html.slice(from, nextTeleport.commentEnd), 1),
        createVNode(Teleport, { to, disabled: false }, teleportChildren),
      )
      from = nextTeleport.end
    }
  }
  vnodes.push(createStaticVNode(html.slice(from), 1))
  return vnodes
}

function renderPlaceholder (
  [name, props, slotScopeId, fallback]: IslandSlotMarker,
  markers: MarkerSet,
  slots: Slots | undefined,
  budget: SlotPlaceholderBudget,
  teleportBudget: SlotPlaceholderBudget,
  depth: number,
  remote: boolean,
): VNode {
  const placeholderSlots = claimPlaceholderSlots(slots, name, budget)
  const fallbackSlots = placeholderSlots ? undefined : slots
  const renderFallback = () => expandsFallback(fallback, depth + 1, markers, budget)
    ? renderParts(fallback, markers, fallbackSlots, budget, teleportBudget, depth + 1, remote)
    : [createStaticVNode(fallback, 1)]
  return renderScopedSlot(placeholderSlots ?? NO_SLOTS, name, props ?? {}, renderFallback, slotScopeId)
}
