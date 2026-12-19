import { isPlainObject, isString } from '@vue/shared'
import type { MarkerSet } from '#app/types'
import { VUE_SCOPE_ID_RE } from '#app/components/island-shared'

export type { MarkerSet }

/**
 * How a comment affects a region scan. It opens a nested region, closes one, or neither.
 */
export type RegionToken = 'open' | 'close' | undefined

/**
 * Data of the comment pair written around each `v-load-client` component.
 * Example: `<!--i:c:NONCE[props,"KptxnoxqrR","default"]-->…<!--/i:c:NONCE-->`.
 * The chunk ref is a hash of the source path in production, and the path itself in dev.
 * The client hydrates the HTML in between with that chunk export, passing `slots` as its slot HTML.
 *
 * @remarks `mount: 1` marks `.server.vue` HTML, so the client mounts the `.client.vue` half
 */
export type IslandComponentMarker = [
  props: Record<string, any> | null,
  chunk: string,
  exportName?: string,
  slots?: Record<string, string>,
  mount?: 1,
]

/**
 * Data of a teleport marker, written right before Vue's teleport anchors.
 * Example: `<!--i:t:NONCE["#modal",false,"<p>Hi</p>"]--><!--teleport start-->…<!--teleport end-->`.
 * An enabled teleport carries its content HTML, as that HTML was rendered into the target.
 */
export type IslandTeleportMarker = [to: string, disabled: boolean, html?: string]

/**
 * Data of a slot marker, written where the island's root component renders one of its `<slot>`s.
 * Example: `<!--i:s:NONCE["default",props,"data-v-123",fallbackHtml]--><!--/i:s:NONCE-->`.
 * The empty region between the comments is a slot placeholder.
 * The page renders its slot content there, or the fallback.
 */
export type IslandSlotMarker = [
  name: string,
  props: Record<string, any> | null,
  slotScopeId: string | null,
  fallback: string,
]

/**
 * Nonces the client accepts in an island's markers.
 * The island's own comes first, then those of the nested islands rendered inside it.
 */
export interface MarkerNonces {
  nonce: string
  nonces?: string[]
}

/**
 * Marker read from a comment by `decodeMarkerComment`, with the marker set of its nonce.
 */
export type DecodedMarker =
  | { kind: 'component', tuple: IslandComponentMarker, markers: MarkerSet }
  | { kind: 'teleport', tuple: IslandTeleportMarker, markers: MarkerSet }
  | { kind: 'slot', tuple: IslandSlotMarker, markers: MarkerSet }

interface FoundSlotMarker {
  marker: IslandSlotMarker
  /**
   * Index right after the opening comment, where the placeholder's content goes.
   */
  end: number
}

// Comment content of the anchors Vue renders around fragments and teleports.
export const FRAGMENT_START = '['
export const FRAGMENT_START_FALLBACK = '[!'
export const FRAGMENT_END = ']'
export const TELEPORT_START = 'teleport start'
export const TELEPORT_END = 'teleport end'
// Keys that should not appear in marker data or component props.
export const PROTOTYPE_KEYS: ReadonlySet<string> = /* @__PURE__ */ new Set(['__proto__', 'constructor', 'prototype'])
export const VNODE_RESERVED_PROPS: ReadonlySet<string> = /* @__PURE__ */ new Set(['key', 'ref', 'ref_for', 'ref_key'])
// Slot names a component marker never carries.
// The client passes its slots to `h()`, where Vue reads `_` as the compiled-slots flag.
export const RESERVED_SLOT_NAMES: ReadonlySet<string> = /* @__PURE__ */ new Set(['__proto__', 'constructor', 'prototype', '_', '_ctx', '$stable'])

