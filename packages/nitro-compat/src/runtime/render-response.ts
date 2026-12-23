import type { H3Event } from 'nitro/h3'

import { trackEndedResponse } from './ended-response.ts'
import { getNodeResponse, restoreHeaders, restoreNodeResponse, snapshotHeaders, snapshotNodeResponse } from './header-snapshot.ts'
import { attachLegacyHookRunner } from './hook-registry.ts'

interface LegacyHooks {
  callHook: (name: any, ...args: any[]) => unknown
}

/** The payload nitro v2 passed to `render:response`. */
interface LegacyRenderResponse {
  body: string | undefined
  statusCode?: number
  statusMessage?: string
  headers: Record<string, string>
}

/**
 * Emit the nitro v2 `render:response` runtime hook, which nitro v2's
 * `defineRenderHandler` called with a mutable `{ body, statusCode, statusMessage, headers }`
 * object. Modules use it to set response headers computed from the rendered HTML
 * (`nuxt-security` sets `content-security-policy` with the nonce it injected during
 * `render:html`), so dropping it silently leaves markup claiming a nonce no header allows.
 *
 * Returns the replacement body a listener set, if any. When a replacement body cannot be
 * applied (on a streamed response or for a non-string value), that listener's header,
 * status, and unsent Node response writes are rolled back so headers still match the body sent.
 */
export async function applyLegacyRenderResponse (event: H3Event, hooks: LegacyHooks, body: Pick<RenderBody, 'html'> | undefined): Promise<string | undefined> {
  const nodeRes = getNodeResponse(event)
  let replacement: string | undefined

  interface EventStateSnapshot {
    headers: ReturnType<typeof snapshotHeaders>
    status: number | undefined
    statusText: string | undefined
    node: ReturnType<typeof snapshotNodeResponse> | undefined
  }

  const snapshotEventState = (): EventStateSnapshot => ({
    headers: snapshotHeaders(event.res.headers),
    status: event.res.status,
    statusText: event.res.statusText,
    node: nodeRes && !nodeRes.headersSent ? snapshotNodeResponse(nodeRes) : undefined,
  })

  const restoreEventState = (state: EventStateSnapshot) => {
    restoreHeaders(state.headers, event.res.headers)
    if (event.res.status !== state.status) {
      event.res.status = state.status
    }
    if (event.res.statusText !== state.statusText) {
      event.res.statusText = state.statusText
    }
    if (state.node && nodeRes && !nodeRes.headersSent) {
      restoreNodeResponse(state.node, nodeRes)
    }
  }

  const applyPayloadMetadata = (target: LegacyRenderResponse, proxy: Record<string, string>, statusCodeSet: boolean, statusMessageSet: boolean) => {
    if (target.headers && target.headers !== proxy) {
      for (const [name, value] of Object.entries(target.headers)) {
        setHeader(event.res.headers, name, value)
      }
    }
    if (statusCodeSet && target.statusCode !== undefined) {
      event.res.status = target.statusCode
    }
    if (statusMessageSet && target.statusMessage !== undefined) {
      event.res.statusText = target.statusMessage
    }
  }

  let outerHeadersProxy = createHeaderRecord(event.res.headers)
  let beforeCallState = snapshotEventState()
  let outerInitialBody = body?.html
  let outerBody: unknown = outerInitialBody
  let outerBodyWritten = false
  let outerStatusCode = beforeCallState.status
  let outerStatusMessage = beforeCallState.statusText
  let outerStatusCodeSet = false
  let outerStatusMessageSet = false
  let hasOuterEnded = trackEndedResponse(event)

  const flushOuter = (commit: boolean) => {
    const dropped = hasOuterEnded() || (outerBodyWritten && (body === undefined || typeof outerBody !== 'string'))
    if (dropped || (!commit && outerBodyWritten && outerBody !== outerInitialBody)) {
      restoreEventState(beforeCallState)
    } else if (commit) {
      try {
        applyPayloadMetadata(payload, outerHeadersProxy, outerStatusCodeSet, outerStatusMessageSet)
      } catch (error) {
        if (outerBodyWritten && outerBody !== outerInitialBody) {
          restoreEventState(beforeCallState)
        }
        throw error
      }
      if (outerBodyWritten && typeof outerBody === 'string' && outerBody !== outerInitialBody) {
        replacement = outerBody
      }
    }
    outerBodyWritten = false
    outerStatusCodeSet = false
    outerStatusMessageSet = false
    outerInitialBody = replacement ?? body?.html
    outerBody = outerInitialBody
  }

  const refreshOuter = () => {
    beforeCallState = snapshotEventState()
    outerHeadersProxy = createHeaderRecord(event.res.headers)
    payload.headers = outerHeadersProxy
    outerStatusCode = beforeCallState.status
    outerStatusMessage = beforeCallState.statusText
    outerStatusCodeSet = false
    outerStatusMessageSet = false
    outerInitialBody = replacement ?? body?.html
    outerBody = outerInitialBody
    outerBodyWritten = false
    hasOuterEnded = trackEndedResponse(event)
  }

  const payload = attachLegacyHookRunner<LegacyRenderResponse>({
    get body () { return outerBody as string | undefined },
    set body (value: string | undefined) {
      outerBodyWritten = true
      outerBody = value
    },
    get statusCode () { return outerStatusCode },
    set statusCode (value: number | undefined) {
      outerStatusCode = value
      outerStatusCodeSet = true
    },
    get statusMessage () { return outerStatusMessage },
    set statusMessage (value: string | undefined) {
      outerStatusMessage = value
      outerStatusMessageSet = true
    },
    headers: outerHeadersProxy,
  }, async (listener) => {
    flushOuter(true)

    const beforeState = snapshotEventState()
    const listenerHeaders = createHeaderRecord(event.res.headers)
    const initialBody = replacement ?? body?.html
    let localBody: unknown = initialBody
    let bodyWritten = false
    let localStatusCode = beforeState.status
    let localStatusMessage = beforeState.statusText
    let statusCodeSet = false
    let statusMessageSet = false
    const legacyResponse: LegacyRenderResponse = {
      get body () { return localBody as string | undefined },
      set body (value: string | undefined) {
        bodyWritten = true
        localBody = value
      },
      get statusCode () { return localStatusCode },
      set statusCode (value: number | undefined) {
        localStatusCode = value
        statusCodeSet = true
      },
      get statusMessage () { return localStatusMessage },
      set statusMessage (value: string | undefined) {
        localStatusMessage = value
        statusMessageSet = true
      },
      headers: listenerHeaders,
    }

    const hasEnded = trackEndedResponse(event)
    const isDropped = () => hasEnded() || (bodyWritten && (body === undefined || typeof localBody !== 'string'))
    let succeeded = false
    try {
      await listener(legacyResponse, { event })
      if (!isDropped()) {
        applyPayloadMetadata(legacyResponse, listenerHeaders, statusCodeSet, statusMessageSet)
      }
      succeeded = true
    } finally {
      if (isDropped() || (!succeeded && bodyWritten && localBody !== initialBody)) {
        restoreEventState(beforeState)
      } else if (succeeded && bodyWritten && typeof localBody === 'string' && localBody !== initialBody) {
        replacement = localBody
      }
      refreshOuter()
    }
  })

  try {
    await hooks.callHook('render:response', payload, { event })
    flushOuter(true)
  } catch (error) {
    flushOuter(false)
    throw error
  }

  // a streamed response has no swappable body, so a replacement is ignored
  if (body === undefined) {
    return undefined
  }

  return typeof replacement === 'string' ? replacement : undefined
}

