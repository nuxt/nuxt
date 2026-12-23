import { isPlainObject, isString } from '@vue/shared'
import type { MarkerSet } from '#app/types'
import { VUE_SCOPE_ID_RE } from '../../../app/components/island-shared'
import { PROTOTYPE_KEYS } from './marker-nonces'

export type { MarkerSet }
export { PROTOTYPE_KEYS, type MarkerNonces, createMarkerNonce, createMarkerSet, isMarkerNonce, readMarkerNonces } from './marker-nonces'
export { rebindMarkerNonces, rebindMarkers } from './marker-rebind'

/**
 * How a comment affects a region scan. It opens a nested region, closes one, or neither.
 */
export type RegionToken = 'open' | 'close' | undefined

/**
 * Data of the comment pair written around each `v-load-client` component.
 * Example: `<!--i:c:NONCE[props,"KptxnoxqrR","default"]-->…<!--/i:c:NONCE-->`.
 * The chunk ref is a hash of the source path in production, and the path itself in dev.
 * The client hydrates the HTML in between with that chunk export.
 * It reads the slot calls in that HTML, see `IslandSlotCallMarker`.
 * `slots` holds the HTML of slots the server did not render, captured with `v-load-client.slots`.
 * `outOfLineCalls` holds by slot name, then by key, the HTML of calls that left no slot call in the HTML.
 * Example: `[null,"/Modal.vue","default",{},0,null,{"default":{"":"<p>Hi</p>"}}]` for a slot in a teleport.
 * A vnode the component did not render is an empty element, such as `<template></template><b>two</b>`.
 *
 * @remarks `mount: 1` marks `.server.vue` HTML, so the client mounts the `.client.vue` half
 */
