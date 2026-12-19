import { Fragment, createElementVNode, createStaticVNode, renderSlot } from 'vue'
import type { Slots, VNode } from 'vue'
import { type IslandSlotMarker, type MarkerSet, findSlotMarkers } from './markers'
import { renderDiagnostics } from '../../../app/diagnostics/render'

export interface SlotPlaceholderBudget {
  count: number
  warned?: boolean
  /**
   * Whether the render already warned about a fallback nested past `MAX_FALLBACK_DEPTH`.
   */
  warnedDepth?: boolean
  /**
   * Budget that claims go to once this one is used up.
   */
  next?: SlotPlaceholderBudget
}

type SlottedVNode = VNode & { slotScopeIds?: string[] }

// Each placeholder renders the page's slot again.
// Remote island HTML could repeat one placeholder until the host runs out of memory.
// High enough for a `v-for` over a slot in a long list.
export const MAX_SLOT_PLACEHOLDERS = 1024
// Marker data carries its fallback HTML, which is written again each time a fallback renders.
// Nested fallbacks would multiply the output, so deeper ones stay plain HTML.
export const MAX_FALLBACK_DEPTH = 2

// Null prototype, so a slot named after an inherited method such as `toString` finds nothing.
const NO_SLOTS: Slots = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ Object.create(null))

/**
 * Render island HTML on the server with the page's slots in the island's slot placeholders.
 * The island HTML leaves those placeholders empty. See `IslandSlotMarker`.
 */
export function renderIslandSlots (html: string, markers: MarkerSet, slots: Slots): VNode {
  const vnodes = renderParts(html, markers, slots, { count: 0 }, 0)
  // Several parts mean a placeholder, which is what `anchorsIslandRoot` finds without rendering.
  return vnodes.length > 1 || startsWithLoneComment(html) ? createElementVNode(Fragment, null, vnodes) : vnodes[0]!
}

/**
 * Tell whether the server render wraps island HTML in fragment anchors of its own.
 * The client then builds the same root for a fetched island as for a hydrated one.
 * Server and client share it.
 */
export function anchorsIslandRoot (html: string, markers: MarkerSet): boolean {
  return startsWithLoneComment(html) || !findSlotMarkers(html, markers).next().done
}

/**
 * Return the page slots a slot placeholder renders from, or `undefined` for its fallback.
 * The fallback renders when the page lacks that slot or the render used up `MAX_SLOT_PLACEHOLDERS`.
 * Server and client share it.
 */
export function claimPlaceholderSlots (slots: Slots | undefined, name: string, budget: SlotPlaceholderBudget): Slots | undefined {
  if (!slots || ownSlots(slots, name) !== slots) { return }
  if (++budget.count <= MAX_SLOT_PLACEHOLDERS) { return slots }
  if (budget.next) { return claimPlaceholderSlots(slots, name, budget.next) }
  if (import.meta.dev && !budget.warned) {
    budget.warned = true
    renderDiagnostics.NUXT_E4028({ max: MAX_SLOT_PLACEHOLDERS })
  }
}

/**
 * Tell whether the slot placeholders in a fallback nested `depth` fallbacks deep are rendered.
 * Past `MAX_FALLBACK_DEPTH` the fallback stays plain HTML. Server and client share it.
 */
export function expandsFallback (fallback: string, depth: number, markers: MarkerSet, budget: SlotPlaceholderBudget): boolean {
  if (depth <= MAX_FALLBACK_DEPTH) { return true }
  if (import.meta.dev && !budget.warnedDepth && fallback.includes(markers.slot)) {
    budget.warnedDepth = true
    renderDiagnostics.NUXT_E4029({ max: MAX_FALLBACK_DEPTH })
  }
  return false
}

/**
 * Return the page's slots if `name` is one of their own slot functions other than `fallback`, else none.
 * A slot marker's name comes from HTML, so it may be an inherited key or Vue's internal `_` flag.
 * `renderSlot` would otherwise call those.
 */
export function ownSlots (slots: Slots | undefined, name: string): Slots {
  return slots && isOwnSlot(slots, name) ? slots : NO_SLOTS
}

/**
 * Tell whether some slot name makes `ownSlots` return the page's slots.
 * A slot placeholder can then claim them.
 */
export function hasOwnSlot (slots: Slots | undefined): boolean {
  return !!slots && Object.getOwnPropertyNames(slots).some(name => isOwnSlot(slots, name))
}

/**
 * Call Vue's `renderSlot` for a slot placeholder, with the placeholder's slot scope id on the result.
 * Server and client share it.
 */
export function renderScopedSlot (slots: Slots, name: string, props: Record<string, any>, fallback: (() => VNode[]) | undefined, slotScopeId: string | null | undefined): VNode {
  const vnode = renderSlot(slots, name, props, fallback, true)
  if (slotScopeId) { (vnode as SlottedVNode).slotScopeIds = [slotScopeId] }
  return vnode
}

function isOwnSlot (slots: Slots, name: string): boolean {
  // `<NuxtIsland>` renders its `fallback` slot itself while loading or on error.
  return name !== '_' && name !== 'fallback' && Object.hasOwn(slots, name) && typeof slots[name] === 'function'
}

// Vue hydrates a component root as one node unless it starts with `<!--[-->`.
// A root of several nodes, such as a lone `v-load-client` component or teleport, needs anchors.
function startsWithLoneComment (html: string): boolean {
  return html.startsWith('<!--') && !html.startsWith('<!--[-->') && !html.startsWith('<!--[!-->')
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
