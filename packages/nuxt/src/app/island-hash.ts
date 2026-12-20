// The names the island handler serves. Hosts refuse any other name.
// Characters such as `/`, `?`, `#`, `%` or whitespace could change the request's path or query.
export const ISLAND_NAME_RE = /^[a-z][\w.-]*$/i

/**
 * Strip Vue scoped-style attributes (`data-v-*`) from island props before hashing
 * or rendering. Scoped-id markers leak in from parent components and are not part
 * of the logical island input.
 *
 * Used before island props are serialized and sent to the island handler.
 *
 * @internal
 */
export function filterIslandProps (props: Record<string, any> | null | undefined): Record<string, any> {
  const out: Record<string, any> = Object.create(null)
  if (!props) { return out }
  for (const key of Object.keys(props)) {
    if (!key.startsWith('data-v-')) {
      out[key] = props[key]
    }
  }
  return out
}

/**
 * Serialize island props exactly as they will be sent to the island handler, so
 * the client hashes the same string the server receives. Values that JSON
 * drops or rewrites (`undefined`, functions, `NaN`, ...) are removed.
 *
 * @since 4.5.0
 */
export function serializeIslandProps (props: Record<string, any> | null | undefined): string {
  return JSON.stringify(filterIslandProps(props))
}

/**
 * Compute the `hashId` segment embedded in an island URL (`/__nuxt_island/<Name>_<hashId>.json`).
 *
 * The hash binds the response to the requested `(name, props, context, source)` tuple, so the
 * server can reject requests whose URL hash does not match the supplied query/body. Use this
 * from island clients if you need to ensure a hash stays in step with Nuxt's implementation.
 *
 * `props` may be passed either as the raw props object or as the JSON string that will be sent
 * over the wire; the two produce the same hash when the round-trip is identity.
 *
 * @since 4.5.0
 */
export function getIslandHash (input: {
  name: string
  props: Record<string, any> | string | null | undefined
  context?: Record<string, any>
  source?: string
}): string {
  const props = typeof input.props === 'string' ? parseSerializedProps(input.props) : (input.props ?? {})
  const serialized = canonicalJSON([input.name, props, input.context ?? {}, input.source])
  const digest = import.meta.server
    ? (getNodeCrypto()?.hash('sha256', serialized, 'base64url') ?? sha256Base64Url(serialized))
    : sha256Base64Url(serialized)
  return digest.replace(/[-_]/g, '')
}

type NodeCrypto = typeof import('node:crypto')
let nodeCrypto: NodeCrypto | null | undefined

function getNodeCrypto (): NodeCrypto | undefined {
  if (nodeCrypto === undefined) {
    nodeCrypto = (globalThis as { process?: { getBuiltinModule?: (id: 'node:crypto') => NodeCrypto | undefined } }).process?.getBuiltinModule?.('node:crypto') ?? null
  }
  return nodeCrypto ?? undefined
}

const B64_URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
let sha256Init: { h: Uint32Array, k: Uint32Array, enc: TextEncoder } | undefined

function getSha256State () {
  if (sha256Init) { return sha256Init }
  const h = new Uint32Array(8)
  const k = new Uint32Array(64)
  let i = 0
  for (let n = 2; i < 64; n++) {
    let prime = true
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) { prime = false; break }
    }
    if (!prime) { continue }
    if (i < 8) { h[i] = ((Math.sqrt(n) % 1) * 0x100000000) >>> 0 }
    k[i++] = ((Math.cbrt(n) % 1) * 0x100000000) >>> 0
  }
  return (sha256Init = { h, k, enc: new TextEncoder() })
}

function sha256Base64Url (input: string): string {
  const { h: H, k: K, enc } = getSha256State()
  const bytes = enc.encode(input)
  const len = bytes.length
  const blocks = ((len + 9 + 63) >> 6) << 6
  const buf = new Uint8Array(blocks)
  buf.set(bytes)
  buf[len] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(blocks - 8, Math.floor((len * 8) / 0x100000000))
  view.setUint32(blocks - 4, (len * 8) >>> 0)

  let h0 = H[0]!, h1 = H[1]!, h2 = H[2]!, h3 = H[3]!, h4 = H[4]!, h5 = H[5]!, h6 = H[6]!, h7 = H[7]!
  const w = new Uint32Array(64)
  for (let offset = 0; offset < blocks; offset += 64) {
    for (let i = 0; i < 16; i++) { w[i] = view.getUint32(offset + i * 4) }
    for (let i = 16; i < 64; i++) {
      const a = w[i - 15]!, b = w[i - 2]!
      const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3)
      const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g; g = f; f = e; e = (d + t1) >>> 0
      d = c; c = b; b = a; a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0
  }

  const out = new Uint8Array(32)
  const dv = new DataView(out.buffer)
  dv.setUint32(0, h0); dv.setUint32(4, h1); dv.setUint32(8, h2); dv.setUint32(12, h3)
  dv.setUint32(16, h4); dv.setUint32(20, h5); dv.setUint32(24, h6); dv.setUint32(28, h7)
  let b64 = ''
  for (let i = 0; i < 32; i += 3) {
    const n = (out[i]! << 16) | ((out[i + 1] ?? 0) << 8) | (out[i + 2] ?? 0)
    b64 += B64_URL[(n >>> 18) & 63]! + B64_URL[(n >>> 12) & 63]! + (i + 1 < 32 ? B64_URL[(n >>> 6) & 63]! : '') + (i + 2 < 32 ? B64_URL[n & 63]! : '')
  }
  return b64
}

function canonicalJSON (value: unknown): string {
  return JSON.stringify(value, (_key, val) => {
    if (val === null || typeof val !== 'object' || Array.isArray(val)) {
      return val
    }
    return Object.fromEntries(Object.keys(val).sort().map(key => [key, val[key]]))
  })
}

/**
 * @internal
 * @deprecated use `getIslandHash` instead
 */
export function computeIslandHash (
  name: string,
  serializedProps: string,
  context: Record<string, any>,
  source: string | undefined,
): string {
  return getIslandHash({ name, props: serializedProps, context, source })
}

function parseSerializedProps (serializedProps: string): unknown {
  // The server hashes attacker-controllable query input before validating, so a malformed
  // string must not throw here; fall back to the raw value (matching the hash on both ends).
  try {
    return JSON.parse(serializedProps)
  } catch {
    return serializedProps
  }
}
