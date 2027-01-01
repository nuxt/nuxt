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

const cachedSealer = createAsyncCache<Sealer>(32)

function isUint8Array (value: unknown): value is Uint8Array {
  return Object.prototype.toString.call(value) === '[object Uint8Array]'
}

function getSealer (password: SessionPassword): Promise<Sealer> {
  const create = () => createSealer(
    { secret: password, kdf: 'hkdf-sha256' },
    { algorithm: 'aes-256-gcm', maxLength: MAX_SEALED_LENGTH },
  )
  if (typeof password === 'string') {
    return cachedSealer(`text:${password}`, create)
  }
  if (isUint8Array(password)) {
    // bytes are keyed by their content, since they may be created per request or changed in place
    return cachedSealer(`bytes:${password.join()}`, create)
  }
  // let iron-webcrypto report an invalid password type without caching it
  return create()
}

/** Seal `value` for `ttl` milliseconds, or without expiry for `0`. It only unseals with the same `context`. */
export async function seal (value: unknown, password: SessionPassword, context: readonly string[], ttl: number): Promise<string> {
  const sealer = await getSealer(password)
  return sealer.seal(value, { aad: context, ttl })
}

/**
 * Unseal `sealed` with `password` and `context`. Returns `undefined` when the token itself is
 * invalid, tampered, expired, or sealed for another context; rethrows configuration or runtime errors.
 */
export async function unseal (sealed: string, password: SessionPassword, context: readonly string[]): Promise<unknown> {
  try {
    // the format of Nuxt 4.6 and 4.7, which has no context to check
    if (sealed.startsWith('Fe26.2*')) {
      // Fe26.2 AES-256-CBC requires an exact 32-byte raw key; skip legacy unseal for longer byte passwords
      // so an untrusted Fe26.2 cookie cannot trigger a RangeError against a valid Fe26.3 key.
      if (isUint8Array(password) && password.byteLength > 32) {
        return undefined
      }
      return await unsealLegacy(sealed, password, legacyDefaults)
    }
    const sealer = await getSealer(password)
    return await sealer.unseal(sealed, { aad: context })
  } catch (error) {
    if (error instanceof IronError && error.code !== 'UNSUPPORTED') {
      return undefined
    }
    throw error
  }
}
