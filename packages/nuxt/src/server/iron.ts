/**
 * The one module that names the sealing primitive.
 *
 * New sessions are sealed with `Fe26.3` (AES-256-GCM + HKDF-SHA256). Existing
 * `Fe26.2` cookies issued by earlier releases remain readable via
 * `iron-webcrypto/legacy` and are resealed in `Fe26.3` on their next write.
 *
 * @internal
 */
import { createSealer } from 'iron-webcrypto'
import type { Sealer } from 'iron-webcrypto'
import { defaults as legacyDefaults, unseal as legacyUnseal } from 'iron-webcrypto/legacy'

import type { SessionPassword } from './session'

export interface SealOptions {
  /** Milliseconds; `0` for no expiry. */
  ttl?: number
  /** Additional authenticated data bound to `Fe26.3` tickets (not embedded in the cookie). */
  aad?: string | readonly string[]
}

const MAX_LEGACY_LENGTH = 65_536
const MAX_CACHED_SEALERS = 32
const sealerCache = new Map<string, Promise<Sealer>>()

function getSealer (password: SessionPassword): Promise<Sealer> {
  if (typeof password !== 'string') {
    return createSealer({ secret: password, kdf: 'hkdf-sha256' }, {
      algorithm: 'aes-256-gcm',
      now: () => Date.now(),
    })
  }

  let pending = sealerCache.get(password)
  if (!pending) {
    if (sealerCache.size >= MAX_CACHED_SEALERS) {
      sealerCache.delete(sealerCache.keys().next().value!)
    }
    pending = createSealer({ secret: password, kdf: 'hkdf-sha256' }, {
      algorithm: 'aes-256-gcm',
      now: () => Date.now(),
    })
    pending.catch(() => {
      if (sealerCache.get(password) === pending) {
        sealerCache.delete(password)
      }
    })
    sealerCache.set(password, pending)
  }
  return pending
}

export async function seal (value: unknown, password: SessionPassword, options?: SealOptions): Promise<string> {
  const sealer = await getSealer(password)
  return sealer.seal(value, { ttl: options?.ttl ?? 0, aad: options?.aad })
}

export async function unseal (sealed: string, password: SessionPassword, options?: SealOptions): Promise<unknown> {
  if (sealed.length <= MAX_LEGACY_LENGTH && sealed.startsWith('Fe26.2*')) {
    return legacyUnseal(sealed, password, legacyDefaults)
  }
  const sealer = await getSealer(password)
  return sealer.unseal(sealed, { aad: options?.aad })
}
