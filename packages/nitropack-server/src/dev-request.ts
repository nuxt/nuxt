import { getRequestHeader, getRequestIP } from 'h3'
import type { H3Event } from 'h3'
import { DEV_PEER_HEADER, isLoopbackAddress } from 'nuxt/internal/dev/peer'

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/** The hosts a dev handler accepts: the loopback hosts and the configured ones, in any case. */
export function toDevAllowedHosts (hosts: string[] | true): ReadonlySet<string> | true {
  return hosts === true ? true : new Set([...LOOPBACK_HOSTS, ...hosts.map(host => host.toLowerCase())])
}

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

function parseHostname (host: string): string | undefined {
  if (/[\s%/?#@\\]/.test(host)) {
    return undefined
  }
  try {
    return new URL(`http://${host}`).hostname
  } catch {
    return undefined
  }
}

/** Whether `host` is in `allowedHosts`, where an entry with a leading dot also allows its subdomains. */
function isAllowedHost (host: string, allowedHosts: ReadonlySet<string>): boolean {
  if (allowedHosts.has(host)) {
    return true
  }
  for (const allowed of allowedHosts) {
    if (allowed.startsWith('.') && (host === allowed.slice(1) || host.endsWith(allowed))) {
      return true
    }
  }
  return false
}

/**
 * Header-based same-origin/allowed-host gate shared by dev-only handlers.
 *
 * A request with no `Sec-Fetch-Site`, `Origin` or `Referer` cannot be a
 * cross-site browser request, so it is treated as local; this is the deliberate
 * CSRF behaviour relied on by other dev handlers. Endpoints that disclose
 * sensitive local state to non-browser clients must additionally require
 * {@link isLoopbackPeer}, since these headers are all attacker-controlled over a
 * direct connection.
 */
export function isLocalDevRequest (event: H3Event, allowedHosts: ReadonlySet<string> | true): boolean {
  const hostHeader = getRequestHeader(event, 'host')
  if (allowedHosts !== true) {
    const host = hostHeader && parseHostname(hostHeader)
    if (!host || !isAllowedHost(host, allowedHosts)) {
      return false
    }
  }

  const site = getRequestHeader(event, 'sec-fetch-site')
  if (site !== undefined) {
    return site === 'same-origin' || site === 'none'
  }

  const initiator = getRequestHeader(event, 'origin') || getRequestHeader(event, 'referer')
  if (!initiator) {
    return true
  }

  try {
    return new URL(initiator).host === hostHeader
  } catch {
    return false
  }
}
