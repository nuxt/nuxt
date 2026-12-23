import {
  Fragment,
  type PropType,
  type Slots,
  Static,
  Suspense,
  Teleport,
  type VNode,
  cloneVNode,
  computed,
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
  type DecodedMarker,
  FRAGMENT_END,
  FRAGMENT_START,
  FRAGMENT_START_FALLBACK,
  type IslandComponentMarker,
  type MarkerSet,
  type RegionToken,
  TELEPORT_END,
  TELEPORT_START,
  VNODE_RESERVED_PROPS,
  createMarkerSet,
  decodeMarkerComment,
  findRegionEnd,
  indexMarkerSets,
} from '../utils/markers'
import loader from '../loader'
import { MAX_FALLBACK_DEPTH, MAX_SLOT_PLACEHOLDERS, type SlotPlaceholderBudget, claimPlaceholderSlots, expandsFallback, hasOwnSlot } from '../utils/render-slots'
import slotPlaceholder from '../slot-placeholder'
import { renderDiagnostics } from '../../../app/diagnostics/render'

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
   * @remarks `false` suits a detached DOM, such as HTML parsed from a fetch. `htmlToVNode` always sets it.
   */
  adopt?: boolean
  /**
   * Tree currently rendered for the island. Its static runs are reused where the new DOM is unchanged.
   */
  previous?: VNode
  /**
   * Slots the page passed to the island, rendered at the island's slot placeholders.
   */
  slots?: Slots
  /**
   * Source of an island fetched from another app. Its teleport markers stay plain comments.
   * Its client components stay static unless their chunk is listed.
   */
  remote?: RemoteIsland
}

export interface IslandPlaceholderBudgets {
  /**
   * Placeholders in the island's HTML. The server render counts them too.
   * One that took a page slot stays counted after the page removes that slot.
   */
  inline: SlotPlaceholderBudget
  /**
   * Placeholders in the content of enabled teleports. The server render never fills them.
   */
  teleport: SlotPlaceholderBudget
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
   * Client path of each chunk the host may import from `source`, by chunk ref.
   * Each path is already checked with `isChunkPath`.
   */
  chunks?: Record<string, string>
}

/**
 * Server HTML of one slot call of a `v-load-client` component, read from its slot call comments.
 */
export interface IslandSlotCall {
  /**
   * Data of the opening comment, rendered again before the content so hydration matches.
   */
  open: string
  /**
   * Data of the closing comment, rendered again after the content.
   */
  close: string
  /**
   * Content between the two comments, serialized from the DOM.
   */
  html: string
}

/**
 * Slot calls of a `v-load-client` component by slot name, then by `slotCallKey`. The first call of a key is kept.
 */
export type IslandSlotCalls = Map<string, Map<string, IslandSlotCall>>

export interface WalkContext {
  adopt: boolean
  /**
   * First and last node of a hydrated island.
   * The other children of its parent belong elsewhere and are never numbered in `positions`.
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
  /**
   * The same marker sets by nonce. A comment is decoded with one lookup.
   */
  markersByNonce: Map<string, MarkerSet>
  options: DomToVNodeOptions
  placeholders: IslandPlaceholderBudgets
  /**
   * Reads every comment as a plain comment. Used for HTML that stays on screen only until it is replaced.
   */
  plain?: boolean
  /**
   * Parent whose children pair their fragment anchors as Vue pairs them.
   * The walk does not step over the content of slot placeholders there.
   */
  vuePairedParent?: Node | null
  /**
   * Static runs of the previous tree by node count and HTML. The last one in document order is first.
   * A run with the same key is only reused once its nodes are equal by `isEqualNode`.
   */
  previousRuns?: Map<string, PreviousRun[]>
  /**
   * Node counts present in `previousRuns`, checked before serializing a new static run.
   */
  previousRunLengths?: Set<number>
  /**
   * Makes each static node a `StaticNode` component carrying its HTML.
   * Copies made with `cloneVNodes` can then mount anywhere.
   */
  serialize?: boolean
}

