import {
  Fragment,
  type Slots,
  Static,
  Suspense,
  Teleport,
  type VNode,
  cloneVNode,
  createCommentVNode,
  createElementVNode,
  createStaticVNode,
  createVNode,
  defineComponent,
  h,
  isVNode,
} from 'vue'
import { escapeHtml } from '@vue/shared'
import {
  type IslandComponentMarker,
  type IslandSlotMarker,
  type IslandTeleportMarker,
  type MarkerSet,
  VNODE_RESERVED_PROPS,
  createMarkerSet,
} from './shared'
import {
  FRAGMENT_END,
  FRAGMENT_START,
  type RegionToken,
  TELEPORT_END,
  TELEPORT_START,
  findRegionEnd,
  hasMarkerPrefix,
  isComponentMarker,
  isSlotMarker,
  isTeleportMarker,
  tryDecodeMarker,
} from './markers'
import loader from './loader'
import { MAX_FALLBACK_DEPTH, MAX_SLOT_OUTLETS, type SlotOutletBudget, anchorsIslandRoot, claimOutletSlots, expandsFallback } from './render-slots'
import slotOutlet from './slot-outlet'

export interface DomToVNodeOptions {
  /**
   * Nonce of the island's own markers. Comments without an accepted nonce stay plain comments.
   */
  nonce: string
  /**
   * Nonces of nested islands whose markers the HTML includes, accepted besides `nonce`.
   */
  nonces?: readonly string[]
  /**
   * Makes static runs reuse the live DOM nodes in place, as hydration needs.
   *
   * @default true
   * @remarks `false` suits a detached DOM, such as HTML parsed from a fetch; `htmlToVNode` always sets it.
   */
  adopt?: boolean
  /**
   * Tree currently rendered for the island; its static runs are reused where the new DOM is unchanged.
   */
  previous?: VNode
  /**
   * Slots the page passed to the island, rendered at the island's slot outlets.
   */
  slots?: Slots
  /**
   * Source of an island fetched from another app. Its teleport markers stay plain comments,
   * and its client components stay static unless their chunk is listed.
   */
  remote?: RemoteIsland
}

/**
 * Slot outlet budgets of one island render on the client.
 */
export interface IslandOutletBudgets {
  /**
   * Outlets in the island's HTML, which the server render counts too.
   */
  inline: SlotOutletBudget
  /**
   * Outlets in the content of enabled teleports, which the server render never fills.
   */
  teleport: SlotOutletBudget
  /**
   * Number of slot fallbacks the HTML is nested in, checked with `expandsFallback`.
   *
   * @default 0
   */
  fallbackDepth?: number
}

export interface RemoteIsland {
  /**
   * Base URL the island was fetched from.
   */
  source: string
  /**
   * Client path of each chunk the host may import from `source`, by chunk ref,
   * already checked with `isChunkPath`.
   */
  chunks?: Record<string, string>
}

type DecodedMarker =
  | { kind: 'component', tuple: IslandComponentMarker, markers: MarkerSet }
  | { kind: 'teleport', tuple: IslandTeleportMarker, markers: MarkerSet }
  | { kind: 'slot', tuple: IslandSlotMarker, markers: MarkerSet }

interface WalkContext {
  adopt: boolean
  /**
   * First and last node of a hydrated island. The other children of its parent belong to the page
   * or to other islands, so they are never numbered in `positions`.
   */
  bounds?: { first: Node, last: Node }
  /**
   * Closing comment of each region opener matched so far, such as a marker or a fragment start.
   *
   * @remarks `null` marks an opener without one
   */
  closings: WeakMap<Comment, Comment | null>
  /**
   * Index of each node among its siblings, numbered for a whole sibling list at once.
   */
  positions: WeakMap<Node, number>
  /**
   * Parents whose children are numbered in `positions`.
   */
  numbered: WeakSet<Node>
  /**
   * Cache of the decoded marker of each comment read so far.
   *
   * @remarks `null` marks a plain comment
   */
  decoded: WeakMap<Comment, DecodedMarker | null>
  /**
   * Elements that contain a marker. They become element VNodes, never part of a static run.
   */
  markerAncestors: Set<Node>
  /**
   * Prefixes of the accepted nonces. A comment is a marker only with one of them and valid data.
   */
  markerSets: MarkerSet[]
  options: DomToVNodeOptions
  outlets: IslandOutletBudgets
  /**
   * Reads every comment as a plain comment, for HTML that only stays on screen until it is replaced.
   */
  plain?: boolean
  /**
   * Parent whose children pair their fragment anchors as Vue pairs them, without stepping over
   * the content of slot outlets.
   */
  vuePairedParent?: Node | null
  /**
   * Static runs of the previous tree by `staticRunKey`, the last one in document order first.
   */
  previousRuns?: Map<string, VNode[]>
  /**
   * Makes each static node a `StaticNode` component carrying its HTML, instead of a static run
   * pointing at parsed nodes, so copies made with `cloneVNodes` can mount anywhere.
   */
  serialize?: boolean
}

interface WalkResult {
  next: ChildNode | null
  vnodes: VNode[]
}

