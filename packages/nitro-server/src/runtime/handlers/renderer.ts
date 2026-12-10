import { AsyncLocalStorage } from 'node:async_hooks'
import type { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'nitro/types'
import { useNitroApp, useNitroHooks } from 'nitro/app'
import { FastResponse } from 'srvx'
import { createNuxtRenderer } from 'nuxt/internal/renderer'

import { NUXT_ASYNC_CONTEXT } from '#internal/nuxt/nitro-config.mjs'
import { createEvent } from '../utils/base'
import { applyPrerenderHints } from '../utils/prerender'
import { isNullBodyStatus, rendererInstance, rendererOptions } from '../utils/renderer/options'
import { renderPage, rethrowWithResponseHeaders } from '#internal/nuxt/host'
import { applyLegacyRenderBefore, applyLegacyRenderResponseTo, decorateLegacyEvent, hasLegacyHookListener, legacyCompat } from '#nuxt-compat/runtime'

// Polyfill for unctx (https://github.com/unjs/unctx#native-async-context)
if (NUXT_ASYNC_CONTEXT && !('AsyncLocalStorage' in globalThis)) {
  (globalThis as any).AsyncLocalStorage = AsyncLocalStorage
}

const renderer = createNuxtRenderer(rendererInstance)

async function render (event: H3Event): Promise<Response> {
  // the render event is built here rather than by h3's routing, so nitro's `request`
  // hook never saw it and the v2 decoration has to be applied directly
  if (legacyCompat) {
    decorateLegacyEvent(event, useNitroApp())
  }

  let response: Response
  try {
    response = legacyCompat && hasLegacyHookListener(useNitroHooks(), 'render:before')
      ? await applyLegacyRenderBefore(event, useNitroHooks(), renderEvent => renderPage(renderer, renderEvent), rendererOptions.createResponse)
      : await renderPage(renderer, event)

    mergeMissingHeaders(response.headers, event.res.headers)

    if (legacyCompat) {
      const hooks = useNitroHooks()
      if (hasLegacyHookListener(hooks, 'render:response')) {
        response = await applyLegacyRenderResponseTo(event, hooks, response, (body, init) => new FastResponse(isNullBodyStatus(init?.status) ? null : body, init))
      }
    }
  } catch (error) {
    rethrowWithResponseHeaders(event, error)
  }

  // after the v2 hook, which rebuilds the response: hints written onto the response it
  // replaces would be lost
  if (import.meta.prerender) {
    applyPrerenderHints(event, response.headers)
  }

  return response
}

function mergeMissingHeaders (target: Headers, source: Headers): void {
  for (const [name, value] of source) {
    if (name !== 'set-cookie' && !target.has(name)) {
      target.set(name, value)
    }
  }
  const cookies = source.getSetCookie()
  if (cookies.length) {
    const existing = new Set(target.getSetCookie())
    for (const cookie of cookies) {
      if (!existing.has(cookie)) {
        target.append('set-cookie', cookie)
        existing.add(cookie)
      }
    }
  }
}

// Callable for h3 route dispatch (which passes the routed event) and exposes `.fetch` for
// Nitro's SSR service entry.
const handler: ((event: H3Event) => Promise<Response>) & { fetch: (request: ServerRequest) => Promise<Response> } = Object.assign(
  (event: H3Event) => render(createEvent(event.req, event)),
  {
    fetch: (request: ServerRequest) => render(createEvent(request)),
  },
)

export default handler
