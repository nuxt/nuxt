import { definePlugin } from 'nitro'

import { nitroCompatServerDiagnostics } from './diagnostics.ts'
import { hasNewEndedResponse, hasUpstreamResponse, installResponseWriteInterceptor, restoreEndedResponse, snapshotEndedResponse } from './ended-response.ts'
import { getNodeResponse, restoreHeaders, restoreNodeResponse, snapshotHeaders, snapshotNodeResponse } from './header-snapshot.ts'
import type { HeaderSnapshot } from './header-snapshot.ts'
import { LEGACY_RESPONSE_HOOKS, attachLegacyHookRunner, hasLegacyHookListener, markLegacyHookBridge, observeLegacyHooks } from './hook-registry.ts'
import type { HookLifecycleContext } from './hook-registry.ts'
import { isStreamedResponse } from './render-response.ts'

/**
 * Bridge the Nitro v2 response hooks (`request`, `error` and `close` are unchanged in v3).
 *
 * v2 handed them `{ body }`, where v3's `response` hook receives the built `Response`. The
 * body is recovered from a clone for buffered responses; a streamed body, and a
 * replacement written back, cannot be honoured and are reported. A hook writing to the
 * event reaches headers that no longer go to the wire, so those are diffed onto the response
 * per listener unless that listener also tried to replace the body, in which case its
 * header writes (on the event, response, and unsent Node response) are rolled back so the
 * headers still match the body that is sent.
 */
