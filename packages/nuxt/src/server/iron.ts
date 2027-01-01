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

const cachedSealer = createAsyncCache<Sealer>(32)

function getSealer (password: SessionPassword): Promise<Sealer> {
  // bytes are keyed by their content, since they may be created per request or changed in place
  const key = typeof password === 'string' ? `text:${password}` : `bytes:${password.join()}`
  return cachedSealer(key, () => createSealer(
    { secret: password, kdf: 'hkdf-sha256' },
    // the length is limited by the cookie, which the session helpers check
    { algorithm: 'aes-256-gcm', maxLength: Number.MAX_SAFE_INTEGER },
  ))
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