type InternalVNode = VNode & { ssContent?: VNode | null, ssFallback?: VNode | null, memo?: unknown[] }

const COMMENT_NODE = 8
const ELEMENT_NODE = 1
const SHOW_COMMENT = 128
const TEXT_NODE = 3
const FRAGMENT_START_HTML = `<!--${FRAGMENT_START}-->`
const FRAGMENT_END_HTML = `<!--${FRAGMENT_END}-->`
let STATIC_RUN_ID = 0

/**
 * Build a VNode tree that hydrates the island's server-rendered DOM, starting at its root node.
 */
export function domToVNode (start: Node, options: DomToVNodeOptions): VNode | undefined {
  const context = createEmptyWalkContext(options)
  // Vue's hydration gives a component root one node, or a whole fragment when it starts with
  // `<!--[-->`, so the walk stops there too and no marker can claim the nodes after it.
  const end = hydratedRootEnd(start, context) ?? start
  scopeWalkContext(context, start, end)
  return wrapRoot(walkNode(start as ChildNode, context, end.nextSibling).vnodes)
}

/**
 * Parse island HTML for a client update. Pass the rendered tree as `previous`
 * to reuse its unchanged static runs.
 */
export function htmlToVNode (html: string, options: DomToVNodeOptions): VNode | undefined {
  const { content } = parseHtml(html)
  if (!content.firstChild) { return }
  const context = createWalkContextForScope(content, content, { ...options, adopt: false })
  // The same root as the hydrated server render, so that a refresh patches the island in place.
  if (anchorsIslandRoot(html, context.markerSets[0]!)) {
    return createElementVNode(Fragment, null, walkSiblings(content.firstChild, null, context))
  }
  if (content.childNodes.length === 1) { return wrapRoot(walkNode(content.firstChild, context, null).vnodes) }
  const children = walkSiblings(content.firstChild, null, context)
  if (children.length === 1 && children[0]?.type === Fragment) { return children[0] }
  return createElementVNode(Fragment, null, children)
}

/**
 * Parse island HTML into sibling VNodes, for slot, fallback and teleport content. Code that renders
 * the result more than once must render copies made with `cloneVNodes`, not the result itself.
 */
export function htmlToVNodes (html: string, options: DomToVNodeOptions, outlets: IslandOutletBudgets = createOutletBudgets()): VNode[] {
  return parseVNodes(html, options, outlets)
}

/**
 * HTML of a hydrated island, stored in its payload entry, as its response had it: slot outlets are
 * emptied, as a later render fills them again, and anchors the server render added are left out.
 */
export function outerHTMLOf (start: Node, nonce: string): string {
  const context = createEmptyWalkContext({ nonce })
  // Vue's hydration ends the island at its plain fragment end, so no outlet is looked for past it.
  // An outlet whose closing comment lies past it makes the HTML below empty.
  const plainEnd = isFragmentStart(start) ? findFragmentEnd(start, null) : undefined
  if (plainEnd) { context.bounds = { first: start, last: plainEnd } }
  // Without its end, the island's extent is unknown.
  // Empty HTML makes the next mount fetch the island again.
  const end = rootEnd(start, context, plainEnd?.nextSibling ?? null)
  if (!end) { return '' }
  const markers = createMarkerSet(nonce)
  const copy = (start.ownerDocument ?? document).createDocumentFragment()
  for (let current: Node | null = start; current; current = current.nextSibling) {
    copy.append(current.cloneNode(true))
    if (current === end) { break }
  }
  // An outlet without its closing comment means the island ended early, so its HTML is incomplete.
  if (emptySlotRegions(copy, markers)) { return '' }
  let html = ''
  for (const node of copy.childNodes) { html += serializeNode(node) }
  return isFragmentStart(start) ? unwrapRootAnchors(html, markers) : html
}

/**
 * Copy VNodes built by the DOM walk into ones Vue has never mounted. Vue mounts a component VNode
 * that still holds the `el` of an earlier mount by hydrating that stale DOM, so reused VNodes break.
 */
export function cloneVNodes (vnodes: VNode[]): VNode[] {
  return vnodes.map(cloneVNodeTree)
}

/**
 * Renders the HTML of one static node. Each instance owns its `Static` VNode, so copies of the same
 * walk result can mount side by side. One node per component, as Vue hydrates a component root
 * as a single DOM node.
 */
const StaticNode = /* @__PURE__ */ defineComponent({
  name: 'NuxtIslandStaticNode',
  props: {
    html: {
      type: String,
      required: true,
    },
  },
  setup (props) {
    const vnode = createStaticVNode(props.html, 1)
    return () => vnode
  },
})

function parseHtml (html: string): HTMLTemplateElement {
  const template = document.createElement('template')
  template.innerHTML = html
  return template
}

function parseVNodes (html: string, options: DomToVNodeOptions, outlets: IslandOutletBudgets, plain = false): VNode[] {
  const { content } = parseHtml(html)
  if (!content.firstChild) { return [] }
  // Serialized runs never reuse the previous tree,
  // so it is not indexed again for each piece of HTML.
  const context = createEmptyWalkContext({ ...options, adopt: false, previous: undefined })
  context.plain = plain
  context.serialize = true
  context.outlets = outlets
  collectMarkerAncestors(content, content, context)
  return walkSiblings(content.firstChild, null, context)
}