export type IslandComponentMarker = [
  props: Record<string, any> | null,
  chunk: string,
  exportName?: string,
  slots?: Record<string, string>,
  mount?: 0 | 1,
  scopeId?: string | null,
  outOfLineCalls?: Record<string, Record<string, string>>,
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
 * Data of the comment pair written around each call of a slot passed to a `v-load-client` component.
 * Example: `<!--i:v:NONCE["item","1x2y3z"]--><b>A</b><!--/i:v:NONCE-->`.
 * The key comes from `slotCallKey`, so the client finds the HTML rendered for the slot props it passes.
 */
export type IslandSlotCallMarker = [name: string, key: string]

/**
 * Marker read from a comment by `decodeMarkerComment`, with the marker set of its nonce.
 */
export type DecodedMarker =
  | { kind: 'component', tuple: IslandComponentMarker, markers: MarkerSet }
  | { kind: 'teleport', tuple: IslandTeleportMarker, markers: MarkerSet }
  | { kind: 'slot', tuple: IslandSlotMarker, markers: MarkerSet }
  | { kind: 'slotCall', tuple: IslandSlotCallMarker, markers: MarkerSet }

interface FoundSlotMarker {
  marker: IslandSlotMarker
  /**
   * Index right after the opening comment, where the placeholder's content goes.
   */
  end: number
}

interface FoundTeleportMarker {
  marker: IslandTeleportMarker
  /**
   * Index of the opening comment.
   */
  start: number
  /**
   * Index right after the opening comment, before `<!--teleport start--><!--teleport end-->`.
   */
  commentEnd: number
  /**
   * Index right after `<!--teleport end-->`.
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
export const VNODE_RESERVED_PROPS: ReadonlySet<string> = /* @__PURE__ */ new Set(['key', 'ref', 'ref_for', 'ref_key'])
// Slot names a component marker never carries.
// The client passes its slots to `h()`, where Vue reads `_` as the compiled-slots flag.
export const RESERVED_SLOT_NAMES: ReadonlySet<string> = /* @__PURE__ */ new Set(['__proto__', 'constructor', 'prototype', '_', '_ctx', '$stable'])

// A `slotCallKey` hash has at most 11 characters.
const MAX_SLOT_CALL_KEY_LENGTH = 16
const COMMENT_END = '-->'
const EMPTY_TELEPORT_ANCHORS = `<!--${TELEPORT_START}${COMMENT_END}<!--${TELEPORT_END}${COMMENT_END}`
// Case-sensitive and without flags, so it holds no `lastIndex` state between comments.
const MARKER_START_RE = /^i:([cstv]):([A-Za-z0-9]+)\[/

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
  const [props, chunk, exportName, slots, mount, scopeId, outOfLineCalls] = value as unknown[]
  return (
    typeof chunk === 'string' &&
    isMarkerProps(props) &&
    (exportName === undefined || (typeof exportName === 'string' && !PROTOTYPE_KEYS.has(exportName))) &&
    (slots === undefined || isSlotRecord(slots, isString)) &&
    (mount === undefined || mount === 0 || mount === 1) &&
    (scopeId === undefined || (outOfLineCalls !== undefined && scopeId === null) || (typeof scopeId === 'string' && isValidSlotScopeIds(scopeId))) &&
    (outOfLineCalls === undefined || isSlotRecord(outOfLineCalls, isSlotCallHtml))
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
 * Find the enabled teleport markers of `markers` in HTML, with their decoded data.
 * Example: `<!--i:t:NONCE["body",false,"<p>Hi</p>"]--><!--teleport start--><!--teleport end-->`.
 */
export function* findEnabledTeleportMarkers (html: string, markers: MarkerSet): Generator<FoundTeleportMarker> {
  const open = `<!--${markers.teleport}[`
  let start = html.indexOf(open)
  if (start === -1) { return }
  let commentClose = -1
  for (; start !== -1; start = html.indexOf(open, start + open.length)) {
    if (commentClose < start + open.length) { commentClose = html.indexOf(COMMENT_END, start + open.length) }
    if (commentClose === -1) { return }
    const commentEnd = commentClose + COMMENT_END.length
    if (!html.startsWith(EMPTY_TELEPORT_ANCHORS, commentEnd)) { continue }
    const marker = decodeTeleportMarkerIn(html, start + open.length - 1, commentClose)
    if (marker && !marker[1]) {
      yield { marker, start, commentEnd, end: commentEnd + EMPTY_TELEPORT_ANCHORS.length }
    }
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
    case 'v':
      return isSlotCallMarker(tuple) ? { kind: 'slotCall', tuple, markers } : null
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
 * Encode marker data as JSON that cannot end or start an HTML comment.
 * `--` and `<` are written as JSON escapes, which `JSON.parse` decodes on the client.
 */
export function encodeMarker (value: unknown): string {
  return JSON.stringify(value).replaceAll('--', '-\\u002D').replaceAll('<', '\\u003C')
}

function isMarkerProps (props: unknown): boolean {
  return props === null || (isPlainObject(props) && !hasKeyIn(props, PROTOTYPE_KEYS) && !hasKeyIn(props, VNODE_RESERVED_PROPS))
}

function hasKeyIn (record: object, keys: ReadonlySet<string>): boolean {
  return Object.keys(record).some(key => keys.has(key))
}

function isValidSlotScopeIds (value: string): boolean {
  const trimmed = value.trim()
  if (!trimmed) { return false }
  return trimmed.split(/\s+/).every(id => VUE_SCOPE_ID_RE.test(id))
}

function isSlotMarker (value: unknown): value is IslandSlotMarker {
  if (!Array.isArray(value) || value.length !== 4) { return false }
  const [name, props, slotScopeId, fallback] = value as unknown[]
  return (
    typeof name === 'string' &&
    !PROTOTYPE_KEYS.has(name) &&
    isMarkerProps(props) &&
    (slotScopeId === null || (typeof slotScopeId === 'string' && isValidSlotScopeIds(slotScopeId))) &&
    typeof fallback === 'string'
  )
}

function isSlotCallMarker (value: unknown): value is IslandSlotCallMarker {
  if (!Array.isArray(value) || value.length !== 2) { return false }
  const [name, key] = value as unknown[]
  return typeof name === 'string' && !RESERVED_SLOT_NAMES.has(name) && isSlotCallKey(key)
}

function isSlotCallKey (value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_SLOT_CALL_KEY_LENGTH
}

function isSlotRecord (value: unknown, isValid: (entry: unknown) => boolean): boolean {
  return isPlainObject(value) && !hasKeyIn(value, RESERVED_SLOT_NAMES) && Object.values(value).every(isValid)
}

function isSlotCallHtml (value: unknown): boolean {
  return isSlotRecord(value, isString) && Object.keys(value as object).every(isSlotCallKey)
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

function decodeTeleportMarkerIn (html: string, dataStart: number, dataEnd: number): IslandTeleportMarker | undefined {
  if (html[dataEnd - 1] !== ']') { return }
  const tag = html.indexOf('<', dataStart)
  if (tag !== -1 && tag < dataEnd) { return }
  const tuple = tryDecodeMarker(html.slice(dataStart, dataEnd))
  return isTeleportMarker(tuple) ? tuple : undefined
}
