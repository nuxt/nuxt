import type { VNode } from 'vue'
import {
  FRAGMENT_END,
  FRAGMENT_START,
  FRAGMENT_START_FALLBACK,
  type MarkerSet,
  createMarkerSet,
  findRegionEnd,
} from '../utils/markers'
import { anchorsIslandRoot } from '../utils/render-slots'
import {
  type DomToVNodeOptions,
  type WalkContext,
  collectMarkerAncestors,
  createEmptyWalkContext,
  findFragmentEnd,
  findPlaceholderEnd,
  fragmentToken,
  isFragmentStart,
  islandSiblingsAfter,
  readMarker,
  serializeNode,
  walkNode,
  wrapRoot,
} from './dom-walker'

const FRAGMENT_START_HTML = `<!--${FRAGMENT_START}-->`
const FRAGMENT_FALLBACK_START_HTML = `<!--${FRAGMENT_START_FALLBACK}-->`
const FRAGMENT_END_HTML = `<!--${FRAGMENT_END}-->`

/**
 * Convert a DOM node into a VNode tree.
 * Used to hydrate the server-rendered DOM of an island.
 */
export function domToVNode (start: Node, options: DomToVNodeOptions): VNode | undefined {
  const context = createEmptyWalkContext(options)
  // Vue hydrates a component root as one node, or a whole fragment when it starts with `<!--[-->`.
  // The walk stops there too, so no marker can claim the nodes after it.
  const end = hydratedRootEnd(start, context) ?? start
  context.bounds = { first: start, last: end }
  for (let current: Node | null = start; current; current = current.nextSibling) {
    collectMarkerAncestors(current, start.parentNode, context)
    if (current === end) { break }
  }
  return wrapRoot(walkNode(start as ChildNode, context, end.nextSibling).vnodes)
}

export function outerHTMLOf (start: Node, nonce: string): string {
  const markers = createMarkerSet(nonce)
  if (start.nodeType === Node.ELEMENT_NODE) {
    const html = (start as Element).outerHTML
    if (!html.includes(`<!--${markers.slot}[`)) { return html }
  }
  const context = createEmptyWalkContext({ nonce })
  const plainEnd = isFragmentStart(start) ? findFragmentEnd(start, null) : undefined
  if (plainEnd) { context.bounds = { first: start, last: plainEnd } }
  // Empty HTML makes the next mount fetch the island again.
  const end = rootEnd(start, context, plainEnd?.nextSibling ?? null)
  if (!end) { return '' }
  const copy = (start.ownerDocument ?? document).createDocumentFragment()
  for (let current: Node | null = start; current; current = current.nextSibling) {
    copy.append(current.cloneNode(true))
    if (current === end) { break }
  }
  if (emptySlotRegions(copy, nonce)) { return '' }
  let html = ''
  for (const node of copy.childNodes) { html += serializeNode(node) }
  return isFragmentStart(start) ? unwrapRootAnchors(html, markers) : html
}

// Returns `true` when a placeholder has no closing comment.
function emptySlotRegions (root: Node, nonce: string): boolean {
  // The copy gets its own context, as the live DOM's one caches the nodes of the live DOM.
  const context = createEmptyWalkContext({ nonce })
  const walker = (root.ownerDocument ?? document).createTreeWalker(root, NodeFilter.SHOW_COMMENT)
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const marker = readMarker(current as Comment, context)
    if (marker?.kind !== 'slot') { continue }
    // Unbalanced content is stripped too.
    const closing = findPlaceholderEnd(current as Comment, marker, context, null)?.closing
    if (!closing) { return true }
    while (current.nextSibling !== closing) { current.nextSibling!.remove() }
    // The walk resumes after the closer, so it never enters the removed content.
    walker.currentNode = closing
  }
  return false
}

function rootEnd (start: Node, context: WalkContext, stop: Node | null): Node | undefined {
  return isFragmentStart(start) ? findRegionEnd(islandSiblingsAfter(start, stop, context), fragmentToken) : start
}

function hydratedRootEnd (start: Node, context: WalkContext): Node | undefined {
  const end = isFragmentStart(start) ? findFragmentEnd(start, null) : undefined
  if (!end) { return rootEnd(start, context, null) }
  context.vuePairedParent = start.parentNode
  return end
}

function unwrapRootAnchors (html: string, markers: MarkerSet): string {
  const startLen = html.startsWith(FRAGMENT_FALLBACK_START_HTML) ? FRAGMENT_FALLBACK_START_HTML.length : FRAGMENT_START_HTML.length
  const inner = html.slice(startLen, -FRAGMENT_END_HTML.length)
  return anchorsIslandRoot(inner, markers) ? inner : html
}