function scopeWalkContext (context: WalkContext, start: Node, end: Node): void {
  context.bounds = { first: start, last: end }
  for (let current: Node | null = start; current; current = current.nextSibling) {
    collectMarkerAncestors(current, start.parentNode, context)
    if (current === end) { break }
  }
}

function createWalkContextForScope (
  scopeRoot: Node,
  islandParent: Node | null,
  options: DomToVNodeOptions,
): WalkContext {
  const context = createEmptyWalkContext(options)
  collectMarkerAncestors(scopeRoot, islandParent, context)
  return context
}

function createEmptyWalkContext (options: DomToVNodeOptions): WalkContext {
  return {
    adopt: options.adopt ?? true,
    closings: new WeakMap(),
    decoded: new WeakMap(),
    markerAncestors: new Set(),
    markerSets: [options.nonce, ...options.nonces ?? []].map(createMarkerSet),
    options,
    numbered: new WeakSet(),
    outlets: createOutletBudgets(),
    positions: new WeakMap(),
    previousRuns:
      options.adopt === false && options.previous ? collectStaticRuns(options.previous) : undefined,
  }
}

function collectMarkerAncestors (
  scopeRoot: Node,
  islandParent: Node | null,
  context: WalkContext,
): void {
  const ancestors = context.markerAncestors
  const ownerDocument = scopeRoot.ownerDocument ?? document
  const treeWalker = ownerDocument.createTreeWalker(scopeRoot, SHOW_COMMENT)

  for (let current = treeWalker.nextNode(); current; current = treeWalker.nextNode()) {
    if (!readMarker(current as Comment, context)) { continue }

    for (let ancestor = current.parentNode; ancestor && ancestor !== islandParent;) {
      // An ancestor already listed had all of its own ancestors listed with it.
      if (ancestors.has(ancestor)) { break }
      if (ancestor.nodeType === ELEMENT_NODE) { ancestors.add(ancestor) }
      ancestor = ancestor.parentNode
    }
  }
}

/**
 * Walk one node into its VNodes and return the sibling to continue from, never past `stop`:
 * a region whose end lies at or after `stop` reads as a plain comment.
 */
function walkNode (node: ChildNode, context: WalkContext, stop: Node | null): WalkResult {
  // Fragment anchors carry no nonce; one without a matching end (e.g. from raw HTML) stays a comment.
  const fragmentEnd = isFragmentStart(node) ? findCachedRegionEnd(node as Comment, fragmentToken, context, stop, true) : undefined
  if (fragmentEnd) {
    const children = walkSiblings(node.nextSibling, fragmentEnd, context)
    return {
      next: fragmentEnd.nextSibling,
      vnodes: [createElementVNode(Fragment, null, children)],
    }
  }

  if (node.nodeType === COMMENT_NODE) {
    const marker = readMarker(node as Comment, context)
    const result = marker && handleMarkerComment(node as Comment, marker, context, stop)
    return (
      result || { next: node.nextSibling, vnodes: [createCommentVNode((node as Comment).data)] }
    )
  }

  if (node.nodeType === ELEMENT_NODE && context.markerAncestors.has(node)) {
    return {
      next: node.nextSibling,
      vnodes: [createElementVNode(
        (node as Element).localName,
        readAttributes(node as Element) ?? null,
        walkSiblings(node.firstChild, null, context),
      )],
    }
  }
  if (isStaticNode(node)) {
    return { next: node.nextSibling, vnodes: createStaticRun([node], context) }
  }
  return { next: node.nextSibling, vnodes: [] }
}

function walkSiblings (first: ChildNode | null, stop: Node | null, context: WalkContext): VNode[] {
  const vnodes: VNode[] = []
  const staticRun: Node[] = []

  for (let current = first; current && current !== stop;) {
    // Consecutive static nodes share one run instead of a VNode each.
    if (isStaticNode(current) && !context.markerAncestors.has(current)) {
      staticRun.push(current)
      current = current.nextSibling
      continue
    }
    if (staticRun.length > 0) {
      pushAll(vnodes, createStaticRun(staticRun, context))
      staticRun.length = 0
    }
    const result = walkNode(current, context, stop)
    vnodes.push(...result.vnodes)
    current = result.next
  }

  if (staticRun.length > 0) { pushAll(vnodes, createStaticRun(staticRun, context)) }
  return vnodes
}

// A loop, not `push(...items)`: a fallback can hold more nodes than a call takes arguments.
function pushAll (target: VNode[], items: VNode[]): void {
  for (const item of items) { target.push(item) }
}

/**
 * VNodes for a decoded marker, or `undefined` when its closing comment or teleport anchors are missing.
 */