interface WalkResult {
  next: ChildNode | null
  vnodes: VNode[]
}

interface PlaceholderEnd {
  closing: Comment
  /**
   * Fragment starts in a filled placeholder's content that no fragment end in it closes.
   */
  starts?: Comment[]
  /**
   * Whether the page's slot rendered fragment anchors that do not pair up.
   * Vue would pair them with other anchors, so the placeholder cannot be hydrated.
   */
  unbalanced: boolean
}

interface PreviousRun {
  vnode: VNode
  nodes: Node[]
}

type InternalVNode = VNode & { ssContent?: VNode | null, ssFallback?: VNode | null, memo?: unknown[] }

let STATIC_RUN_ID = 0

/**
 * Copy VNodes built by the DOM walk into ones Vue has never mounted.
 * Vue hydrates the stale DOM of a component VNode that still holds an `el`, so reused VNodes break.
 */
export function cloneVNodes (vnodes: VNode[]): VNode[] {
  return vnodes.map(cloneVNodeTree)
}

export function parseHtml (html: string, namespace?: 'svg' | 'mathml'): HTMLTemplateElement {
  const template = document.createElement('template')
  if (namespace === 'svg' || namespace === 'mathml') {
    const tag = namespace === 'svg' ? 'svg' : 'math'
    template.innerHTML = `<${tag}>${html}</${tag}>`
    const wrapper = template.content.firstChild
    if (wrapper) {
      while (wrapper.firstChild) { template.content.append(wrapper.firstChild) }
      wrapper.remove()
    }
    return template
  }
  template.innerHTML = html
  return template
}

export function parseVNodes (html: string, options: DomToVNodeOptions, placeholders: IslandPlaceholderBudgets, plain = false, namespace?: 'svg' | 'mathml'): VNode[] {
  const { content } = parseHtml(html, namespace)
  if (!content.firstChild) { return [] }
  // Serialized runs never reuse the previous tree.
  // It is not indexed again for each piece of HTML.
  const context = createEmptyWalkContext({ ...options, adopt: false, previous: undefined })
  context.plain = plain
  context.serialize = true
  context.placeholders = placeholders
  collectMarkerAncestors(content, content, context)
  return walkSiblings(content.firstChild, null, context)
}

export function createWalkContextForScope (
  scopeRoot: Node,
  islandParent: Node | null,
  options: DomToVNodeOptions,
): WalkContext {
  const context = createEmptyWalkContext(options)
  collectMarkerAncestors(scopeRoot, islandParent, context)
  return context
}

export function createEmptyWalkContext (options: DomToVNodeOptions): WalkContext {
  const markerSets = [options.nonce, ...options.nonces ?? []].map(createMarkerSet)
  const collected = options.adopt === false && options.previous ? collectStaticRuns(options.previous) : undefined
  return {
    adopt: options.adopt ?? true,
    closings: new WeakMap(),
    decoded: new WeakMap(),
    markerAncestors: new Set(),
    markerSets,
    markersByNonce: indexMarkerSets(markerSets),
    options,
    numbered: new WeakSet(),
    placeholders: createPlaceholderBudgets(),
    positions: new WeakMap(),
    previousRuns: collected?.runs,
    previousRunLengths: collected?.lengths,
  }
}

export function collectMarkerAncestors (
  scopeRoot: Node,
  islandParent: Node | null,
  context: WalkContext,
): void {
  const ancestors = context.markerAncestors
  const ownerDocument = scopeRoot.ownerDocument ?? document
  const treeWalker = ownerDocument.createTreeWalker(scopeRoot, NodeFilter.SHOW_COMMENT)

  for (let current = treeWalker.nextNode(); current; current = treeWalker.nextNode()) {
    // Slot call comments are read by their component, never by the walk.
    const marker = readMarker(current as Comment, context)
    if (!marker || marker.kind === 'slotCall') { continue }

    for (let ancestor = current.parentNode; ancestor && ancestor !== islandParent;) {
      // An ancestor already listed had all of its own ancestors listed with it.
      if (ancestors.has(ancestor)) { break }
      if (ancestor.nodeType === Node.ELEMENT_NODE) { ancestors.add(ancestor) }
      ancestor = ancestor.parentNode
    }
  }
}

