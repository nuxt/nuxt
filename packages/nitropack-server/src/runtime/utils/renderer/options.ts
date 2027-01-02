import { createError, getRequestURL, writeEarlyHints } from 'h3'
import { useNitroApp, useRuntimeConfig } from 'nitropack/runtime'
import { lazyCachedFunction } from 'nuxt/internal/renderer/cache'
import { createRendererInstance } from 'nuxt/internal/renderer/instance'
import type { NuxtRendererInstance } from 'nuxt/internal/renderer/instance'
import { appEvent } from 'nuxt/internal/renderer/runtime'
import type { NuxtRendererOptions, RendererHooks, RendererRouteRules } from 'nuxt/internal/renderer/runtime'
import { describeError, isExpectedError } from 'nuxt/internal/renderer/error'
import { NUXT_INLINE_ERROR_RENDERING } from 'nuxt/internal/renderer-config'

import { NUXT_SHARED_DATA } from '#internal/nuxt/nitro-config.mjs'
import { buildAssetsURL, publicAssetsURL } from '#internal/nuxt/paths'
import { decodeEventPath } from '../event'
import { getRouteRules, matchRouteRules } from '../route-rules'
import { payloadCache, prerenderRenderingURLs, sharedPrerenderCache } from '../cache'
import { NodeRenderResponse } from '../response'
import { withPortableStatus } from '../error'
import { markRenderedErrorPage } from '../error-page'
import { prerenderDiagnostics } from 'nuxt/internal/renderer/diagnostics'

// @ts-expect-error private property consumed by vite-generated url helpers
globalThis.__buildAssetsURL = buildAssetsURL
// @ts-expect-error private property consumed by vite-generated url helpers
globalThis.__publicAssetsURL = publicAssetsURL

// Pages call it once per island, and each `import()` of a loaded module still has a cost.
const loadIslandRenderer = lazyCachedFunction(() => import('#internal/nuxt/island-renderer.mjs'))

/** The capabilities a nitropack v2 host provides to the Nuxt renderer. */
export const rendererOptions: NuxtRendererOptions = {
  runtimeConfig: event => useRuntimeConfig(appEvent(event)),
  buildAssetsURL,
  publicAssetsURL,
  getRouteRules: event => getRouteRules(appEvent(event)) satisfies RendererRouteRules,
  matchRouteRules: path => matchRouteRules(decodeEventPath(path)) satisfies RendererRouteRules,
  hooks: () => useNitroApp().hooks as RendererHooks,
  // the response never leaves this bundle, so the fields the renderer sets are enough
  createResponse: (body, init) => new NodeRenderResponse(body, init) as unknown as Response,
  createDocumentResponse: (chunks, init) => Object.assign(new NodeRenderResponse(null, init), { chunks }) as unknown as Response,
  // h3 v1 reads the message of an error from `message`/`statusMessage`, and recognises an
  // error of its own by the marker its constructor carries, so this cannot construct one.
  // The renderer recognises an error the app raised by its `HTTPError` name.
  createError: init => Object.assign(withPortableStatus(createError({
    statusCode: init.status,
    statusMessage: init.statusText,
    message: init.statusText,
    data: init.data,
  })), { name: 'HTTPError' }, 'data' in init && { data: init.data }, init.headers && { headers: init.headers }),
  writeEarlyHints: (event, hints) => writeEarlyHints(appEvent(event), hints.link),
  renderIslandInProcess: (event, input) => loadIslandRenderer().then(r => r.renderIslandInProcess?.(appEvent(event), input)),
  onRenderSuccess: import.meta.dev
    ? (event) => {
        import('#internal/nuxt/error-channel').then(({ clearErrorReport }) => clearErrorReport(event.url)).catch(() => {})
      }
    : undefined,
  prerender: import.meta.prerender
    ? {
        payloadCache: payloadCache as NonNullable<NuxtRendererOptions['prerender']>['payloadCache'],
        sharedDataCache: NUXT_SHARED_DATA ? sharedPrerenderCache! : undefined,
        wrapRender: (event, render) => {
          const renderingURL = appEvent(event).path
          const stack = prerenderRenderingURLs!.getStore()
          // a `useFetch`/`$fetch` against the URL currently rendering deadlocks the
          // build: https://github.com/nuxt/nuxt/issues/33871
          if (stack?.includes(renderingURL)) {
            const chain = [...stack, renderingURL].filter(url => !url.startsWith('/__nuxt_error')).map(url => `\`${url}\``).join(' -> ')
            prerenderDiagnostics.NUXT_E8018({ url: renderingURL, chain })
            return Promise.resolve(new NodeRenderResponse(null, { status: 508, statusText: 'Loop Detected' }) as unknown as Response)
          }
          return prerenderRenderingURLs!.run([...(stack || []), renderingURL], render)
        },
      }
    : undefined,
}

if (NUXT_INLINE_ERROR_RENDERING) {
  rendererOptions.captureError = (error, { event, tags }) => {
    const h3Event = appEvent(event)
    // the renderer captures the error it renders its error page for without a tag, and one `error.vue` throws with `error-page`
    if (!tags?.length || tags.includes('error-page')) {
      markRenderedErrorPage(event.context)
    }
    // an error rendered in process never reaches nitro's error handler, which is what logs it
    if (!import.meta.dev && !isExpectedError(error, describeError(error))) {
      console.error(`[request error] [unhandled] [${h3Event.method}] ${getRequestURL(h3Event)}\n`, error)
    }
    useNitroApp().captureError?.(error as Error, { event: h3Event, tags: ['ssr', ...tags ?? []] })
  }
}

if (import.meta.dev) {
  rendererOptions.onDevError = (error, event, options) => import('#internal/nuxt/error-channel').then(({ observeDevError }) => observeDevError(error, appEvent(event), options))
  rendererOptions.renderDevBadge = (event, nonce) => import('#internal/nuxt/error-channel').then(({ renderDevBadge }) => renderDevBadge(appEvent(event), nonce))
}

/**
 * The renderer the page and island handlers share, so that both render against a single
 * load of the server bundle and its manifest.
 */
export const rendererInstance: NuxtRendererInstance = createRendererInstance(rendererOptions)