function handleMarkerComment (
  comment: Comment,
  marker: DecodedMarker,
  context: WalkContext,
  stop: Node | null,
): WalkResult | undefined {
  if (marker.kind === 'slot') {
    return handleSlotMarker(comment, marker, context, stop)
  }

  if (marker.kind === 'component') {
    const closing = findClosingMarker(comment, marker, context, stop)
    if (!closing) { return }
    return {
      next: closing.nextSibling,
      vnodes: [
        createCommentVNode(comment.data),
        renderClientComponent(
          marker.tuple,
          context.options,
          mountFallback(comment, closing, marker.tuple, context),
          reserveOutlets(comment.nextSibling, closing, context),
        ),
        createCommentVNode(marker.markers.componentEnd),
      ],
    }
  }

  const start = comment.nextSibling
  if (!start || start === stop || start.nodeType !== COMMENT_NODE || (start as Comment).data !== TELEPORT_START) { return }
  const end = findCachedRegionEnd(start as Comment, teleportToken, context, stop, true)
  if (!end) { return }
  const [to, disabled, html] = marker.tuple
  // Disabled content sits inline. Enabled content was rendered into the target,
  // so its HTML comes from the marker.
  const children = disabled
    ? walkSiblings(start.nextSibling, end, context)
    : parseVNodes(html ?? '', context.options, { ...context.outlets, inline: context.outlets.teleport })
  return {
    next: end.nextSibling,
    vnodes: [createCommentVNode(comment.data), createVNode(Teleport, { to, disabled }, children)],
  }
}

/**
 * Render the page's slot at a slot outlet, or the marker's fallback HTML
 * when the page passes no such slot.
 */
function handleSlotMarker (
  comment: Comment,
  marker: Extract<DecodedMarker, { kind: 'slot' }>,
  context: WalkContext,
  stop: Node | null,
): WalkResult | undefined {
  const unbalanced = findUnbalancedOutletEnd(comment, context, stop)
  if (unbalanced) { return renderUnbalancedOutlet(comment, marker, unbalanced, context) }
  const closing = findOutletEnd(comment, marker, context, stop)
  if (!closing) { return }
  const [name, props, slotScopeId, fallback] = marker.tuple
  // Claimed before the fallback is parsed, in the order the server render claims outlets.
  const islandSlots = claimOutletSlots(context.options.slots, name, context.outlets.inline)
  // As on the server, the outlets of a fallback only get the page's slots
  // when its own outlet did not.
  const fallbackOptions = islandSlots ? { ...context.options, slots: undefined } : context.options
  const fallbackOutlets = fallbackOutletsOf(context.outlets)
  // A claimed outlet only shows its fallback when the slot renders nothing, so it does not warn.
  const expand = islandSlots
    ? fallbackOutlets.fallbackDepth <= MAX_FALLBACK_DEPTH
    : expandsFallback(fallback, fallbackOutlets.fallbackDepth, marker.markers, context.outlets.inline)
  return {
    next: closing.nextSibling,
    vnodes: [
      createCommentVNode(comment.data),
      h(slotOutlet, {
        islandSlots,
        name,
        slotProps: props,
        fallback: parseVNodes(fallback, fallbackOptions, fallbackOutlets, !expand),
        slotScopeId: slotScopeId ?? undefined,
      }),
      createCommentVNode(marker.markers.slotEnd),
    ],
  }
}

// The outlet's content stays static, its stray fragment starts turned into plain comments,
// as Vue removes every node after a `<!--[-->` it cannot pair when hydrating it.
function renderUnbalancedOutlet (open: Comment, marker: Extract<DecodedMarker, { kind: 'slot' }>, closing: Comment, context: WalkContext): WalkResult {
  claimUnbalancedOutlet(marker, context)
  const start = open.nextSibling!
  const end = closing.previousSibling!
  for (const stray of unmatchedAnchors(start, end).starts) { stray.data = '' }
  return {
    next: closing.nextSibling,
    vnodes: [
      createCommentVNode(open.data),
      createElementVNode(Fragment, null, walkSiblings(start.nextSibling, end, plainContextOf(context))),
      createCommentVNode(marker.markers.slotEnd),
    ],
  }
}

// The outlet claims its page slot as the server render did,
// so the outlets after it get the same slots on both sides.
function claimUnbalancedOutlet (marker: Extract<DecodedMarker, { kind: 'slot' }>, context: WalkContext): boolean {
  if (import.meta.dev) {
    console.warn(`[nuxt] [islands] The content of the island's \`${marker.tuple[0]}\` slot holds unbalanced fragment comments (\`<!--[-->\` or \`<!--]-->\`), so it is not hydrated.`)
  }
  return !!claimOutletSlots(context.options.slots, marker.tuple[0], context.outlets.inline)
}

// Markers inside belong to HTML that is not hydrated, so they read as plain comments.
function plainContextOf (context: WalkContext): WalkContext {
  return { ...context, markerAncestors: new Set(), plain: true, previousRuns: undefined }
}

/**
 * Decode and validate a marker comment, caching the result per comment; `null` means a plain comment.
 */