const MARKER_COMPONENT = 'i:c'
const MARKER_COMPONENT_END = '/i:c'
const MARKER_TELEPORT = 'i:t'
const MARKER_SLOT = 'i:s'
const MARKER_SLOT_END = '/i:s'
const COMMENT_END = '-->'
const MARKER_NONCE_MIN_LENGTH = 16
const MARKER_NONCE_RE = /^[A-Z0-9]+$/i
// A marker prefix and its nonce, in a comment or inside the HTML that marker data carries.
const MARKER_NONCE_TOKEN_RE = /(i:[cst]:)([a-z0-9]+)/gi
// Case-sensitive and without flags, so it holds no `lastIndex` state between comments.
const MARKER_START_RE = /^i:([cst]):([A-Za-z0-9]+)\[/

/**
 * Find the item that closes the region opened just before `items`, skipping regions nested in it.
 */
export function findRegionEnd<T> (items: Iterable<T>, tokenOf: (item: T) => RegionToken): T | undefined {
  let depth = 0
  for (const item of items) {
    const token = tokenOf(item)
    if (token === 'open') {
      depth++
    } else if (token === 'close') {
      if (depth === 0) { return item }
      depth--
    }
  }
  return undefined
}

export function isComponentMarker (value: unknown): value is IslandComponentMarker {
  if (!Array.isArray(value)) { return false }
  const [props, chunk, exportName, slots, mount] = value as unknown[]
  return (
    typeof chunk === 'string' &&
    isMarkerProps(props) &&
    (exportName === undefined || typeof exportName === 'string') &&
    (slots === undefined || (isPlainObject(slots) && !hasKeyIn(slots, RESERVED_SLOT_NAMES) && Object.values(slots).every(isString))) &&
    (mount === undefined || mount === 1)
  )
}

/**
 * Write the comment that opens a component or teleport marker.
 * Component example: `<!--i:c:NONCE[props,"KptxnoxqrR","default"]-->`.
 * Teleport example: `<!--i:t:NONCE["#modal",false,"<p>Hi</p>"]-->`.
 */
export function writeMarker (markers: MarkerSet, kind: 'component', data: IslandComponentMarker): string
export function writeMarker (markers: MarkerSet, kind: 'teleport', data: IslandTeleportMarker): string
export function writeMarker (markers: MarkerSet, kind: 'component' | 'teleport', data: IslandComponentMarker | IslandTeleportMarker): string {
  return `<!--${markers[kind]}${encodeMarker(data)}${COMMENT_END}`
}

/**
 * Write the comment that closes a component marker, such as `<!--/i:c:NONCE-->`.
 */
export function writeComponentMarkerEnd (markers: MarkerSet): string {
  return `<!--${markers.componentEnd}${COMMENT_END}`
}

/**
 * Write both comments of an empty slot placeholder.
 * Example: `<!--i:s:NONCE["default",null,null,""]--><!--/i:s:NONCE-->`.
 */
export function writeSlotMarker (markers: MarkerSet, data: IslandSlotMarker): string {
  return `<!--${markers.slot}${encodeMarker(data)}${COMMENT_END}<!--${markers.slotEnd}${COMMENT_END}`
}

/**
 * Find the empty slot placeholders of `markers` in HTML, with their decoded data.
 * Example: `<!--i:s:NONCE["default",null,null,""]--><!--/i:s:NONCE-->`.
 * Placeholders nested in a fallback are skipped, as marker data never holds `<`.
 */
export function* findSlotMarkers (html: string, markers: MarkerSet): Generator<FoundSlotMarker> {
  const open = `<!--${markers.slot}[`
  let start = html.indexOf(open)
  if (start === -1) { return }
  const close = `<!--${markers.slotEnd}${COMMENT_END}`
  const lastClose = html.lastIndexOf(close)
  // Openers sharing one comment end reuse it instead of searching for it again.
  let commentEnd = -1
  for (; start !== -1 && start < lastClose; start = html.indexOf(open, start + open.length)) {
    if (commentEnd < start + open.length) { commentEnd = html.indexOf(COMMENT_END, start + open.length) }
    if (commentEnd === -1) { return }
    const end = commentEnd + COMMENT_END.length
    const marker = html.startsWith(close, end) ? decodeSlotMarkerIn(html, start + open.length - 1, commentEnd) : undefined
    if (marker) { yield { marker, end } }
  }
}

/**
 * Read the marker in a comment's data, such as `i:c:NONCE[null,"/c.vue"]`, or `null` if plain.
 * Only the first set of `markersByNonce`, the island's own, accepts slot markers.
 * A remote island's markers are restricted.
 */
export function decodeMarkerComment (data: string, markersByNonce: ReadonlyMap<string, MarkerSet>, remote: { chunks?: Record<string, string> } | undefined): DecodedMarker | null {
  const match = MARKER_START_RE.exec(data)
  const markers = match ? markersByNonce.get(match[2]!) : undefined
  if (!match || !markers) { return null }
  const tuple = tryDecodeMarker(data.slice(match[0].length - 1))
  switch (match[1]) {
    case 'c':
      if (!isComponentMarker(tuple)) { return null }
      // A remote island's component markers only count when the host may import their chunk.
      if (remote && !(remote.chunks && Object.hasOwn(remote.chunks, tuple[1]))) { return null }
      return { kind: 'component', tuple, markers }
    case 's':
      // Only the island's own slot placeholders are filled.
      // A nested island's slot markers stay plain comments.
      return markers === markersByNonce.values().next().value && isSlotMarker(tuple) ? { kind: 'slot', tuple, markers } : null
    default:
      // A remote island's teleport markers are ignored.
      // Otherwise its server could place content anywhere in the host page.
      return !remote && isTeleportMarker(tuple) ? { kind: 'teleport', tuple, markers } : null
  }
}

/**
 * Index marker sets by nonce for `decodeMarkerComment`, keeping the first set of a repeated nonce.
 */
export function indexMarkerSets (markerSets: MarkerSet[]): Map<string, MarkerSet> {
  const markersByNonce = new Map<string, MarkerSet>()
  for (const markers of markerSets) {
    if (!markersByNonce.has(markers.nonce)) { markersByNonce.set(markers.nonce, markers) }
  }
  return markersByNonce
}

/**
 * Whether a value is a valid marker nonce, a string of 16 or more alphanumeric characters.
 * Check any nonce read from a response or payload with it before using it.
 */
export function isMarkerNonce (value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= MARKER_NONCE_MIN_LENGTH &&
    MARKER_NONCE_RE.test(value)
  )
}

