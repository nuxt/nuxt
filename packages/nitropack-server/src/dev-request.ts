import { getRequestIP } from 'h3'
import type { H3Event } from 'h3'
import { DEV_PEER_HEADER, isLoopbackAddress } from 'nuxt/internal/dev/peer'

/** Whether the connected peer is a loopback address. */
export function isLoopbackPeer (event: H3Event): boolean {
  return isLoopbackAddress(getRequestIP(event))
}

/**
 * Mark a request under one of `channelPaths` from a loopback peer with `token`, for the app behind
 * this server, which only sees this server's socket. A mark the client sent is always dropped.
 */
export function vouchForLoopbackPeer (event: H3Event, channelPaths: string[], token: string): void {
  const headers = event.node.req.headers
  delete headers[DEV_PEER_HEADER]
  const pathname = event.path.replace(/[?#].*$/, '')
  if (channelPaths.some(path => pathname.startsWith(path)) && isLoopbackPeer(event)) {
    headers[DEV_PEER_HEADER] = token
  }
}