function readMarker (comment: Comment, context: WalkContext): DecodedMarker | null {
  if (context.plain) { return null }
  let marker = context.decoded.get(comment)
  if (marker === undefined) {
    marker = decodeMarkerComment(comment.data, context.markerSets, context.options.remote)
    context.decoded.set(comment, marker)
  }
  return marker
}

/**
 * Decode comment data into a marker when it has an accepted prefix and valid data, else `null`.
 * For a remote island, teleport markers are ignored, or its server could place content anywhere
 * in the host page; component markers only count when the host may import their chunk.
 */
function decodeMarkerComment (data: string, markerSets: MarkerSet[], remote: RemoteIsland | undefined): DecodedMarker | null {
  // Only the island's own slot outlets are filled; a nested island's slot markers stay plain comments.
  const own = markerSets[0]!
  if (hasMarkerPrefix(data, own.slot)) {
    const tuple = tryDecodeMarker(data.slice(own.slot.length))
    return isSlotMarker(tuple) ? { kind: 'slot', tuple, markers: own } : null
  }
  for (const markers of markerSets) {
    if (hasMarkerPrefix(data, markers.component)) {
      const tuple = tryDecodeMarker(data.slice(markers.component.length))
      if (!isComponentMarker(tuple)) { return null }
      if (remote && !(remote.chunks && Object.hasOwn(remote.chunks, tuple[1]))) { return null }
      return { kind: 'component', tuple, markers }
    }
    if (remote) { continue }
    if (hasMarkerPrefix(data, markers.teleport)) {
      const tuple = tryDecodeMarker(data.slice(markers.teleport.length))
      return isTeleportMarker(tuple) ? { kind: 'teleport', tuple, markers } : null
    }
  }
  return null
}

/**
 * Find the closing comment of a component or slot marker. Only valid markers
 * of the same kind and nonce count as nested regions.
 */
function findClosingMarker (start: Comment, open: DecodedMarker, context: WalkContext, stop: Node | null): Comment | undefined {
  const end = open.kind === 'slot' ? open.markers.slotEnd : open.markers.componentEnd
  return findCachedRegionEnd(start, (node) => {
    if (node.nodeType !== COMMENT_NODE) { return }
    if ((node as Comment).data === end) { return 'close' }
    const marker = readMarker(node as Comment, context)
    return marker?.kind === open.kind && marker.markers === open.markers ? 'open' : undefined
  }, context, stop)
}

// The server fills only an outlet whose closing comment directly follows its opening one,
// putting one fragment in between.
function findOutletEnd (open: Comment, marker: DecodedMarker, context: WalkContext, stop: Node | null): Comment | undefined {
  const next = open.nextSibling
  if (next && next !== stop && isCommentWith(next, marker.markers.slotEnd)) { return next as Comment }
  return filledOutletEnd(open, context, stop)
}

// A filled outlet whose fragment holds unbalanced anchors, such as a `<!--[-->` or `<!--]-->`
// comment the page's slot rendered. Vue would pair them with other anchors,
// so it cannot be hydrated.
function findUnbalancedOutletEnd (open: Comment, context: WalkContext, stop: Node | null): Comment | undefined {
  const closing = filledOutletEnd(open, context, stop)
  if (!closing) { return }
  const { starts, ends } = unmatchedAnchors(open.nextSibling!, closing.previousSibling!)
  return starts.length > 0 || ends > 0 ? closing : undefined
}

// Closing comment of a slot outlet that the server filled with one fragment.
function filledOutletEnd (open: Node, context: WalkContext, stop: Node | null): Comment | undefined {
  const first = open.nextSibling
  if (!first || first === stop || !isFragmentStart(first) || open.nodeType !== COMMENT_NODE) { return }
  const marker = readMarker(open as Comment, context)
  if (marker?.kind !== 'slot') { return }
  const closing = findClosingMarker(open as Comment, marker, context, stop)
  return closing && closesFragment(first, closing) ? closing : undefined
}

// Fragment anchors strictly between `start` and `end` that have no partner between them.
function unmatchedAnchors (start: Node, end: Node): { starts: Comment[], ends: number } {
  const starts: Comment[] = []
  let ends = 0
  for (const node of siblingsAfter(start, end)) {
    const token = fragmentToken(node)
    if (token === 'open') {
      starts.push(node as Comment)
    } else if (token === 'close' && !starts.pop()) {
      ends++
    }
  }
  return { starts, ends }
}

// One pass matches every opener of the same kind up to `stop` or to the closing of `start`,
// so a run of unclosed openers is not scanned once per opener.
function findCachedRegionEnd (start: Comment, tokenOf: (node: Node) => RegionToken, context: WalkContext, stop: Node | null, skipOutlets = false): Comment | undefined {
  if (!context.closings.has(start)) {
    const pending: Comment[] = [start]
    const skips = skipOutlets && start.parentNode !== context.vuePairedParent
    for (const node of skips ? islandSiblingsAfter(start, stop, context) : siblingsAfter(start, stop)) {
      const token = tokenOf(node)
      if (token === 'open') {
        pending.push(node as Comment)
      } else if (token === 'close') {
        context.closings.set(pending.pop()!, node as Comment)
        if (pending.length === 0) { break }
      }
    }
    for (const opener of pending) { context.closings.set(opener, null) }
  }
  const end = context.closings.get(start)
  return end && (!stop || positionOf(end, context) < positionOf(stop, context)) ? end : undefined
}