// A region whose end lies at or after `stop` reads as a plain comment.
export function walkNode (node: ChildNode, context: WalkContext, stop: Node | null): WalkResult {
  // Fragment anchors carry no nonce, so one without a matching end stays a comment.
  const fragmentEnd = isFragmentStart(node) ? findCachedRegionEnd(node as Comment, fragmentToken, context, stop, true) : undefined
  if (fragmentEnd) {
    const children = walkSiblings(node.nextSibling, fragmentEnd, context)
    return {
      next: fragmentEnd.nextSibling,
      vnodes: [createElementVNode(Fragment, null, children)],
    }
  }

  if (node.nodeType === Node.COMMENT_NODE) {
    const marker = readMarker(node as Comment, context)
    const result = marker && handleMarkerComment(node as Comment, marker, context, stop)
    return (
      result || { next: node.nextSibling, vnodes: [createCommentVNode((node as Comment).data)] }
    )
  }

  if (node.nodeType === Node.ELEMENT_NODE && context.markerAncestors.has(node)) {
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

export function walkSiblings (first: ChildNode | null, stop: Node | null, context: WalkContext): VNode[] {
  const vnodes: VNode[] = []
  const staticRun: Node[] = []

  for (let current = first; current && current !== stop;) {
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

export function fragmentToken (node: Node): RegionToken {
  if (node.nodeType !== Node.COMMENT_NODE) { return }
  const data = (node as Comment).data
  return data === FRAGMENT_START || data === FRAGMENT_START_FALLBACK ? 'open' : data === FRAGMENT_END ? 'close' : undefined
}

export function closesFragment (start: Node, closing: Node): boolean {
  const end = closing.previousSibling
  return !!end && end !== start && isCommentWith(end, FRAGMENT_END)
}

export function findFragmentEnd (start: Node, stop: Node | null): Comment | undefined {
  return findRegionEnd(siblingsAfter(start, stop), fragmentToken) as Comment | undefined
}

export function* siblingsAfter (node: Node, stop: Node | null): Generator<ChildNode> {
  for (let current = node.nextSibling; current && current !== stop; current = current.nextSibling) { yield current }
}

// Like `siblingsAfter`, but steps over the content of filled slot placeholders.
// The page renders that content, so its anchors may not balance.
export function* islandSiblingsAfter (node: Node, stop: Node | null, context: WalkContext): Generator<ChildNode> {
  for (let current = node.nextSibling; current && current !== stop; current = current.nextSibling) {
    yield current
    current = filledPlaceholderEnd(current, context, stop) ?? current
  }
}

export function serializeNode (node: Node): string {
  if (node.nodeType === Node.ELEMENT_NODE) { return (node as Element).outerHTML }
  if (node.nodeType === Node.TEXT_NODE) { return escapeHtml((node as Text).data) }
  if (node.nodeType === Node.COMMENT_NODE) { return `<!--${(node as Comment).data}-->` }
  return ''
}

export function isFragmentStart (node: Node): boolean {
  return node.nodeType === Node.COMMENT_NODE && ((node as Comment).data === FRAGMENT_START || (node as Comment).data === FRAGMENT_START_FALLBACK)
}

export function isCommentWith (node: Node, data: string): boolean {
  return node.nodeType === Node.COMMENT_NODE && (node as Comment).data === data
}

export function wrapRoot (vnodes: VNode[]): VNode | undefined {
  if (vnodes.length === 0) { return }
  if (vnodes.length === 1) { return vnodes[0] }
  return createElementVNode(Fragment, null, vnodes)
}

export function createPlaceholderBudgets (): IslandPlaceholderBudgets {
  return { inline: { count: 0 }, teleport: { count: 0 } }
}

/**
 * Read the marker of a comment with the walk's accepted nonces.
 * Returns `null` for a plain comment. The result is cached per comment.
 */
export function readMarker (comment: Comment, context: WalkContext): DecodedMarker | null {
  if (context.plain) { return null }
  let marker = context.decoded.get(comment)
  if (marker === undefined) {
    marker = decodeMarkerComment(comment.data, context.markersByNonce, context.options.remote)
    context.decoded.set(comment, marker)
  }
  return marker
}

/**
 * Find the closing comment of a slot placeholder.
 * The server fills only an empty placeholder, putting one fragment in it.
 */
export function findPlaceholderEnd (open: Comment, marker: DecodedMarker, context: WalkContext, stop: Node | null): PlaceholderEnd | undefined {
  const next = open.nextSibling
  if (next && next !== stop && isCommentWith(next, marker.markers.slotEnd)) { return { closing: next as Comment, unbalanced: false } }
  const closing = filledPlaceholderEnd(open, context, stop)
  if (!closing) { return }
  const { starts, ends } = unmatchedAnchors(open.nextSibling!, closing.previousSibling!)
  return { closing, starts, unbalanced: starts.length > 0 || ends > 0 }
}

// Each instance owns its `Static` VNode, so copies of one walk result can mount side by side.
// One node per component, as Vue hydrates a component root as a single DOM node.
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

// The server HTML of a component region, shown until the component's chunk has loaded.
const PendingComponent = /* @__PURE__ */ defineComponent({
  name: 'NuxtIslandPendingComponent',
  props: {
    ssrFallback: {
      type: Function as PropType<() => VNode | undefined>,
      required: true,
    },
  },
  setup (props) {
    const vnode = computed(() => props.ssrFallback())
    return () => vnode.value
  },
})

// A loop, not `push(...items)`: a fallback can hold more nodes than a call takes arguments.
function pushAll (target: VNode[], items: VNode[]): void {
  for (const item of items) { target.push(item) }
}

function handleMarkerComment (
  comment: Comment,
  marker: DecodedMarker,
  context: WalkContext,
  stop: Node | null,
): WalkResult | undefined {
  if (marker.kind === 'slot') {
    return handleSlotMarker(comment, marker, context, stop)
  }
  // Outside the region of its component, a slot call comment stays a plain comment.
  if (marker.kind === 'slotCall') { return }

  if (marker.kind === 'component') {
    const closing = findClosingMarker(comment, marker, context, stop)
    if (!closing) { return }
    // Read before hydration, which may change the DOM of the region.
    const slotCalls = collectSlotCalls(comment, closing, marker.markers, context)
    const fallback = mountFallback(comment, closing, marker.tuple, context)
    const ssrFallback = fallback ? undefined : createSsrFallback(comment, closing, context)
    const reserved = claimPlaceholdersIn(comment.nextSibling, closing, context)
    const placeholders = { ...context.placeholders, inline: { count: MAX_SLOT_PLACEHOLDERS - reserved, next: context.placeholders.inline } }
    const { nonce, nonces, slots, remote } = context.options
    const parentNs = namespaceOf(comment.parentNode)
    return {
      next: closing.nextSibling,
      vnodes: [
        createCommentVNode(comment.data),
        h(Suspense, null, {
          default: () => h(loader, { data: marker.tuple, slotCalls, nonce, nonces, islandSlots: slots, remote, fallback, ssrFallback, placeholders, namespace: parentNs }),
          // Hydration keeps the server DOM in place while the chunk loads.
          ...ssrFallback && !context.adopt ? { fallback: () => h(PendingComponent, { ssrFallback }) } : {},
        }),
        createCommentVNode(marker.markers.componentEnd),
      ],
    }
  }

  const start = comment.nextSibling
  if (!start || start === stop || start.nodeType !== Node.COMMENT_NODE || (start as Comment).data !== TELEPORT_START) { return }
  const end = findCachedRegionEnd(start as Comment, teleportToken, context, stop, true)
  if (!end) { return }
  const [to, disabled, html] = marker.tuple
  // Disabled content sits inline.
  // Enabled content was rendered into the target, so its HTML comes from the marker.
  const children = disabled
    ? walkSiblings(start.nextSibling, end, context)
    : parseVNodes(html ?? '', context.options, { ...context.placeholders, inline: context.placeholders.teleport })
  return {
    next: end.nextSibling,
    vnodes: [createCommentVNode(comment.data), createVNode(Teleport, { to, disabled }, children)],
  }
}

function handleSlotMarker (
  comment: Comment,
  marker: Extract<DecodedMarker, { kind: 'slot' }>,
  context: WalkContext,
  stop: Node | null,
): WalkResult | undefined {
  const end = findPlaceholderEnd(comment, marker, context, stop)
  if (!end) { return }
  const { closing, starts } = end
  if (end.unbalanced) { return renderUnbalancedPlaceholder(comment, marker, closing, starts!, context) }
  const [name, props, slotScopeId, fallback] = marker.tuple
  // The placeholder keeps these options, so they must not hold on to the previous tree.
  const options: DomToVNodeOptions = { ...context.options, previous: undefined }
  const budget = context.placeholders.inline
  const fallbackPlaceholders = fallbackPlaceholdersOf(context.placeholders)
  let islandSlots: Slots | undefined
  // A slot the page adds later is claimed when the placeholder renders again.
  const pageSlots = () => islandSlots ??= claimPlaceholderSlots(options.slots, name, budget)
  const fallbacks: { filled?: VNode[], unfilled?: VNode[] } = {}
  // Page slots fill the placeholders in a fallback only while its own placeholder has no page slot.
  const fallbackOf = (filled: boolean) => {
    if (filled) {
      // This fallback only shows when the slot renders nothing. It does not warn.
      return fallbacks.filled ??= parseVNodes(fallback, { ...options, slots: undefined }, fallbackPlaceholders, fallbackPlaceholders.fallbackDepth > MAX_FALLBACK_DEPTH)
    }
    return fallbacks.unfilled ??= parseVNodes(fallback, options, fallbackPlaceholders, !expandsFallback(fallback, fallbackPlaceholders.fallbackDepth, marker.markers, budget))
  }
  // The server claims placeholders in document order, so the ones in this fallback are claimed now.
  fallbackOf(!!pageSlots())
  return {
    next: closing.nextSibling,
    vnodes: [
      createCommentVNode(comment.data),
      h(slotPlaceholder, {
        pageSlots,
        name,
        slotProps: props,
        fallback: fallbackOf,
        slotScopeId: slotScopeId ?? undefined,
      }),
      createCommentVNode(marker.markers.slotEnd),
    ],
  }
}

// The content stays static and its stray fragment starts become plain comments.
// Vue removes every node after a `<!--[-->` it cannot pair when hydrating.
function renderUnbalancedPlaceholder (open: Comment, marker: Extract<DecodedMarker, { kind: 'slot' }>, closing: Comment, starts: Comment[], context: WalkContext): WalkResult {
  claimUnbalancedPlaceholder(marker, context)
  const start = open.nextSibling!
  const end = closing.previousSibling!
  for (const stray of starts) { stray.data = '' }
  const plain = plainContextOf(context)
  const run: Node[] = []
  for (const node of siblingsAfter(start, end)) {
    if (run.length > 0 || (!plain.serialize && isStaticNode(node))) {
      run.push(node)
    } else if (fragmentToken(node)) {
      (node as Comment).data = ''
    }
  }
  const content = walkSiblings(start.nextSibling, run[0] ?? end, plain)
  if (run.length > 0) { pushAll(content, createStaticRun(run, plain)) }
  return {
    next: closing.nextSibling,
    vnodes: [
      createCommentVNode(open.data),
      createElementVNode(Fragment, null, content),
      createCommentVNode(marker.markers.slotEnd),
    ],
  }
}

// The placeholder claims its page slot as the server render did.
// The placeholders after it then get the same slots on both sides.
function claimUnbalancedPlaceholder (marker: Extract<DecodedMarker, { kind: 'slot' }>, context: WalkContext): boolean {
  if (import.meta.dev) {
    renderDiagnostics.NUXT_E4026({ slot: marker.tuple[0] })
  }
  return !!claimPlaceholderSlots(context.options.slots, marker.tuple[0], context.placeholders.inline)
}

function plainContextOf (context: WalkContext): WalkContext {
  return {
    adopt: context.adopt,
    bounds: context.bounds,
    closings: new WeakMap(),
    decoded: new WeakMap(),
    markerAncestors: new Set(),
    markerSets: context.markerSets,
    markersByNonce: context.markersByNonce,
    numbered: new WeakSet(),
    options: { nonce: context.options.nonce, adopt: context.adopt },
    placeholders: createPlaceholderBudgets(),
    plain: true,
    positions: new WeakMap(),
    serialize: context.serialize,
    vuePairedParent: context.vuePairedParent,
  }
}

// Read the slot calls of the component region, skipping call content and nested regions.
// Example: `<!--i:c:N[…]--><ul><!--i:v:N["item","k1"]--><b>A</b><!--/i:v:N--></ul><!--/i:c:N-->`.
function collectSlotCalls (open: Comment, closing: Comment, owner: MarkerSet, context: WalkContext): IslandSlotCalls | undefined {
  let calls: IslandSlotCalls | undefined
  const walker = (open.ownerDocument ?? document).createTreeWalker(open.parentNode!, NodeFilter.SHOW_COMMENT)
  walker.currentNode = open
  for (let node = walker.nextNode(); node && node !== closing; node = walker.nextNode()) {
    const marker = readMarker(node as Comment, context)
    if (marker?.kind !== 'component' && (marker?.kind !== 'slotCall' || marker.markers !== owner)) { continue }
    // Positions only compare siblings, so a region inside an element ends within it.
    const end = findClosingMarker(node as Comment, marker, context, node.parentNode === closing.parentNode ? closing : null)
    if (!end) { continue }
    walker.currentNode = end
    if (marker.kind !== 'slotCall') { continue }
    const [name, key] = marker.tuple
    let byKey = (calls ??= new Map()).get(name)
    if (!byKey) { calls.set(name, byKey = new Map()) }
    if (byKey.has(key)) { continue }
    let html = ''
    for (const child of siblingsAfter(node, end)) { html += serializeNode(child) }
    byKey.set(key, { open: (node as Comment).data, close: end.data, html })
  }
  return calls
}

function createSsrFallback (open: Comment, closing: Comment, context: WalkContext): ((release?: boolean) => VNode | undefined) {
  let state: { open: Comment, closing: Comment, context: WalkContext } | undefined = {
    open,
    closing,
    context: plainContextOf(context),
  }
  return (release?: boolean) => {
    if (release) {
      state = undefined
      return undefined
    }
    if (!state) { return undefined }
    const { open: start, closing: end, context: ctx } = state
    return wrapRoot(walkSiblings(start.nextSibling, end, ctx))
  }
}

function namespaceOf (node: Node | null): 'svg' | 'mathml' | undefined {
  if (!node || node.nodeType !== Node.ELEMENT_NODE) { return }
  const ns = (node as Element).namespaceURI
  if (ns === 'http://www.w3.org/2000/svg') { return 'svg' }
  if (ns === 'http://www.w3.org/1998/Math/MathML') { return 'mathml' }
}

function findClosingMarker (start: Comment, open: DecodedMarker, context: WalkContext, stop: Node | null): Comment | undefined {
  const end = open.kind === 'slot' ? open.markers.slotEnd : open.kind === 'slotCall' ? open.markers.slotCallEnd : open.markers.componentEnd
  return findCachedRegionEnd(start, (node) => {
    if (node.nodeType !== Node.COMMENT_NODE) { return }
    if ((node as Comment).data === end) { return 'close' }
    const marker = readMarker(node as Comment, context)
    return marker?.kind === open.kind && marker.markers === open.markers ? 'open' : undefined
  }, context, stop)
}

function filledPlaceholderEnd (open: Node, context: WalkContext, stop: Node | null): Comment | undefined {
  const first = open.nextSibling
  if (!first || first === stop || !isFragmentStart(first) || open.nodeType !== Node.COMMENT_NODE) { return }
  const marker = readMarker(open as Comment, context)
  if (marker?.kind !== 'slot') { return }
  const closing = findClosingMarker(open as Comment, marker, context, stop)
  return closing && closesFragment(first, closing) ? closing : undefined
}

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

// One pass matches every opener of the same kind up to `stop` or the closing of `start`.
// A run of unclosed openers is then not scanned once per opener.
function findCachedRegionEnd (start: Comment, tokenOf: (node: Node) => RegionToken, context: WalkContext, stop: Node | null, skipPlaceholders = false): Comment | undefined {
  if (!context.closings.has(start)) {
    const pending: Comment[] = [start]
    const skips = skipPlaceholders && start.parentNode !== context.vuePairedParent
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

function teleportToken (node: Node): RegionToken {
  return anchorToken(node, TELEPORT_START, TELEPORT_END)
}

function anchorToken (node: Node, open: string, close: string): RegionToken {
  if (node.nodeType !== Node.COMMENT_NODE) { return }
  const data = (node as Comment).data
  return data === open ? 'open' : data === close ? 'close' : undefined
}

function collectStaticRuns (previous: VNode): { runs: Map<string, PreviousRun[]>, lengths: Set<number> } {
  const runs = new Map<string, PreviousRun[]>()
  const lengths = new Set<number>()
  const visit = (vnode: VNode): void => {
    if (vnode.type === Static) {
      if (!vnode.el) { return }
      const nodes = siblingsFrom(vnode.el as Node, (vnode as VNode & { staticCount: number }).staticCount)
      if (!nodes) { return }
      lengths.add(nodes.length)
      const key = `${nodes.length}\0${nodes.map(serializeNode).join('')}`
      const matches = runs.get(key)
      if (matches) { matches.push({ vnode, nodes }) } else { runs.set(key, [{ vnode, nodes }]) }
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
  return { runs, lengths }
}

function createStaticRun (nodes: Node[], context: WalkContext): VNode[] {
  if (context.serialize) {
    // A unique key makes Vue replace a different node instead of patching it.
    return nodes.map(node => createVNode(StaticNode, { key: ++STATIC_RUN_ID, html: serializeNode(node) }))
  }
  const html = context.previousRuns?.size && context.previousRunLengths?.has(nodes.length)
    ? nodes.map(serializeNode).join('')
    : undefined
  const previous = html === undefined ? undefined : takePreviousRun(context.previousRuns!, nodes, html)
  // Dev Vue replaces a static run whose HTML changed, so the old run gets the same HTML.
  if (previous && !previous.children) { previous.children = html! }
  const vnode: InternalVNode = createStaticVNode((previous?.children as string | undefined) ?? '', nodes.length)
  // A unique key makes Vue replace a different run instead of patching it.
  // Production Vue never moves DOM from one Static vnode to another.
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
    // A memo keeps Vue from cloning the vnode on re-render.
    // A clone would keep pointing at the parsed nodes.
    vnode.memo = []
  }
  return [vnode]
}

function siblingsFrom (first: Node, count: number): Node[] | undefined {
  const nodes: Node[] = []
  for (let current: Node | null = first; current && nodes.length < count; current = current.nextSibling) { nodes.push(current) }
  return nodes.length === count ? nodes : undefined
}

// Equal HTML does not mean equal DOM, such as one text node against two adjacent ones.
// A run with the same key is only reused once its nodes are equal.
function takePreviousRun (runs: Map<string, PreviousRun[]>, nodes: Node[], html: string): VNode | undefined {
  const matches = runs.get(`${nodes.length}\0${html}`)
  // A candidate that fails is dropped, so each previous run is compared at most once.
  for (let candidate = matches?.pop(); candidate; candidate = matches!.pop()) {
    if (candidate.nodes.every((node, i) => node.isEqualNode(nodes[i]!))) { return candidate.vnode }
  }
}

function readAttributes (element: Element): Record<string, string> | undefined {
  let props: Record<string, string> | undefined
  for (const name of element.getAttributeNames()) {
    if (VNODE_RESERVED_PROPS.has(name)) { continue }
    (props ??= {})[name] = element.getAttribute(name) ?? ''
  }
  return props
}

function isStaticNode (node: Node): boolean {
  return node.nodeType === Node.ELEMENT_NODE || node.nodeType === Node.TEXT_NODE
}

// The `.server.vue` half's HTML, shown until the `.client.vue` half replaces it.
// `undefined` hydrates the region with the loaded component instead.
function mountFallback (open: Comment, closing: Comment, tuple: IslandComponentMarker, context: WalkContext): VNode | undefined {
  const start = open.nextSibling
  if (tuple[4] !== 1 || !start || !isFragmentStart(start) || findFragmentEnd(start, closing)?.nextSibling !== closing) { return }
  // Markers inside belong to the server half's HTML.
  // The client half gets its slots from the slot calls read in it.
  return walkNode(start, plainContextOf(context), closing).vnodes[0]
}

// A static run keeps its `el`. Vue copies that DOM to mount it, and the run may hold no HTML.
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

function fallbackPlaceholdersOf (placeholders: IslandPlaceholderBudgets): IslandPlaceholderBudgets & { fallbackDepth: number } {
  return { ...placeholders, fallbackDepth: (placeholders.fallbackDepth ?? 0) + 1 }
}

// Claim the placeholders from `first` up to `stop` as `handleSlotMarker` would.
// Returns how many took a page slot.
function claimPlaceholdersIn (first: ChildNode | null, stop: Node | null, context: WalkContext): number {
  // Slots are live, so this is checked again on each call.
  if (!hasOwnSlot(context.options.slots)) { return 0 }
  let claimed = 0
  for (let node = first; node && node !== stop; node = node.nextSibling) {
    if (node.nodeType === Node.ELEMENT_NODE && context.markerAncestors.has(node)) {
      claimed += claimPlaceholdersIn(node.firstChild, null, context)
      continue
    }
    const marker = node.nodeType === Node.COMMENT_NODE ? readMarker(node as Comment, context) : null
    if (marker?.kind !== 'slot') { continue }
    const end = findPlaceholderEnd(node as Comment, marker, context, stop)
    if (!end) { continue }
    if (end.unbalanced) {
      if (claimUnbalancedPlaceholder(marker, context)) { claimed++ }
      node = end.closing
      continue
    }
    const { tuple: [name, , , fallback], markers } = marker
    const fallbackPlaceholders = fallbackPlaceholdersOf(context.placeholders)
    if (claimPlaceholderSlots(context.options.slots, name, context.placeholders.inline)) {
      claimed++
    } else if (expandsFallback(fallback, fallbackPlaceholders.fallbackDepth, markers, context.placeholders.inline)) {
      const { content } = parseHtml(fallback)
      const scope = createWalkContextForScope(content, content, { ...context.options, adopt: false, previous: undefined })
      scope.placeholders = fallbackPlaceholders
      claimed += claimPlaceholdersIn(content.firstChild, null, scope)
    }
    node = end.closing
  }
  return claimed
}