export default definePlugin((nitroApp) => {
  const hooks = nitroApp.hooks as any
  if (!hooks) {
    return
  }

  markLegacyHookBridge(hooks)
  observeLegacyHooks(hooks)

  const reported = new Set<string>()
  const report = (code: 'NUXT_E8008' | 'NUXT_E8011', hook: string) => {
    const key = `${code}:${hook}`
    if (!reported.has(key)) {
      reported.add(key)
      nitroCompatServerDiagnostics[code]({ hook })
    }
  }

  hooks.hook('response', async (response: Response, event: unknown) => {
    const wanted = LEGACY_RESPONSE_HOOKS.filter(hook => hasLegacyHookListener(hooks, hook))
    if (wanted.length === 0) {
      return
    }

    // the event's headers were drained into the response before this hook ran, so a v2
    // `removeResponseHeader` has nothing to remove until they are seeded back
    const eventRes = (event as { res?: { headers?: Headers, status?: number, statusText?: string } } | undefined)?.res
    const rawEventHeaders = eventRes?.headers
    const eventHeaders = rawEventHeaders && typeof rawEventHeaders.get === 'function' ? rawEventHeaders : undefined
    if (eventHeaders) {
      seedHeaders(response.headers, eventHeaders)
    }

    const nodeRes = getNodeResponse(event)

    // a streamed response is already being written, so its body cannot be read back: a
    // clone tees the source, and reading one branch to its end holds the response until
    // the source ends. The renderer marks the responses it streams, and the v1 proxy helpers
    // mark the requests they relay
    let streamed = isStreamedResponse(response) || hasUpstreamResponse(event)
    let body: unknown
    if (!streamed) {
      const text = await readBodyInHand(response)
      streamed = text === LIVE
      body = streamed ? undefined : text
    }

    for (const hook of wanted) {
      let beforeCallEvent = eventHeaders ? snapshotHeaders(eventHeaders) : undefined
      let beforeCallResponse = snapshotHeaders(response.headers)
      let beforeCallNode = nodeRes && !nodeRes.headersSent ? snapshotNodeResponse(nodeRes) : undefined
      let beforeCallStatus = eventRes?.status
      let beforeCallStatusText = eventRes?.statusText
      let beforeCallEnded = snapshotEndedResponse(event)
      let outerBodyReplaced = false
      let outerWriteIntercepted = false
      let outerCurrentBody = body

      const flushOuter = (applyChanges: boolean) => {
        const endedDuringOuter = outerWriteIntercepted || hasNewEndedResponse(beforeCallEnded, event)
        if (endedDuringOuter) {
          report('NUXT_E8008', hook)
        }
        if (outerBodyReplaced || endedDuringOuter) {
          restoreEndedResponse(beforeCallEnded, event)
          if (beforeCallEvent && eventHeaders) {
            restoreHeaders(beforeCallEvent, eventHeaders)
          }
          restoreHeaders(beforeCallResponse, response.headers)
          if (eventRes) {
            if (eventRes.status !== beforeCallStatus) {
              eventRes.status = beforeCallStatus
            }
            if (eventRes.statusText !== beforeCallStatusText) {
              eventRes.statusText = beforeCallStatusText
            }
          }
          if (beforeCallNode && nodeRes && !nodeRes.headersSent) {
            restoreNodeResponse(beforeCallNode, nodeRes)
          }
        } else if (applyChanges && beforeCallEvent && eventHeaders) {
          applyHeaderDelta(beforeCallEvent, eventHeaders, response.headers)
          applyHeaderDelta(beforeCallResponse, response.headers, eventHeaders)
        }
        outerBodyReplaced = false
        outerWriteIntercepted = false
        outerCurrentBody = body
      }

      const refreshOuter = () => {
        beforeCallEvent = eventHeaders ? snapshotHeaders(eventHeaders) : undefined
        beforeCallResponse = snapshotHeaders(response.headers)
        beforeCallNode = nodeRes && !nodeRes.headersSent ? snapshotNodeResponse(nodeRes) : undefined
        beforeCallStatus = eventRes?.status
        beforeCallStatusText = eventRes?.statusText
        beforeCallEnded = snapshotEndedResponse(event)
      }

      const beginIsolatedAttempt = () => {
        flushOuter(true)
        const beforeEvent = eventHeaders ? snapshotHeaders(eventHeaders) : undefined
        const beforeResponse = snapshotHeaders(response.headers)
        const beforeNode = nodeRes && !nodeRes.headersSent ? snapshotNodeResponse(nodeRes) : undefined
        const beforeStatus = eventRes?.status
        const beforeStatusText = eventRes?.statusText
        const beforeEnded = snapshotEndedResponse(event)
        let bodyReplaced = false
        let writeIntercepted = false
        let currentBody = body
        const uninstallInterceptor = installResponseWriteInterceptor(event, () => {
          writeIntercepted = true
        })
        const legacyResponse = {
          get body () {
            if (streamed) {
              report('NUXT_E8011', hook)
            }
            return currentBody
          },
          set body (value: unknown) {
            if (streamed || value !== currentBody) {
              bodyReplaced = true
              report('NUXT_E8008', hook)
            }
            currentBody = value
          },
          /** The Nitro v3 response, for hooks that need the real thing. */
          response,
        }

        const finish = (succeeded: boolean) => {
          uninstallInterceptor()
          const endedDuringRun = writeIntercepted || hasNewEndedResponse(beforeEnded, event)
          if (endedDuringRun) {
            report('NUXT_E8008', hook)
          }
          if (bodyReplaced || endedDuringRun) {
            restoreEndedResponse(beforeEnded, event)
            if (beforeEvent && eventHeaders) {
              restoreHeaders(beforeEvent, eventHeaders)
            }
            restoreHeaders(beforeResponse, response.headers)
            if (eventRes) {
              if (eventRes.status !== beforeStatus) {
                eventRes.status = beforeStatus
              }
              if (eventRes.statusText !== beforeStatusText) {
                eventRes.statusText = beforeStatusText
              }
            }
            if (beforeNode && nodeRes && !nodeRes.headersSent) {
              restoreNodeResponse(beforeNode, nodeRes)
            }
          } else if (succeeded && beforeEvent && eventHeaders) {
            applyHeaderDelta(beforeEvent, eventHeaders, response.headers)
            applyHeaderDelta(beforeResponse, response.headers, eventHeaders)
          }
          refreshOuter()
        }

        return { legacyResponse, finish }
      }

      const payload = attachLegacyHookRunner({
        get body () {
          if (streamed) {
            report('NUXT_E8011', hook)
          }
          return outerCurrentBody
        },
        set body (value: unknown) {
          if (streamed || value !== outerCurrentBody) {
            outerBodyReplaced = true
            report('NUXT_E8008', hook)
          }
          outerCurrentBody = value
        },
        /** The Nitro v3 response, for hooks that need the real thing. */
        response,
      }, async (listener) => {
        const { legacyResponse, finish } = beginIsolatedAttempt()
        let succeeded = false
        try {
          await listener(event, legacyResponse)
          succeeded = true
        } finally {
          finish(succeeded)
        }
      }, (callback: (ctx: HookLifecycleContext) => void, ctx: HookLifecycleContext) => {
        const { legacyResponse, finish } = beginIsolatedAttempt()
        const args = [...ctx.args]
        args[1] = legacyResponse
        let succeeded = false
        try {
          callback({ ...ctx, args })
          succeeded = true
        } finally {
          finish(succeeded)
        }
      })

      const uninstallOuterInterceptor = installResponseWriteInterceptor(event, () => {
        outerWriteIntercepted = true
      })
      let callSucceeded = false
      try {
        await hooks.callHook(hook, event, payload)
        callSucceeded = true
      } finally {
        uninstallOuterInterceptor()
        flushOuter(callSucceeded)
      }
    }
  })
})