// Nodes of the island's parent outside the island are never numbered, so they sort last.
function positionOf (node: Node, context: WalkContext): number {
  const parent = node.parentNode ?? node
  if (!context.numbered.has(parent)) {
    context.numbered.add(parent)
    const bounds = context.bounds?.first.parentNode === node.parentNode ? context.bounds : undefined
    const last = bounds?.last ?? null
    let index = 0
    for (let current: Node | null = bounds?.first ?? node.parentNode?.firstChild ?? node; current; current = current === last ? null : current.nextSibling) {
      context.positions.set(current, index++)
    }
  }
  return context.positions.get(node) ?? Number.POSITIVE_INFINITY
}

function fragmentToken (node: Node): RegionToken {
  return anchorToken(node, FRAGMENT_START, FRAGMENT_END)
}

function teleportToken (node: Node): RegionToken {
  return anchorToken(node, TELEPORT_START, TELEPORT_END)
}

/**
 * Remove what the page rendered in the island's slot outlets under `parent`.
 * Returns `true` when an outlet has no closing comment.
 */
function emptySlotRegions (parent: Node, markers: MarkerSet): boolean {
  for (let current = parent.firstChild; current; current = current.nextSibling) {
    if (current.nodeType !== COMMENT_NODE || decodeMarkerComment((current as Comment).data, [markers], undefined)?.kind !== 'slot') {
      if (emptySlotRegions(current, markers)) { return true }
      continue
    }
    const next = current.nextSibling
    if (next && isCommentWith(next, markers.slotEnd)) {
      current = next
      continue
    }
    // The server render fills an outlet with one fragment. Anything else means slot markup broke
    // out of this parent, so nothing after the outlet belongs to the island.
    const closing = next && isFragmentStart(next) ? findFilledOutletEnd(current, next, markers) : undefined
    if (!closing) { return true }
    while (current.nextSibling !== closing) { current.nextSibling!.remove() }
    current = closing
  }
  return false
}

// `findOutletEnd` for a detached copy, which has no walk context.
function findFilledOutletEnd (open: Node, first: Node, markers: MarkerSet): ChildNode | undefined {
  const anchored = findRegionEnd(siblingsAfter(open, null), (node) => {
    if (node.nodeType !== COMMENT_NODE) { return }
    if ((node as Comment).data === markers.slotEnd) { return 'close' }
    return decodeMarkerComment((node as Comment).data, [markers], undefined)?.kind === 'slot' ? 'open' : undefined
  })
  return anchored && closesFragment(first, anchored) ? anchored : undefined
}

function closesFragment (start: Node, closing: Node): boolean {
  const end = closing.previousSibling
  return !!end && end !== start && isCommentWith(end, FRAGMENT_END)
}

function findFragmentEnd (start: Node, stop: Node | null): Comment | undefined {
  return findRegionEnd(siblingsAfter(start, stop), fragmentToken) as Comment | undefined
}

function anchorToken (node: Node, open: string, close: string): RegionToken {
  if (node.nodeType !== COMMENT_NODE) { return }
  const data = (node as Comment).data
  return data === open ? 'open' : data === close ? 'close' : undefined
}

function* siblingsAfter (node: Node, stop: Node | null): Generator<ChildNode> {
  for (let current = node.nextSibling; current && current !== stop; current = current.nextSibling) { yield current }
}

// `siblingsAfter`, stepping over the content of filled slot outlets: the page renders it,
// so its anchors may not balance, while the island's own anchors around it do.
function* islandSiblingsAfter (node: Node, stop: Node | null, context: WalkContext): Generator<ChildNode> {
  for (let current = node.nextSibling; current && current !== stop; current = current.nextSibling) {
    yield current
    current = filledOutletEnd(current, context, stop) ?? current
  }
}

function collectStaticRuns (previous: VNode): Map<string, VNode[]> {
  const runs = new Map<string, VNode[]>()
  const visit = (vnode: VNode): void => {
    if (vnode.type === Static) {
      // A run that was never mounted or hydrated has no DOM to compare against.
      if (!vnode.el) { return }
      const key = staticRunKey(siblingsFrom(vnode.el as Node, (vnode as VNode & { staticCount: number }).staticCount))
      if (key === undefined) { return }
      const matches = runs.get(key)
      if (matches) { matches.push(vnode) } else { runs.set(key, [vnode]) }
    } else if (
      (vnode.type === Fragment || typeof vnode.type === 'string') &&
      Array.isArray(vnode.children)
    ) {
      for (const child of vnode.children) {
        if (isVNode(child)) { visit(child) }
      }
    }
  }
  visit(previous)
  // Matches are taken from the end of each list, so the first run in document order goes first.
  for (const matches of runs.values()) { matches.reverse() }
  return runs
}

