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

function getSealer (password: SessionPassword): Promise<Sealer> {
  if (typeof password === 'string') {
    return cachedSealer(`text:${password}`, () => createSealer(
      { secret: password, kdf: 'hkdf-sha256' },
      { algorithm: 'aes-256-gcm', maxLength: MAX_SEALED_LENGTH },
    ))
  }
  if (!(password instanceof Uint8Array)) {
    return createSealer(
      { secret: password, kdf: 'hkdf-sha256' },
      { algorithm: 'aes-256-gcm', maxLength: MAX_SEALED_LENGTH },
    )
  }
  // bytes are copied and keyed by content, since they may be created per request or changed in place
  const bytes = new Uint8Array(password)
  return cachedSealer(`bytes:${bytes.join()}`, () => createSealer(
    { secret: bytes, kdf: 'hkdf-sha256' },
    { algorithm: 'aes-256-gcm', maxLength: MAX_SEALED_LENGTH },
  ))
}

/** Seal `value` for `ttl` milliseconds, or without expiry for `0`. It only unseals with the same `context`. */
export async function seal (value: unknown, password: SessionPassword, context: readonly string[], ttl: number): Promise<string> {
  const sealer = await getSealer(password)
  return sealer.seal(value, { aad: context, ttl })
}

/** Unseal `sealed`, or return `undefined` when it is not valid. Throws for a password that cannot be used. */
export async function unseal (sealed: string, password: SessionPassword, context: readonly string[]): Promise<unknown> {
  const secret = password instanceof Uint8Array ? new Uint8Array(password) : password
  const sealer = await getSealer(secret)
  if (sealed.length > MAX_SEALED_LENGTH) {
    return undefined
  }
  // the format of Nuxt 4.6 and 4.7, which has no context to check and accepts fewer passwords
  if (sealed.startsWith('Fe26.2*')) {
    return unsealLegacy(sealed, secret, legacyDefaults).catch(() => undefined)
  }
  return sealer.unseal(sealed, { aad: context }).catch((error) => {
    if (error instanceof IronError && error.code !== 'UNSUPPORTED') {
      return undefined
    }
    throw error
  })
}