const LIVE = Symbol('live')

/** A body larger than this is left to stream rather than buffered for a hook. */
const MAX_BUFFERED_BYTES = 1024 * 1024

/** How long a body of declared length may deliver nothing before it is left to stream. */
const MAX_STALL_MS = 5000

/** How long a body of declared length may be held in total, however steadily it arrives. */
const MAX_HOLD_MS = 60_000

/** Reads of one body before it is left to stream, as chunks that are always ready never yield. */
const MAX_READS = 1024

/**
 * The text of a response body, read from a clone. A body of declared length, such as a blob
 * or a file, is read to its end however slowly it arrives, so long as it keeps arriving. A
 * body without one, which may be produced for as long as the client stays connected, is read
 * only as far as it is already in hand. Either read stops at `MAX_BUFFERED_BYTES` or
 * `MAX_READS`, and a body of declared length is given up on after `MAX_HOLD_MS`. A body left to stream is
 * cancelled from the clone, which leaves the response itself untouched.
 */
async function readBodyInHand (response: Response): Promise<string | undefined | typeof LIVE> {
  if (!response.body) {
    return ''
  }
  const length = response.headers.get('content-length')
  const declaredLength = length === null ? Number.NaN : Number(length)
  if (declaredLength > MAX_BUFFERED_BYTES) {
    return LIVE
  }
  const hasLength = Number.isFinite(declaredLength)
  const deadline = Date.now() + MAX_HOLD_MS

  let timer: ReturnType<typeof setTimeout> | undefined
  let expire!: (value: typeof LIVE) => void
  const stalled = new Promise<typeof LIVE>((resolve) => { expire = resolve })
  const wait = (ms: number) => {
    clearTimeout(timer)
    timer = setTimeout(expire, ms, LIVE)
  }
  wait(hasLength ? MAX_STALL_MS : 0)

  try {
    const reader = response.clone().body!.getReader()
    const stop = (): typeof LIVE => {
      reader.cancel().catch(() => {})
      return LIVE
    }
    const decoder = new TextDecoder()
    let text = ''
    let bytes = 0
    let reads = 0
    while (true) {
      const result = await Promise.race([reader.read(), stalled])
      if (result === LIVE) {
        return stop()
      }
      if (result.done) {
        return text + decoder.decode()
      }
      bytes += result.value.byteLength
      const remaining = deadline - Date.now()
      if (++reads > MAX_READS || bytes > MAX_BUFFERED_BYTES || remaining <= 0) {
        return stop()
      }
      text += decoder.decode(result.value, { stream: true })
      if (hasLength) {
        wait(Math.min(MAX_STALL_MS, remaining))
      }
    }
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
  }
}

function seedHeaders (source: Headers, target: Headers): void {
  for (const [name, value] of source) {
    if (name !== 'set-cookie' && !target.has(name)) {
      target.set(name, value)
    }
  }
  const existing = target.getSetCookie?.() ?? []
  for (const cookie of source.getSetCookie?.() ?? []) {
    if (!existing.includes(cookie)) {
      target.append('set-cookie', cookie)
    }
  }
}

/**
 * Carry what a legacy hook wrote to the event onto the already built response. The hook ran
 * after the handler, as it did in v2, so it wins where both wrote the same header.
 */
function applyHeaderDelta (before: HeaderSnapshot, headers: Headers, target: Headers): void {
  const after = snapshotHeaders(headers)

  for (const [name, value] of after.values) {
    if (before.values.get(name) !== value) {
      target.set(name, value)
    }
  }

  for (const name of before.values.keys()) {
    if (!after.values.has(name)) {
      target.delete(name)
    }
  }

  if (after.cookies.join('\n') !== before.cookies.join('\n')) {
    target.delete('set-cookie')
    for (const cookie of after.cookies) {
      target.append('set-cookie', cookie)
    }
  }
}
