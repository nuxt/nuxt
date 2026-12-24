import { AsyncLocalStorage } from 'node:async_hooks'
import type { H3Event } from 'nitro/h3'
import type { ServerRequest } from 'nitro/types'
import { useNitroApp, useNitroHooks } from 'nitro/app'
import { createNuxtRenderer } from 'nuxt/internal/renderer'
import { readRuleHeader } from 'nuxt/internal/renderer/route-rule-readings'

import { NUXT_ASYNC_CONTEXT } from '#internal/nuxt/nitro-config.mjs'
import { createEvent } from '../utils/base'
import { applyPrerenderHints } from '../utils/prerender'
import { getReadingRouteRules } from '../utils/route-rule-readings'
import { routedEvent } from '../utils/routed-event'
import { rendererInstance, rendererOptions } from '../utils/renderer/options'
import { renderPage, rethrowWithResponseHeaders } from '#internal/nuxt/host'
import { applyLegacyRenderBefore, applyLegacyRenderResponseTo, decorateLegacyEvent, hasLegacyHookListener, legacyCompat } from '#nuxt-compat/runtime'

// Polyfill for unctx (https://github.com/unjs/unctx#native-async-context)
if (NUXT_ASYNC_CONTEXT && !('AsyncLocalStorage' in globalThis)) {
  (globalThis as any).AsyncLocalStorage = AsyncLocalStorage
}

const renderer = createNuxtRenderer(rendererInstance)

async function render (event: H3Event): Promise<Response> {
  if (import.meta.dev) {
    // provided by `DeferredNitroAppPlugin`
    const nitroApp = await import('nitro/app')
    await (nitroApp as { ready?: () => Promise<void> }).ready?.()
  }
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
        response = await applyLegacyRenderResponseTo(event, hooks, response, rendererOptions.createResponse)
      }
    }
  } catch (error) {
    rethrowWithResponseHeaders(event, error)
  }

  withReadingCacheControl(event, response.headers)
  // after the v2 hook, which rebuilds the response: hints written onto the response it
  // replaces would be lost
  if (import.meta.prerender) {
    applyPrerenderHints(event, response.headers)
  }

  return response
}

/** Set before h3's `cache` rule reads `cache-control` to decide whether to store the response. */
function withReadingCacheControl (event: H3Event, headers: Headers): void {
  const rules = getReadingRouteRules(event.context)
  const cacheControl = rules && readRuleHeader(rules, 'cache-control')
  if (cacheControl) {
    headers.set('cache-control', cacheControl)
  }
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
    fetch: (request: ServerRequest) => render(createEvent(request, routedEvent(request))),
  },
)

export default handler