/**
 * Build a static run: one Vue `Static` VNode for consecutive DOM nodes without markers, mounted or
 * hydrated as a block. An unchanged run from the previous tree is copied with its live DOM.
 * With `serialize`, each node becomes a `StaticNode` component instead.
 */
function createStaticRun (nodes: Node[], context: WalkContext): VNode[] {
  if (context.serialize) {
    // A unique key makes Vue replace a different node instead of patching it.
    return nodes.map(node => createVNode(StaticNode, { key: ++STATIC_RUN_ID, html: serializeNode(node) }))
  }
  const previous = context.previousRuns ? findPreviousRun(nodes, context.previousRuns) : undefined
  // Dev Vue replaces a static run whose HTML changed, so the old run gets the same HTML.
  if (previous && !previous.children) { previous.children = nodes.map(serializeNode).join('') }
  const vnode: InternalVNode = createStaticVNode((previous?.children as string | undefined) ?? '', nodes.length)
  // A unique key makes Vue replace a different run instead of patching it:
  // production Vue never moves DOM from one Static vnode to another.
  vnode.key = previous?.key ?? ++STATIC_RUN_ID
  // Vue rebuilds a cloned vnode's key from its props, so the key is kept there too.
  vnode.props = { key: vnode.key }
  if (previous) {
    vnode.el = previous.el
    vnode.anchor = previous.anchor
    vnode.memo = []
  } else if (!context.adopt) {
    // With anchors set, Vue clones the parsed nodes at mount instead of parsing the HTML again.
    vnode.el = nodes[0]!
    vnode.anchor = nodes[nodes.length - 1]!
    // A memo keeps Vue from cloning the vnode on re-render
    // production Vue never moves `el` from one Static vnode to another, so a clone would keep pointing at the parsed nodes.
    vnode.memo = []
  }
  return [vnode]
}

function serializeNode (node: Node): string {
  if (node.nodeType === ELEMENT_NODE) { return (node as Element).outerHTML }
  if (node.nodeType === TEXT_NODE) { return escapeHtml((node as Text).data) }
  if (node.nodeType === COMMENT_NODE) { return `<!--${(node as Comment).data}-->` }
  return ''
}

function findPreviousRun (nodes: Node[], runs: Map<string, VNode[]>): VNode | undefined {
  return runs.get(staticRunKey(nodes)!)?.pop()
}

// The `count` nodes from `first` on, or `undefined` when fewer siblings follow it.
function siblingsFrom (first: Node, count: number): Node[] | undefined {
  const nodes: Node[] = []
  for (let current: Node | null = first; current && nodes.length < count; current = current.nextSibling) { nodes.push(current) }
  return nodes.length === count ? nodes : undefined
}

// Two runs share a key exactly when their nodes are pairwise equal by `isEqualNode`,
// so finding a run is one lookup instead of a comparison with every run of the same length.
function staticRunKey (nodes: Node[] | undefined): string | undefined {
  if (!nodes) { return }
  let key = ''
  // A stack instead of recursion, as the DOM can nest deeper than the call stack allows.
  const stack: Array<Node | null> = [...nodes].reverse()
  while (stack.length > 0) {
    const node = stack.pop()
    if (!node) {
      key += ')'
      continue
    }
    if (node.nodeType !== ELEMENT_NODE) {
      key += JSON.stringify([node.nodeType, node.nodeValue])
      continue
    }
    const element = node as Element
    // `isEqualNode` ignores attribute order.
    const attributes = Array.from(element.attributes, attribute => JSON.stringify([attribute.namespaceURI, attribute.localName, attribute.value])).sort()
    key += `${JSON.stringify([element.namespaceURI, element.prefix, element.localName, attributes])}(`
    stack.push(null)
    for (let child = element.lastChild; child; child = child.previousSibling) { stack.push(child) }
  }
  return key
}

function readAttributes (element: Element): Record<string, string> | undefined {
  let props: Record<string, string> | undefined
  for (const name of element.getAttributeNames()) {
    if (VNODE_RESERVED_PROPS.has(name)) { continue }
    (props ??= {})[name] = element.getAttribute(name) ?? ''
  }
  return props
}

// Last node of the island starting at `start`, or `undefined` for a fragment without its end
// before `stop`.
function rootEnd (start: Node, context: WalkContext, stop: Node | null): Node | undefined {
  return isFragmentStart(start) ? findRegionEnd(islandSiblingsAfter(start, stop, context), fragmentToken) : start
}

// Vue finds the end of a fragment root itself, before the island's setup runs, without stepping
// over slot outlets. The walk pairs that sibling list as Vue does, unless Vue finds no end at all.
function hydratedRootEnd (start: Node, context: WalkContext): Node | undefined {
  const end = isFragmentStart(start) ? findFragmentEnd(start, null) : undefined
  if (!end) { return rootEnd(start, context, null) }
  context.vuePairedParent = start.parentNode
  return end
}

// A fetched island response has no anchors where the server render added them,
// so neither does its copy.
function unwrapRootAnchors (html: string, markers: MarkerSet): string {
  const inner = html.slice(FRAGMENT_START_HTML.length, -FRAGMENT_END_HTML.length)
  return anchorsIslandRoot(inner, markers) ? inner : html
}

