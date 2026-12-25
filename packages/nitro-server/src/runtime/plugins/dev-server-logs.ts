import { AsyncLocalStorage } from 'node:async_hooks'
import type { LogObject } from 'consola'
import { consola } from 'consola'
import { stringify } from 'devalue'
import { withTrailingSlash } from 'ufo'
import { toRequest } from 'nitro/h3'
import { definePlugin } from 'nitro'
import { useNitroHooks } from 'nitro/app'
import type { ServerRequest } from 'srvx'
import { captureRawStackTrace, parseRawStackTrace } from 'errx'
import type { ParsedTrace } from 'errx'

import { isVNode } from 'vue'

import { serverDiagnostics } from '../diagnostics'
import { rootDir } from '#internal/dev-server-logs-options'
import { appId } from '#internal/nuxt.config.mjs'
import { revivesRegExp, shouldIgnoreDevLog } from '#internal/nuxt/host'

const devReducers: Record<string, (data: any) => any> = {
  VNode: data => isVNode(data) ? { type: data.type, props: data.props } : undefined,
  URL: data => data instanceof URL ? data.toString() : undefined,
  Symbol: data => typeof data === 'symbol' ? data.description ?? '' : undefined,
}

function reduceRegExp (data: any) {
  return Object.prototype.toString.call(data) === '[object RegExp]' ? [data.source, data.flags] : undefined
}

interface NuxtDevAsyncContext {
  logs: LogObject[]
  request: ServerRequest
}

function appendLogs (ctx: NuxtDevAsyncContext, bodyAppend: string[]) {
  try {
    const reducers = Object.assign(Object.create(null), devReducers, ctx.request.context?.['~payloadReducers'])
    if (revivesRegExp) { reducers.RegExp ??= reduceRegExp }
    bodyAppend.unshift(`<script type="application/json" data-nuxt-logs="${appId}">${stringify(ctx.logs, reducers)}</script>`)
  } catch (e) {
    serverDiagnostics.NUXT_E8003({ error: e instanceof Error ? e.toString() : undefined, cause: e })
  }
}

const asyncContext = new AsyncLocalStorage<NuxtDevAsyncContext>()

const plugin: ReturnType<typeof definePlugin> = definePlugin((nitroApp) => {
  // TODO: Use nitro asyncContext
  const originalFetch = nitroApp.fetch
  nitroApp.fetch = (input: ServerRequest | URL | string, init?: RequestInit, context?: any) => {
    const req = toRequest(input, init)
    req.context = { ...req.context, ...context }
    return asyncContext.run({ logs: [], request: req }, () => originalFetch(req))
  }

  onConsoleLog((_log) => {
    const ctx = asyncContext.getStore()
    if (!ctx) { return }

    const rawStack = captureRawStackTrace()
    if (!rawStack) { return }

    const trace: ParsedTrace[] = []
    let filename = ''
    let caller: string | undefined
    for (const entry of parseRawStackTrace(rawStack)) {
      if (entry.source === import.meta.url || CONSOLA_RE.test(entry.source)) { continue }
      caller ??= entry.source
      if (EXCLUDE_TRACE_RE.test(entry.source)) { continue }

      const source = entry.source.startsWith('file://') ? entry.source.replace('file://', '') : entry.source
      filename ||= source.replace(withTrailingSlash(rootDir), '')
      trace.push({ ...entry, source })
    }

    if (shouldIgnoreDevLog(caller, _log)) { return }

    const log = {
      ..._log,
      // Pass along filename to allow the client to display more info about where log comes from
      filename,
      // Clean up file names in stack trace
      stack: trace,
    }

    // retain log to be include in the next render
    ctx.logs.push(log)
  })

  const nitroHooks = useNitroHooks()

  nitroHooks.hook('response', () => {
    const ctx = asyncContext.getStore()
    if (!ctx) { return }
    const url = new URL(ctx.request.url)
    const path = url.pathname + url.search + url.hash
    return nitroHooks.callHook('dev:ssr-logs', { logs: ctx.logs, path })
  })

  // `render:html` runs before a streamed body is rendered, so streamed logs are
  // attached from `render:html:close` once the render is complete.
  nitroHooks.hook('render:html', (htmlContext, { streaming }) => {
    if (streaming) { return }

    const ctx = asyncContext.getStore()
    if (!ctx) { return }
    appendLogs(ctx, htmlContext.bodyAppend)
  })

  nitroHooks.hook('render:html:close', (closeContext) => {
    const ctx = asyncContext.getStore()
    if (!ctx) { return }
    appendLogs(ctx, closeContext.bodyAppend)
  })
})

export default plugin

const CONSOLA_RE = /\/node_modules\/(?:.*\/)?consola\//
const EXCLUDE_TRACE_RE = /\/node_modules\/(?:.*\/)?(?:nuxt|nuxt-nightly|@vue)\/|\/nitro-server(?:-nightly)?\/(?:dist|src)\/runtime\//

function onConsoleLog (callback: (log: LogObject) => void) {
  consola.addReporter({
    log (logObj) {
      callback(logObj)
    },
  })
  consola.wrapConsole()
}
