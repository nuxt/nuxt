/**
 * The one module that names the sealing primitive.
 *
 * @internal
 */
import { createSealer } from 'iron-webcrypto'
import type { Sealer } from 'iron-webcrypto'
import { defaults as legacyDefaults, unseal as unsealLegacy } from 'iron-webcrypto/legacy'

import { createAsyncCache } from './cache'
import type { SessionPassword } from './session'

/** Browsers reject a cookie whose serialised form exceeds this, so a sealed value can never be longer. */
const MAX_SEALED_LENGTH = 4096

const cachedSealer = createAsyncCache<Sealer>(32)

function getSealer (password: SessionPassword): Promise<Sealer> {
  const create = () => createSealer(
    { secret: password, kdf: 'hkdf-sha256' },
    { algorithm: 'aes-256-gcm', maxLength: MAX_SEALED_LENGTH },
  )
  if (typeof password === 'string') {
    return cachedSealer(`text:${password}`, create)
  }
  if (Object.prototype.toString.call(password) === '[object Uint8Array]') {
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

export async function unseal (sealed: string, password: SessionPassword, context: readonly string[]): Promise<unknown> {
  // the format of Nuxt 4.6 and 4.7, which has no context to check
  if (sealed.startsWith('Fe26.2*')) {
    return unsealLegacy(sealed, password, legacyDefaults)
  }
  const sealer = await getSealer(password)
  return sealer.unseal(sealed, { aad: context })
}