/**
 * Read the marker nonces of an island response or payload entry, or `undefined` when any is invalid.
 * A remote island without valid nonces, such as one without islands v2, gets a fresh unused nonce.
 * Its HTML then stays static.
 */
export function readMarkerNonces (data: { nonce?: unknown, nonces?: unknown } | undefined, remote: boolean): MarkerNonces | undefined {
  if (!data) { return }
  const { nonce, nonces } = data
  if (!isMarkerNonce(nonce) || (nonces !== undefined && (!Array.isArray(nonces) || !nonces.every(isMarkerNonce)))) {
    return remote ? { nonce: createMarkerNonce() } : undefined
  }
  return nonces === undefined ? { nonce } : { nonce, nonces }
}

/**
 * Build the marker prefixes of a render from its nonce.
 * HTML written before the nonce existed, such as `v-html` content, cannot forge a marker.
 * The nonce is not a secret and does not guard against injected script, which is already XSS.
 */
export function createMarkerSet (nonce: string): MarkerSet {
  if (!isMarkerNonce(nonce)) {
    throw new Error(`[nuxt] [islands] A marker nonce must be at least ${MARKER_NONCE_MIN_LENGTH} alphanumeric characters.`)
  }
  return {
    nonce,
    component: `${MARKER_COMPONENT}:${nonce}`,
    componentEnd: `${MARKER_COMPONENT_END}:${nonce}`,
    teleport: `${MARKER_TELEPORT}:${nonce}`,
    slot: `${MARKER_SLOT}:${nonce}`,
    slotEnd: `${MARKER_SLOT_END}:${nonce}`,
  }
}

