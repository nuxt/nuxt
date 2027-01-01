/**
 * The one module that names the sealing primitive.
 *
 * @internal
 */
import { IronError, createSealer } from 'iron-webcrypto'
import type { Sealer } from 'iron-webcrypto'
import { defaults as legacyDefaults, unseal as unsealLegacy } from 'iron-webcrypto/legacy'

import { createAsyncCache } from './cache'
import type { SessionPassword } from './session'

/** Browsers reject a cookie whose serialised form exceeds this, so a sealed value can never be longer. */
const MAX_SEALED_LENGTH = 4096

const encoder = new TextEncoder()
const typedArrayTag = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)?.get

const cachedSealer = createAsyncCache<Sealer>(32)

function isUint8Array (value: unknown): value is Uint8Array {
  return value instanceof Uint8Array || (ArrayBuffer.isView(value) && typedArrayTag?.call(value) === 'Uint8Array')
}

function snapshotPassword (password: SessionPassword): { value: SessionPassword, bytes?: Uint8Array } {
  if (!isUint8Array(password)) {
    return { value: password }
  }
  try {
    const copy = new Uint8Array(password)
    return { value: copy, bytes: copy }
  } catch {
    // detached buffer — let createSealer throw the standard error
    return { value: password }
  }
}

async function passwordCacheKey (password: SessionPassword, bytes?: Uint8Array): Promise<string | undefined> {
  let raw: Uint8Array
  let encoded: Uint8Array | undefined
  let tag: number
  if (bytes) {
    tag = 1
    raw = bytes
  } else if (typeof password === 'string') {
    if ((password as string & { isWellFormed?: () => boolean }).isWellFormed?.() === false) {
      return undefined
    }
    tag = 0
    encoded = encoder.encode(password)
    raw = encoded
  } else {
    return undefined
  }
  const input = new Uint8Array(raw.byteLength + 1)
  input[0] = tag
  input.set(raw, 1)
  try {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', input)
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('')
  } catch {
    return undefined
  } finally {
    input.fill(0)
    encoded?.fill(0)
  }
}

async function getSealer (password: SessionPassword, bytes?: Uint8Array): Promise<Sealer> {
  const create = () => createSealer(
    { secret: password, kdf: 'hkdf-sha256' },
    { algorithm: 'aes-256-gcm', maxLength: MAX_SEALED_LENGTH },
  )
  const key = await passwordCacheKey(password, bytes)
  if (!key) {
    // let iron-webcrypto report an invalid password type, detached buffer, or missing WebCrypto
    return create()
  }
  return cachedSealer(key, create)
}

/** Seal `value` for `ttl` milliseconds, or without expiry for `0`. It only unseals with the same `context`. */
export async function seal (value: unknown, password: SessionPassword, context: readonly string[], ttl: number): Promise<string> {
  const snapshot = snapshotPassword(password)
  let sealer: Sealer
  try {
    sealer = await getSealer(snapshot.value, snapshot.bytes)
  } finally {
    snapshot.bytes?.fill(0)
  }
  return sealer.seal(value, { aad: context, ttl })
}

/**
 * Unseal `sealed` with `password` and `context`. Returns `undefined` when the token itself is
 * invalid, tampered, expired, or sealed for another context; rethrows configuration or runtime errors.
 */
export async function unseal (sealed: string, password: SessionPassword, context: readonly string[]): Promise<unknown> {
  const snapshot = snapshotPassword(password)
  let sealer: Sealer
  try {
    // validate the password (and warm/hit the cached sealer) before attempting legacy fallback
    sealer = await getSealer(snapshot.value, snapshot.bytes)
    if (sealed.length > MAX_SEALED_LENGTH) {
      return undefined
    }
    // the format of Nuxt 4.6 and 4.7, which has no context to check
    if (sealed.startsWith('Fe26.2*')) {
      // Fe26.2 requires >= 32 UTF-16 code units for strings and an exact 32-byte buffer for AES-256-CBC;
      // skip legacy unseal for valid Fe26.3 passwords outside those bounds so untrusted cookies cannot 500.
      if ((typeof snapshot.value === 'string' && snapshot.value.length < 32) || (snapshot.bytes && snapshot.bytes.byteLength !== 32)) {
        return undefined
      }
      try {
        return await unsealLegacy(sealed, snapshot.value, legacyDefaults)
      } catch (error) {
        if (error instanceof IronError) {
          return undefined
        }
        throw error
      }
    }
  } finally {
    snapshot.bytes?.fill(0)
  }
  try {
    return await sealer.unseal(sealed, { aad: context })
  } catch (error) {
    if (error instanceof IronError && error.code !== 'UNSUPPORTED') {
      return undefined
    }
    throw error
  }
}