/**
 * A live view of `event.res.headers` as the record nitro v2 passed to `render:response`,
 * without `set-cookie`, which has no single-string form. The target is a snapshot for
 * `util.inspect`, which bypasses the traps.
 */
function createHeaderRecord (headers: Headers): Record<string, string> {
  const read = (name: string | symbol): string | undefined => {
    if (typeof name !== 'string' || name.toLowerCase() === 'set-cookie') { return }
    try {
      return headers.get(name) ?? undefined
    } catch {
      // not a valid header name
    }
  }

  const snapshot: Record<string, string> = {}
  const write = (name: string | symbol, value: unknown) => {
    if (typeof name !== 'string') { return }
    setHeader(headers, name, value)
    const current = read(name)
    if (current === undefined) {
      delete snapshot[name.toLowerCase()]
    } else {
      snapshot[name.toLowerCase()] = current
    }
  }
  for (const [name, value] of headers) {
    if (name !== 'set-cookie') {
      snapshot[name] = value
    }
  }

  return new Proxy(snapshot, {
    get: (_, name) => read(name),
    has: (_, name) => read(name) !== undefined,
    set (_, name, value) {
      write(name, value)
      return true
    },
    deleteProperty (_, name) {
      write(name, undefined)
      return true
    },
    ownKeys: () => [...new Set(headers.keys())].filter(name => name !== 'set-cookie'),
    getOwnPropertyDescriptor (_, name) {
      const value = read(name)
      return value === undefined ? undefined : { value, writable: true, enumerable: true, configurable: true }
    },
  })
}

function setHeader (headers: Headers, name: string, value: unknown): void {
  if (value === undefined || value === null) {
    headers.delete(name)
  } else {
    headers.set(name, String(value))
  }
}

const streamedResponses = new WeakSet<Response>()

/**
 * Mark a response whose body is being written as it is produced. Its body cannot be read
 * back: a clone tees the source, so reading one branch holds the response until the whole
 * render has finished.
 */
export function markStreamedResponse (response: Response): void {
  streamedResponses.add(response)
}

/** Whether the body of a response is a live stream rather than a value already in hand. */
export function isStreamedResponse (response: Response): boolean {
  return streamedResponses.has(response)
}

/** A rendered document: the bytes that are sent, and the HTML they were encoded from. */
interface RenderBody {
  bytes: Uint8Array<ArrayBuffer>
  readonly html: string
}

const renderBodies = new WeakMap<Response, RenderBody>()

/**
 * Remember the document a response was built from, so that the body can be offered to a
 * `render:response` listener without reading it back out of the `Response`.
 */
export function rememberRenderBody (response: Response, body: RenderBody): void {
  renderBodies.set(response, body)
}

/**
 * Emit `render:response` for a response the Nuxt renderer produced and rebuild it from
 * `event.res`, which is first given the status and headers of the response. The body is
 * offered only when the response was built from a rendered document.
 */
export async function applyLegacyRenderResponseTo (event: H3Event, hooks: LegacyHooks, response: Response, createResponse: (body: BodyInit | null, init?: ResponseInit) => Response): Promise<Response> {
  const body = renderBodies.get(response)

  event.res.status = response.status
  event.res.statusText = response.statusText || undefined
  replaceHeaders(event.res.headers, response.headers)

  const replaced = await applyLegacyRenderResponse(event, hooks, body)
  const rebuilt = createResponse(replaced ?? body?.bytes ?? response.body, event.res)
  if (isStreamedResponse(response)) {
    markStreamedResponse(rebuilt)
  }
  return rebuilt
}

function replaceHeaders (target: Headers, source: Headers): void {
  for (const name of [...target.keys()]) {
    if (!source.has(name)) {
      target.delete(name)
    }
  }
  target.delete('set-cookie')
  for (const [name, value] of source) {
    if (name === 'set-cookie') {
      target.append(name, value)
    } else {
      target.set(name, value)
    }
  }
}
