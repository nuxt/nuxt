import { renderSlot } from 'vue'
import type { Slots, VNode } from 'vue'
import { VUE_SCOPE_ID_RE } from '#app/components/island-shared'
import { type MarkerSet, findEnabledTeleportMarkers, findSlotMarkers } from './markers'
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
export const NO_SLOTS: Slots = /* @__PURE__ */ Object.freeze(/* @__PURE__ */ Object.create(null))

/**
 * Tell whether the server render wraps island HTML in fragment anchors of its own.
 * The client then builds the same root for a fetched island as for a hydrated one.
 * Server and client share it.
 */
export function anchorsIslandRoot (html: string, markers: MarkerSet, remote = false): boolean {
  return startsWithLoneComment(html)
    || !findSlotMarkers(html, markers).next().done
    || (!remote && !findEnabledTeleportMarkers(html, markers).next().done)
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
  if (slotScopeId) {
    const ids = slotScopeId.trim().split(/\s+/).filter(id => VUE_SCOPE_ID_RE.test(id))
    if (ids.length) { (vnode as SlottedVNode).slotScopeIds = ids }
  }
  return vnode
}

function isOwnSlot (slots: Slots, name: string): boolean {
  // `<NuxtIsland>` renders its `fallback` slot itself while loading or on error.
  // The slot is read first, which tracks it even while the page lacks it.
  return name !== '_' && name !== 'fallback' && typeof slots[name] === 'function' && Object.hasOwn(slots, name)
}

// Vue hydrates a component root as one node unless it starts with `<!--[-->`.
// A root of several nodes, such as a lone `v-load-client` component or teleport, needs anchors.
export function startsWithLoneComment (html: string): boolean {
  return html.startsWith('<!--') && !html.startsWith('<!--[-->') && !html.startsWith('<!--[!-->')
}
