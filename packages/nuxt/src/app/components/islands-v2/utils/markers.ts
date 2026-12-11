import { isPlainObject, isString } from '@vue/shared'

/**
 * How a comment affects a region scan: it opens a nested region, closes one, or neither.
 */
export type RegionToken = 'open' | 'close' | undefined

/**
 * Data of a component marker, the comment pair written around each `v-load-client` component:
 * `<!--i:c:NONCE[props,"/components/Counter.vue","default"]-->…<!--/i:c:NONCE-->`.
 * The client loads that chunk export and hydrates the HTML in between with it,
 * passing `slots` as its slot HTML.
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
 * Data of a teleport marker, written right before Vue's teleport anchors:
 * `<!--i:t:NONCE["#modal",false,"<p>Hi</p>"]--><!--teleport start-->…<!--teleport end-->`.
 * An enabled teleport carries its content HTML, as that HTML was rendered into the target.
 */
export type IslandTeleportMarker = [to: string, disabled: boolean, html?: string]

/**
 * Data of a slot marker, written where the island's root component renders one of its `<slot>`s:
 * `<!--i:s:NONCE["default",props,"data-v-123",fallbackHtml]--><!--/i:s:NONCE-->`. The empty region
 * between the comments is a slot placeholder:
 * the page renders its slot content there, or the fallback.
 */
export type IslandSlotMarker = [
  name: string,
  props: Record<string, any> | null,
  slotScopeId: string | null,
  fallback: string,
]

/**
 * Nonces the client accepts in an island's markers: the island's own,
 * then those of the nested islands rendered inside it.
 */
export interface MarkerNonces {
  nonce: string
  nonces?: string[]
}

/**
 * Marker prefixes of one render, such as `i:c:NONCE`. The nonce is a random string each render
 * creates, and a comment only counts as a marker when its prefix holds a nonce the client accepts.
 */
export interface MarkerSet {
  nonce: string
  component: string
  componentEnd: string
  teleport: string
  slot: string
  slotEnd: string
}

// Comment content of the anchors Vue renders around fragments and teleports.
export const FRAGMENT_START = '['
export const FRAGMENT_END = ']'
export const TELEPORT_START = 'teleport start'
export const TELEPORT_END = 'teleport end'

export const MARKER_COMPONENT = 'i:c'
export const MARKER_COMPONENT_END = '/i:c'
export const MARKER_TELEPORT = 'i:t'
export const MARKER_SLOT = 'i:s'
export const MARKER_SLOT_END = '/i:s'
export const PROTOTYPE_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype'])
export const VNODE_RESERVED_PROPS: ReadonlySet<string> = new Set(['key', 'ref', 'ref_for', 'ref_key'])
// An island's `scopeId` prop and a slot marker's scope id must match it, as both become attributes.
export const VUE_SCOPE_ID_RE = /^data-v-[\w-]+$/

const MARKER_NONCE_MIN_LENGTH = 16
const MARKER_NONCE_RE = /^[A-Z0-9]+$/i
// A marker prefix and its nonce, in a comment or inside the HTML that marker data carries.
const MARKER_NONCE_TOKEN_RE = /(i:[cst]:)([a-z0-9]+)/gi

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

/**
 * Whether decoded slot marker data has the shape the island render writes: a name that is not
 * a prototype key, plain props without reserved keys, a Vue scope id or `null`, and fallback HTML.
 */
export function isSlotMarker (value: unknown): value is IslandSlotMarker {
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

export function isComponentMarker (value: unknown): value is IslandComponentMarker {
  if (!Array.isArray(value)) { return false }
  const [props, chunk, exportName, slots, mount] = value as unknown[]
  return (
    typeof chunk === 'string' &&
    isMarkerProps(props) &&
    (exportName === undefined || typeof exportName === 'string') &&
    (slots === undefined || (isPlainObject(slots) && !hasKeyIn(slots, PROTOTYPE_KEYS) && Object.values(slots).every(isString))) &&
    (mount === undefined || mount === 1)
  )
}

export function isTeleportMarker (value: unknown): value is IslandTeleportMarker {
  if (!Array.isArray(value)) { return false }
  const [to, disabled, html] = value as unknown[]
  return (
    typeof to === 'string' &&
    typeof disabled === 'boolean' &&
    (html === undefined || typeof html === 'string')
  )
}

/**
 * Whether comment data starts with a marker prefix directly followed by its JSON data.
 */
export function hasMarkerPrefix (data: string, marker: string): boolean {
  return data.startsWith(`${marker}[`)
}

/**
 * Parse a marker's JSON data, `undefined` when malformed.
 */
export function tryDecodeMarker (json: string): unknown {
  try {
    return JSON.parse(json)
  } catch {
    return
  }
}

/**
 * Whether a value is a valid marker nonce: a string of 16 or more alphanumeric characters.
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
 * Read the marker nonces of an island response or payload entry, `undefined` when any is invalid.
 * A remote island without valid nonces, such as one from an app without islands v2, gets a fresh
 * nonce that no comment carries, so its HTML stays static.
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
 * Build the marker prefixes of a render from its nonce. HTML written before the nonce existed,
 * such as `v-html` user content, cannot know it, so it cannot forge a marker. The nonce is not
 * a secret and does not protect against script injected into the page, which is already XSS.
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
 * Rebind an island response's nonces: map each to a fresh one, created once and kept in `rebound`.
 * The response nonces are public, so without this, content the page renders into the island HTML
 * (such as a slot with `v-html`) could forge markers that the client would hydrate.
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
 * Only the response's own nonces are replaced, so a marker copying another island's nonce
 * stays a plain comment.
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
 * Encode marker data as JSON that cannot end or start an HTML comment:
 * `--` and `<` are written as JSON escapes, which `JSON.parse` decodes on the client.
 */
export function encodeMarker (value: unknown): string {
  return JSON.stringify(value).replaceAll('--', '-\\u002D').replaceAll('<', '\\u003C')
}

/**
 * Create a random nonce for one render: a UUID v4 without dashes (122 random bits as hex).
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
