import { type MarkerNonces, createMarkerNonce } from './marker-nonces'

const MARKER_NONCE_TOKEN_RE = /(i:[cstv]:)([a-z0-9]+)/gi

/**
 * Map each nonce of an island response to a fresh one, created once and kept in `rebound`.
 * The response nonces are public. Without this, page content in the island HTML could forge markers.
 * A slot with `v-html` is one example.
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
 * Only the response's own nonces are replaced.
 * A marker copying another island's nonce stays a plain comment.
 */
export function rebindMarkers (html: string, nonces: MarkerNonces, rebound: Map<string, string>): { html: string } & MarkerNonces {
  const own = new Set([nonces.nonce, ...nonces.nonces ?? []])
  const bound = rebindMarkerNonces(nonces, rebound)
  return {
    ...bound,
    html: html.replace(MARKER_NONCE_TOKEN_RE, (token, prefix: string, nonce: string) => own.has(nonce) ? prefix + rebound.get(nonce)! : token),
  }
}