function isFragmentStart (node: Node): boolean {
  return isCommentWith(node, FRAGMENT_START)
}

function isCommentWith (node: Node, data: string): boolean {
  return node.nodeType === COMMENT_NODE && (node as Comment).data === data
}

function isStaticNode (node: Node): boolean {
  return node.nodeType === ELEMENT_NODE || node.nodeType === TEXT_NODE
}

function wrapRoot (vnodes: VNode[]): VNode | undefined {
  if (vnodes.length === 0) { return }
  if (vnodes.length === 1) { return vnodes[0] }
  return createElementVNode(Fragment, null, vnodes)
}

/**
 * HTML of a `.server.vue` half as one plain fragment, shown by the loader until the `.client.vue` half
 * replaces it. `undefined` hydrates the region with the loaded component, as for any other component.
 */
function mountFallback (open: Comment, closing: Comment, tuple: IslandComponentMarker, context: WalkContext): VNode | undefined {
  const start = open.nextSibling
  if (tuple[4] !== 1 || !start || !isFragmentStart(start) || findFragmentEnd(start, closing)?.nextSibling !== closing) { return }
  // Markers inside belong to the server half's HTML; the client half gets its slots from the marker data.
  return walkNode(start, plainContextOf(context), closing).vnodes[0]
}

/**
 * Deep copy of a walk result with no mount state. A static run keeps its `el`: Vue copies that DOM
 * to mount it, and the run may hold no HTML of its own (`serialize` off).
 */
function cloneVNodeTree (vnode: InternalVNode): VNode {
  const clone: InternalVNode = cloneVNode(vnode)
  if (vnode.type === Static) {
    clone.memo = vnode.memo
    return clone
  }
  if (Array.isArray(vnode.children)) { clone.children = (vnode.children as VNode[]).map(cloneVNodeTree) }
  if (vnode.ssContent) { clone.ssContent = cloneVNodeTree(vnode.ssContent) }
  if (vnode.ssFallback) { clone.ssFallback = cloneVNodeTree(vnode.ssFallback) }
  clone.el = clone.anchor = clone.target = clone.targetStart = clone.targetAnchor = null
  clone.component = null
  clone.suspense = null
  return clone
}

function renderClientComponent (data: IslandComponentMarker, options: DomToVNodeOptions, fallback: VNode | undefined, outlets: IslandOutletBudgets): VNode {
  return h(Suspense, null, {
    default: () => h(loader, { data, nonce: options.nonce, nonces: options.nonces, islandSlots: options.slots, remote: options.remote, fallback, outlets }),
  })
}

function createOutletBudgets (): IslandOutletBudgets {
  return { inline: { count: 0 }, teleport: { count: 0 } }
}

// The server fills the outlets in a `v-load-client` component's HTML in document order, while the
// loader renders them once its chunk loads, so they are claimed now and handed to the loader.
function reserveOutlets (first: ChildNode | null, closing: Comment, context: WalkContext): IslandOutletBudgets {
  const reserved = claimOutletsIn(first, closing, context)
  return { ...context.outlets, inline: { count: MAX_SLOT_OUTLETS - reserved, next: context.outlets.inline } }
}

function fallbackOutletsOf (outlets: IslandOutletBudgets): IslandOutletBudgets & { fallbackDepth: number } {
  return { ...outlets, fallbackDepth: (outlets.fallbackDepth ?? 0) + 1 }
}

// Claim the outlets from `first` up to `stop` as `handleSlotMarker` would,
// returning how many took a page slot.
function claimOutletsIn (first: ChildNode | null, stop: Node | null, context: WalkContext): number {
  if (!context.options.slots) { return 0 }
  let claimed = 0
  for (let node = first; node && node !== stop; node = node.nextSibling) {
    if (node.nodeType === ELEMENT_NODE && context.markerAncestors.has(node)) {
      claimed += claimOutletsIn(node.firstChild, null, context)
      continue
    }
    const marker = node.nodeType === COMMENT_NODE ? readMarker(node as Comment, context) : null
    if (marker?.kind !== 'slot') { continue }
    const unbalanced = findUnbalancedOutletEnd(node as Comment, context, stop)
    if (unbalanced) {
      if (claimUnbalancedOutlet(marker, context)) { claimed++ }
      node = unbalanced
      continue
    }
    const closing = findOutletEnd(node as Comment, marker, context, stop)
    if (!closing) { continue }
    const { tuple: [name, , , fallback], markers } = marker
    const fallbackOutlets = fallbackOutletsOf(context.outlets)
    if (claimOutletSlots(context.options.slots, name, context.outlets.inline)) {
      claimed++
    } else if (expandsFallback(fallback, fallbackOutlets.fallbackDepth, markers, context.outlets.inline)) {
      const { content } = parseHtml(fallback)
      const scope = createWalkContextForScope(content, content, { ...context.options, adopt: false, previous: undefined })
      scope.outlets = fallbackOutlets
      claimed += claimOutletsIn(content.firstChild, null, scope)
    }
    node = closing
  }
  return claimed
}
