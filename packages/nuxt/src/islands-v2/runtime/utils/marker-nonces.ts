import type { MarkerSet } from '#app/types'

export const PROTOTYPE_KEYS: ReadonlySet<string> = /* @__PURE__ */ new Set(['__proto__', 'constructor', 'prototype'])

const MARKER_COMPONENT = 'i:c'
const MARKER_COMPONENT_END = '/i:c'
const MARKER_TELEPORT = 'i:t'
const MARKER_SLOT = 'i:s'
const MARKER_SLOT_END = '/i:s'
const MARKER_SLOT_CALL = 'i:v'
const MARKER_SLOT_CALL_END = '/i:v'

/**
 * Nonces the client accepts in an island's markers.
 * The island's own comes first, then those of the nested islands rendered inside it.
 */
export interface MarkerNonces {
  nonce: string
  nonces?: string[]
}

const MARKER_NONCE_MIN_LENGTH = 16
const MARKER_NONCE_RE = /^[A-Z0-9]+$/i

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
 * Create a random nonce for one render, as 32 hex characters.
 */
export function createMarkerNonce (): string {
  // Browsers only expose `crypto.randomUUID` on secure origins.
  return import.meta.client
    ? Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('')
    : crypto.randomUUID().replaceAll('-', '')
}

/**
 * Build the marker prefixes of a render from its nonce.
 * HTML written before the nonce existed, such as `v-html` content, cannot forge a marker.
 * The nonce is not a secret and does not guard against injected script, which is already XSS.
 */
export function createMarkerSet (nonce: string): MarkerSet {
  if (!isMarkerNonce(nonce)) {
    throw new Error('[nuxt] [islands] A marker nonce must be at least 16 alphanumeric characters.')
  }
  return {
    nonce,
    component: `${MARKER_COMPONENT}:${nonce}`,
    componentEnd: `${MARKER_COMPONENT_END}:${nonce}`,
    teleport: `${MARKER_TELEPORT}:${nonce}`,
    slot: `${MARKER_SLOT}:${nonce}`,
    slotEnd: `${MARKER_SLOT_END}:${nonce}`,
    slotCall: `${MARKER_SLOT_CALL}:${nonce}`,
    slotCallEnd: `${MARKER_SLOT_CALL_END}:${nonce}`,
  }
}