/**
 * Map each nonce of an island response to a fresh one, created once and kept in `rebound`.
 * The response nonces are public. Without this, page content in the island HTML could forge markers.
 * A slot with `v-html` is one example.
 */
export function rebindMarkerNonces ({ nonce, nonces }: MarkerNonces, rebound: Map<string, string>): MarkerNonces {
  const rebind = (original: string): string => {
    let fresh = rebound.get(original)
    if (!fresh) { rebound.set(original, fresh = createMarkerNonce()) }
    return fresh
  }
  return nonces ? { nonce: rebind(nonce), nonces: nonces.map(rebind) } : { nonce: rebind(nonce) }
}

/**
 * Rebind the markers in an island response's HTML to the fresh nonces of `rebindMarkerNonces`.
 * Only the response's own nonces are replaced.
 * A marker copying another island's nonce stays a plain comment.
 */
export function rebindMarkers (html: string, nonces: MarkerNonces, rebound: Map<string, string>): { html: string } & MarkerNonces {
  const own = new Set([nonces.nonce, ...nonces.nonces ?? []])
  const bound = rebindMarkerNonces(nonces, rebound)
  return {
    ...bound,
    html: html.replace(MARKER_NONCE_TOKEN_RE, (token, prefix: string, nonce: string) => own.has(nonce) ? prefix + rebound.get(nonce)! : token),
  }
}

/**
 * Encode marker data as JSON that cannot end or start an HTML comment.
 * `--` and `<` are written as JSON escapes, which `JSON.parse` decodes on the client.
 */
export function encodeMarker (value: unknown): string {
  return JSON.stringify(value).replaceAll('--', '-\\u002D').replaceAll('<', '\\u003C')
}

/**
 * Create a random nonce for one render. It is a UUID v4 without dashes, so 122 random bits as hex.
 */
export function createMarkerNonce (): string {
  return crypto.randomUUID().replaceAll('-', '')
}

function isMarkerProps (props: unknown): boolean {
  return props === null || (isPlainObject(props) && !hasKeyIn(props, PROTOTYPE_KEYS) && !hasKeyIn(props, VNODE_RESERVED_PROPS))
}

function hasKeyIn (record: object, keys: ReadonlySet<string>): boolean {
  return Object.keys(record).some(key => keys.has(key))
}

function isSlotMarker (value: unknown): value is IslandSlotMarker {
  if (!Array.isArray(value) || value.length !== 4) { return false }
  const [name, props, slotScopeId, fallback] = value as unknown[]
  return (
    typeof name === 'string' &&
    !PROTOTYPE_KEYS.has(name) &&
    isMarkerProps(props) &&
    (slotScopeId === null || (typeof slotScopeId === 'string' && VUE_SCOPE_ID_RE.test(slotScopeId))) &&
    typeof fallback === 'string'
  )
}

function isTeleportMarker (value: unknown): value is IslandTeleportMarker {
  if (!Array.isArray(value)) { return false }
  const [to, disabled, html] = value as unknown[]
  return (
    typeof to === 'string' &&
    typeof disabled === 'boolean' &&
    (html === undefined || typeof html === 'string')
  )
}

function tryDecodeMarker (json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return
  }
}

// Marker JSON never contains `-->` or `<`.
// This also skips the placeholders nested in a fallback.
function decodeSlotMarkerIn (html: string, dataStart: number, dataEnd: number): IslandSlotMarker | undefined {
  if (html[dataEnd - 1] !== ']') { return }
  const tag = html.indexOf('<', dataStart)
  if (tag !== -1 && tag < dataEnd) { return }
  const tuple = tryDecodeMarker(html.slice(dataStart, dataEnd))
  return isSlotMarker(tuple) ? tuple : undefined
}
