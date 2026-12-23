import { Comment, Fragment, Teleport, createElementVNode, createStaticVNode, createVNode, getCurrentInstance, isVNode } from 'vue'
import type { Slots, VNode } from 'vue'
import type { MarkerSet } from '#app/types'
import { type IslandSlotMarker, findEnabledTeleportMarkers, findSlotMarkers } from './markers'
import { NO_SLOTS, type SlotPlaceholderBudget, claimPlaceholderSlots, expandsFallback, renderScopedSlot, startsWithLoneComment } from './render-slots'
import { ssrContextOf } from '../ssr/render-state'
import { IslandSlot } from '../ssr/slot'
import { IslandTeleport } from '../ssr/teleport'

/**
 * Render island HTML on the server with the page's slots in the island's slot placeholders
 * and enabled island teleports mounted into the page's SSR teleport targets.
 * The island HTML leaves slot placeholders empty. See `IslandSlotMarker` and `IslandTeleportMarker`.
 * Without `markers`, the HTML is known to hold none.
 *
 * @remarks Inside another island, enabled teleports become teleports of that island instead.
 * The page then only mounts teleports marked with the nonce of an island it renders itself.
 */
export function renderIslandSlots (html: string, markers: MarkerSet | undefined, slots: Slots, remote = false): VNode {
  if (!markers || (!html.includes(markers.slot) && (remote || !html.includes(markers.teleport)))) {
    return startsWithLoneComment(html)
      ? createElementVNode(Fragment, null, [createStaticVNode(html, 1)])
      : createStaticVNode(html, 1)
  }
  const instance = getCurrentInstance()
  const nested = !!instance && !!ssrContextOf(instance)?.islands
  const vnodes = renderParts(html, markers, slots, { count: 0 }, { count: 0 }, 0, remote, nested)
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
  nested: boolean,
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
      vnodes.push(createStaticVNode(html.slice(from, nextSlot.end), 1), renderPlaceholder(nextSlot.marker, markers, slots, budget, teleportBudget, depth, remote, nested))
      from = nextSlot.end
    } else if (nextTeleport) {
      ti++
      if (nextTeleport.commentEnd < from) { continue }
      const [to, , teleportHtml = ''] = nextTeleport.marker
      const teleportChildren = teleportHtml
        ? renderParts(teleportHtml, markers, slots, teleportBudget, teleportBudget, depth, remote, nested)
        : []
      vnodes.push(
        createStaticVNode(html.slice(from, nested ? nextTeleport.start : nextTeleport.commentEnd), 1),
        nested
          ? createVNode(IslandTeleport, { props: { to }, content: teleportChildren })
          : createVNode(Teleport, { to, disabled: false }, teleportChildren),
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
  nested: boolean,
): VNode {
  const placeholderSlots = claimPlaceholderSlots(slots, name, budget)
  const fallbackSlots = placeholderSlots ? undefined : slots
  const renderFallback = () => expandsFallback(fallback, depth + 1, markers, budget)
    ? renderParts(fallback, markers, fallbackSlots, budget, teleportBudget, depth + 1, remote, nested)
    : [createStaticVNode(fallback, 1)]
  const vnode = renderScopedSlot(placeholderSlots ?? NO_SLOTS, name, props ?? {}, renderFallback, slotScopeId)
  if (nested && placeholderSlots && fallback) { passFallback(vnode, renderFallback) }
  return vnode
}

// The page may leave a slot of the outer island empty.
// If that slot is all the content of a nested island's slot, it gets the fallback of the nested one.
function passFallback (content: VNode, renderFallback: () => VNode[]): void {
  let slot: VNode | undefined
  let children: unknown[] = [content]
  while (children.length === 1) {
    const [child] = children
    if (!isVNode(child)) { return }
    if (child.type === IslandSlot) {
      slot = child
      children = child.props!.fallback ?? []
    } else if (child.type === Fragment && Array.isArray(child.children)) {
      children = child.children
    } else {
      return
    }
    children = children.filter(child => !isEmpty(child))
  }
  if (slot && children.length === 0) { slot.props!.fallback = renderFallback() }
}

function isEmpty (child: unknown): boolean {
  return isVNode(child) && (child.type === Comment || (child.type === Fragment && Array.isArray(child.children) && child.children.every(isEmpty)))
}
