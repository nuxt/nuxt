import { Fragment, createElementVNode, createStaticVNode, renderSlot } from 'vue'
import type { Slots, VNode } from 'vue'
import { type IslandSlotMarker, type MarkerSet, isSlotMarker, tryDecodeMarker } from './markers'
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

interface FoundPlaceholder {
  marker: IslandSlotMarker
  /**
   * Index right after the opening comment, where the placeholder's content goes.
   */
  end: number
}

type SlottedVNode = VNode & { slotScopeIds?: string[] }

// Each placeholder renders the page's slot again, so island HTML from another app could repeat
// one placeholder until the host runs out of memory.
// High enough for a `v-for` over a slot in a long list.
export const MAX_SLOT_PLACEHOLDERS = 1024
// Marker data carries its fallback HTML, which is written again each time a fallback renders.
// Nesting placeholders in fallbacks would multiply the output, so deeper fallbacks stay plain HTML.
export const MAX_FALLBACK_DEPTH = 2

const COMMENT_END = '-->'

/**
 * Server render of island HTML with the page's slots rendered into the island's slot placeholders,
 * which the island HTML leaves empty (see `IslandSlotMarker`).
 */
export function renderIslandSlots (html: string, markers: MarkerSet, slots: Slots): VNode {
  const vnodes = renderParts(html, markers, slots, { count: 0 }, 0)
  // Several parts mean a placeholder, which is what `anchorsIslandRoot` finds without rendering.
  return vnodes.length > 1 || startsWithLoneComment(html) ? createElementVNode(Fragment, null, vnodes) : vnodes[0]!
}

/**
 * Whether the server render wraps island HTML in fragment anchors of its own, so that the client
 * builds the same root for a fetched island as for a hydrated one. Server and client share it.
 */
export function anchorsIslandRoot (html: string, markers: MarkerSet): boolean {
  return startsWithLoneComment(html) || !findPlaceholders(html, markers).next().done
}

/**
 * Page slots a slot placeholder renders from, or `undefined` for its fallback: the page passes no
 * such slot, or the island render already used up `MAX_SLOT_PLACEHOLDERS`.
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
 * Whether the slot placeholders in a fallback nested `depth` fallbacks deep are rendered, rather
 * than the fallback being kept as plain HTML past `MAX_FALLBACK_DEPTH`. Server and client share it.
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
 * The page's slots if `name` is one of their own slot functions other than `fallback`,
 * else an empty object. A slot marker's name comes from HTML, so it may be an inherited key
 * or Vue's internal `_` flag, which `renderSlot` would otherwise call.
 */
export function ownSlots (slots: Slots | undefined, name: string): Slots {
  // `<NuxtIsland>` renders its `fallback` slot itself while loading or on error.
  return slots && name !== '_' && name !== 'fallback' && Object.hasOwn(slots, name) && typeof slots[name] === 'function' ? slots : {}
}

// Vue hydrates a component root as one node unless it starts with `<!--[-->`, so a root of several
// nodes, such as a lone `v-load-client` component or teleport, needs anchors.
function startsWithLoneComment (html: string): boolean {
  return html.startsWith('<!--') && !html.startsWith('<!--[-->')
}

function renderParts (html: string, markers: MarkerSet, slots: Slots | undefined, budget: SlotPlaceholderBudget, depth: number): VNode[] {
  const vnodes: VNode[] = []
  let from = 0
  for (const { marker, end } of findPlaceholders(html, markers)) {
    vnodes.push(createStaticVNode(html.slice(from, end), 1), renderPlaceholder(marker, markers, slots, budget, depth))
    from = end
  }
  vnodes.push(createStaticVNode(html.slice(from), 1))
  return vnodes
}

function renderPlaceholder ([name, props, slotScopeId, fallback]: IslandSlotMarker, markers: MarkerSet, slots: Slots | undefined, budget: SlotPlaceholderBudget, depth: number): VNode {
  const placeholderSlots = claimPlaceholderSlots(slots, name, budget)
  // Like the client, which claims the placeholders of a fallback
  // only where its own placeholder took no slot.
  const fallbackSlots = placeholderSlots ? undefined : slots
  const renderFallback = () => expandsFallback(fallback, depth + 1, markers, budget)
    ? renderParts(fallback, markers, fallbackSlots, budget, depth + 1)
    : [createStaticVNode(fallback, 1)]
  const slot = renderSlot(placeholderSlots ?? {}, name, props ?? {}, renderFallback, true)
  if (slotScopeId) { (slot as SlottedVNode).slotScopeIds = [slotScopeId] }
  return slot
}

function* findPlaceholders (html: string, markers: MarkerSet): Generator<FoundPlaceholder> {
  const open = `<!--${markers.slot}[`
  const close = `<!--${markers.slotEnd}${COMMENT_END}`
  const lastClose = html.lastIndexOf(close)
  const commentEndFrom = createForwardSearch(html, COMMENT_END)
  for (let start = html.indexOf(open); start !== -1 && start < lastClose; start = html.indexOf(open, start + open.length)) {
    const commentEnd = commentEndFrom(start + open.length)
    if (commentEnd === -1) { return }
    const end = commentEnd + COMMENT_END.length
    const marker = html.startsWith(close, end) ? decodePlaceholderMarker(html, start + open.length - 1, commentEnd) : undefined
    if (marker) { yield { marker, end } }
  }
}

// Marker JSON never contains `-->` or `<`,
// so this also skips the placeholders nested in a fallback.
function decodePlaceholderMarker (html: string, dataStart: number, dataEnd: number): IslandSlotMarker | undefined {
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
