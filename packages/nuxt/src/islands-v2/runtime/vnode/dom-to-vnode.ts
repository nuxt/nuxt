import type { VNode } from 'vue'
import {
  FRAGMENT_END,
  FRAGMENT_START,
  type MarkerSet,
  createMarkerSet,
  findRegionEnd,
} from '../utils/markers'
import { anchorsIslandRoot } from '../utils/render-slots'
import {
  type DomToVNodeOptions,
  type WalkContext,
  closesFragment,
  collectMarkerAncestors,
  createEmptyWalkContext,
  decodeMarkerComment,
  findFragmentEnd,
  fragmentToken,
  isCommentWith,
  isFragmentStart,
  islandSiblingsAfter,
  serializeNode,
  siblingsAfter,
  walkNode,
  wrapRoot,
} from './dom-walker'

const FRAGMENT_START_HTML = `<!--${FRAGMENT_START}-->`
const FRAGMENT_END_HTML = `<!--${FRAGMENT_END}-->`

/**
 * convert a DOM node into a VNode tree.
 * Used to hydrate the server-rendered DOM of an island.
 */
export function domToVNode (start: Node, options: DomToVNodeOptions): VNode | undefined {
  const context = createEmptyWalkContext(options)
  // Vue's hydration gives a component root one node, or a whole fragment when it starts with `<!--[-->`, so the walk stops there too and no marker can claim the nodes after it.
  const end = hydratedRootEnd(start, context) ?? start
  scopeWalkContext(context, start, end)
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
  if (emptySlotRegions(copy, markers)) { return '' }
  let html = ''
  for (const node of copy.childNodes) { html += serializeNode(node) }
  return isFragmentStart(start) ? unwrapRootAnchors(html, markers) : html
}

function scopeWalkContext (context: WalkContext, start: Node, end: Node): void {
  context.bounds = { first: start, last: end }
  for (let current: Node | null = start; current; current = current.nextSibling) {
    collectMarkerAncestors(current, start.parentNode, context)
    if (current === end) { break }
  }
}

// Returns `true` when a placeholder has no closing comment.
function emptySlotRegions (root: Node, markers: MarkerSet): boolean {
  const walker = (root.ownerDocument ?? document).createTreeWalker(root, NodeFilter.SHOW_COMMENT)
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (decodeMarkerComment((current as Comment).data, [markers], undefined)?.kind !== 'slot') { continue }
    const next = current.nextSibling
    if (next && isCommentWith(next, markers.slotEnd)) {
      walker.currentNode = next
      continue
    }
    const closing = next && isFragmentStart(next) ? findFilledPlaceholderEnd(current, next, markers) : undefined
    if (!closing) { return true }
    while (current.nextSibling !== closing) { current.nextSibling!.remove() }
    // The walk resumes after the closer, so it never enters the removed content.
    walker.currentNode = closing
  }
  return false
}

// `findPlaceholderEnd` for a detached copy, which has no walk context.
function findFilledPlaceholderEnd (open: Node, first: Node, markers: MarkerSet): ChildNode | undefined {
  const anchored = findRegionEnd(siblingsAfter(open, null), (node) => {
    if (node.nodeType !== Node.COMMENT_NODE) { return }
    if ((node as Comment).data === markers.slotEnd) { return 'close' }
    return decodeMarkerComment((node as Comment).data, [markers], undefined)?.kind === 'slot' ? 'open' : undefined
  })
  return anchored && closesFragment(first, anchored) ? anchored : undefined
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
  const inner = html.slice(FRAGMENT_START_HTML.length, -FRAGMENT_END_HTML.length)
  return anchorsIslandRoot(inner, markers) ? inner : html
}
