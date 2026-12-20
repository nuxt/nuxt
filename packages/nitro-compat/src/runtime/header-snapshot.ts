import type { ServerResponse } from 'node:http'

export interface HeaderSnapshot {
  values: Map<string, string>
  cookies: string[]
}

export function snapshotHeaders (headers: Headers): HeaderSnapshot {
  const values = new Map<string, string>()
  for (const [name, value] of headers) {
    if (name !== 'set-cookie') {
      values.set(name, value)
    }
  }
  return { values, cookies: headers.getSetCookie?.() ?? [] }
}

/**
 * Revert `Headers` back to a snapshot taken before a listener whose body replacement was
 * dropped, so its discarded header writes do not leak onto the response or later listeners.
 */
export function restoreHeaders (snapshot: HeaderSnapshot, target: Headers): void {
  for (const name of [...target.keys()]) {
    if (name !== 'set-cookie' && !snapshot.values.has(name)) {
      target.delete(name)
    }
  }

  for (const [name, value] of snapshot.values) {
    if (target.get(name) !== value) {
      target.set(name, value)
    }
  }

  const currentCookies = target.getSetCookie?.() ?? []
  if (currentCookies.join('\n') !== snapshot.cookies.join('\n')) {
    target.delete('set-cookie')
    for (const cookie of snapshot.cookies) {
      target.append('set-cookie', cookie)
    }
  }
}

type NodeHeaderValue = number | string | string[]

export interface NodeResponseSnapshot {
  values: Map<string, NodeHeaderValue>
  sendDate: boolean
  statusCode: number
  statusMessage: string
}

export function getNodeResponse (event: unknown): ServerResponse | undefined {
  const raw = (event as { req?: { runtime?: { node?: { res?: ServerResponse } } } } | undefined)?.req?.runtime?.node?.res
  return raw && typeof raw.getHeaders === 'function' && typeof raw.setHeader === 'function' && typeof raw.removeHeader === 'function'
    ? raw
    : undefined
}

export function snapshotNodeResponse (res: ServerResponse): NodeResponseSnapshot {
  const values = new Map<string, NodeHeaderValue>()
  for (const [name, value] of Object.entries(res.getHeaders())) {
    if (value !== undefined) {
      values.set(name, Array.isArray(value) ? [...value] : value)
    }
  }
  return {
    values,
    sendDate: res.sendDate,
    statusCode: res.statusCode,
    statusMessage: res.statusMessage,
  }
}

/**
 * Revert an unsent Node `ServerResponse` back to its pre-listener header and status state,
 * since `event.node.res` mirrors writes directly onto it in addition to `event.res.headers`.
 */
export function restoreNodeResponse (snapshot: NodeResponseSnapshot, res: ServerResponse): void {
  for (const name of Object.keys(res.getHeaders())) {
    if (!snapshot.values.has(name)) {
      res.removeHeader(name)
    }
  }

  for (const [name, value] of snapshot.values) {
    res.setHeader(name, Array.isArray(value) ? [...value] : value)
  }

  res.sendDate = snapshot.sendDate
  res.statusCode = snapshot.statusCode
  res.statusMessage = snapshot.statusMessage
}
