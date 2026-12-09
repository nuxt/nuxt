import { Fragment, createElementVNode, createStaticVNode, renderSlot } from 'vue'
import type { Slots, VNode } from 'vue'
import { type IslandSlotMarker, type MarkerSet, ownSlots } from './shared'
import { isSlotMarker, tryDecodeMarker } from './markers'

/**
 * Slot outlets of one island render that took a page slot so far.
 */
export interface SlotOutletBudget {
  count: number
  warned?: boolean
  /**
   * Whether the render already warned about a fallback nested past `MAX_FALLBACK_DEPTH`.
   */
  warnedDepth?: boolean
  /**
   * Budget that claims go to once this one is used up.
   */
  next?: SlotOutletBudget
}

interface FoundOutlet {
  marker: IslandSlotMarker
  /**
   * Index right after the opening comment, where the outlet's content goes.
   */
  end: number
}

// `slotScopeIds` is internal to Vue's VNode type.
type SlottedVNode = VNode & { slotScopeIds?: string[] }

// Each outlet renders the page's slot again, so island HTML from another app could repeat one
// outlet until the host runs out of memory. High enough for a `v-for` over a slot in a long list.
export const MAX_SLOT_OUTLETS = 1024
// Marker data carries its fallback HTML, which is written again each time a fallback renders.
// Nesting outlets in fallbacks would multiply the output, so deeper fallbacks stay plain HTML.
export const MAX_FALLBACK_DEPTH = 2

const COMMENT_END = '-->'

/**
 * Server render of island HTML with the page's slots rendered into the island's slot outlets,
 * which the island HTML leaves empty (see `IslandSlotMarker`).
 */
export function renderIslandSlots (html: string, markers: MarkerSet, slots: Slots): VNode {
  const vnodes = renderParts(html, markers, slots, { count: 0 }, 0)
  // Several parts mean an outlet, which is what `anchorsIslandRoot` finds without rendering.
  return vnodes.length > 1 || startsWithLoneComment(html) ? createElementVNode(Fragment, null, vnodes) : vnodes[0]!
}

/**
 * Whether the server render wraps island HTML in fragment anchors of its own, so that the client
 * builds the same root for a fetched island as for a hydrated one. Server and client share it.
 */
export function anchorsIslandRoot (html: string, markers: MarkerSet): boolean {
  return startsWithLoneComment(html) || !findOutlets(html, markers).next().done
}

/**
 * Page slots a slot outlet renders from, or `undefined` for its fallback: the page passes no such
 * slot, or the island render already used up `MAX_SLOT_OUTLETS`. Server and client share it.
 */
export function claimOutletSlots (slots: Slots | undefined, name: string, budget: SlotOutletBudget): Slots | undefined {
  if (!slots || ownSlots(slots, name) !== slots) { return }
  if (++budget.count <= MAX_SLOT_OUTLETS) { return slots }
  if (budget.next) { return claimOutletSlots(slots, name, budget.next) }
  if (import.meta.dev && !budget.warned) {
    budget.warned = true
    console.warn(`[nuxt] [islands] Island HTML has more than ${MAX_SLOT_OUTLETS} slot outlets for the page's slots, so the others render their fallback.`)
  }
}

/**
 * Whether the slot outlets in a fallback nested `depth` fallbacks deep are rendered, rather than
 * the fallback being kept as plain HTML past `MAX_FALLBACK_DEPTH`. Server and client share it.
 */
export function expandsFallback (fallback: string, depth: number, markers: MarkerSet, budget: SlotOutletBudget): boolean {
  if (depth <= MAX_FALLBACK_DEPTH) { return true }
  if (import.meta.dev && !budget.warnedDepth && fallback.includes(markers.slot)) {
    budget.warnedDepth = true
    console.warn(`[nuxt] [islands] Island HTML nests slots in slot fallbacks more than ${MAX_FALLBACK_DEPTH} deep, so the deeper slots are not rendered.`)
  }
  return false
}

// Vue hydrates a component root as one node unless it starts with `<!--[-->`, so a root of several
// nodes, such as a lone `v-load-client` component or teleport, needs anchors.
function startsWithLoneComment (html: string): boolean {
  return html.startsWith('<!--') && !html.startsWith('<!--[-->')
}

function renderParts (html: string, markers: MarkerSet, slots: Slots | undefined, budget: SlotOutletBudget, depth: number): VNode[] {
  const vnodes: VNode[] = []
  let from = 0
  for (const { marker, end } of findOutlets(html, markers)) {
    vnodes.push(createStaticVNode(html.slice(from, end), 1), renderOutlet(marker, markers, slots, budget, depth))
    from = end
  }
  vnodes.push(createStaticVNode(html.slice(from), 1))
  return vnodes
}

function renderOutlet ([name, props, slotScopeId, fallback]: IslandSlotMarker, markers: MarkerSet, slots: Slots | undefined, budget: SlotOutletBudget, depth: number): VNode {
  const outletSlots = claimOutletSlots(slots, name, budget)
  // Like the client, which claims the outlets of a fallback only where its own outlet took no slot.
  const fallbackSlots = outletSlots ? undefined : slots
  const renderFallback = () => expandsFallback(fallback, depth + 1, markers, budget)
    ? renderParts(fallback, markers, fallbackSlots, budget, depth + 1)
    : [createStaticVNode(fallback, 1)]
  const slot = renderSlot(outletSlots ?? {}, name, props ?? {}, renderFallback, true)
  if (slotScopeId) { (slot as SlottedVNode).slotScopeIds = [slotScopeId] }
  return slot
}

function* findOutlets (html: string, markers: MarkerSet): Generator<FoundOutlet> {
  const open = `<!--${markers.slot}[`
  const close = `<!--${markers.slotEnd}${COMMENT_END}`
  const lastClose = html.lastIndexOf(close)
  const commentEndFrom = createForwardSearch(html, COMMENT_END)
  for (let start = html.indexOf(open); start !== -1 && start < lastClose; start = html.indexOf(open, start + open.length)) {
    const commentEnd = commentEndFrom(start + open.length)
    if (commentEnd === -1) { return }
    const end = commentEnd + COMMENT_END.length
    const marker = html.startsWith(close, end) ? decodeOutletMarker(html, start + open.length - 1, commentEnd) : undefined
    if (marker) { yield { marker, end } }
  }
}

// Marker JSON never contains `-->` or `<`, so this also skips the outlets nested in a fallback.
function decodeOutletMarker (html: string, dataStart: number, dataEnd: number): IslandSlotMarker | undefined {
  if (html[dataEnd - 1] !== ']' || !isTagFree(html, dataStart, dataEnd)) { return }
  const tuple = tryDecodeMarker(html.slice(dataStart, dataEnd))
  return isSlotMarker(tuple) ? tuple : undefined
}

function isTagFree (html: string, from: number, to: number): boolean {
  const tag = html.indexOf('<', from)
  return tag === -1 || tag >= to
}

// Index of `search` at or after `from`, for `from` values that only grow. A match still ahead
// is reused, so a run of openers sharing one comment end is not searched once per opener.
function createForwardSearch (html: string, search: string): (from: number) => number {
  let found = -1
  return (from) => {
    if (found < from) { found = html.indexOf(search, from) }
    return found
  }
}
