import { createHead, prepareHeadInput } from '@unhead/vue/server'
import type { CreateServerHeadOptions } from '@unhead/vue/server'
import { createStreamableHead } from '@unhead/vue/stream/server'
import type { NuxtPayload, NuxtSSRContext } from '#app/types'
import { NUXT_NO_SSR, NUXT_PRERENDER_NO_SSR_ROUTES, NUXT_SSR_STREAMING, appHead, unheadOptions } from 'nuxt/internal/renderer-config'
import { appEvent, getRequestState } from './runtime'
import type { NuxtRendererOptions, RenderedResponse, RendererEvent } from './runtime'
import { urlHash } from './url'
import { captureError } from './error-page'

const PRERENDER_NO_SSR_ROUTES = new Set<string>(NUXT_PRERENDER_NO_SSR_ROUTES)

let appHeadOptions: CreateServerHeadOptions | undefined

// a streamable head renders late JSON-LD, `noscript` and body-positioned tags
// as markup before `</body>` rather than as client patches
function createServerHead (withAppHead: boolean): NuxtSSRContext['head'] {
  const options = withAppHead
    ? appHeadOptions ||= { ...unheadOptions, init: [...unheadOptions.init || [], prepareHeadInput(appHead)] }
    : unheadOptions
  if (!NUXT_SSR_STREAMING) {
    return createHead(options) as NuxtSSRContext['head']
  }
  const { head } = createStreamableHead({ ...options, writesBodyTags: true })
  return head as NuxtSSRContext['head']
}

export function createSSRContext (options: NuxtRendererOptions, event: RendererEvent, withAppHead = false): NuxtSSRContext {
  const url = event.url.pathname + event.url.search + urlHash(event.url)
  const ssrContext: NuxtSSRContext = {
    url,
    event: appEvent(event),
    runtimeConfig: options.runtimeConfig(event),
    noSSR: !!(NUXT_NO_SSR) || getRequestState(event)?.noSSR || (import.meta.prerender ? PRERENDER_NO_SSR_ROUTES.has(url) : false),
    head: createServerHead(withAppHead),
    error: false,
    nuxt: undefined!, /* NuxtApp */
    payload: {},
    ['~payloadReducers']: Object.create(null),
    ['~captureError']: (error) => { void captureError(options, event, error, ['async-data']) },
    modules: new Set(),
  }

  if (import.meta.prerender) {
    const sharedDataCache = options.prerender?.sharedDataCache
    if (sharedDataCache) {
      ssrContext['~sharedPrerenderCache'] = sharedDataCache
    }
    ssrContext.payload.prerenderedAt = Date.now()
  }

  return ssrContext
}

/**
 * Turn the response the renderer assembled into a web-standard `Response`, carrying the
 * headers queued on the event alongside the ones the response names for itself.
 */
export function returnRenderResponse (options: NuxtRendererOptions, event: RendererEvent, response: RenderedResponse): Response {
  const headers = new Headers(event.res.headers)
  for (const name in response.headers) {
    headers.set(name, response.headers[name]!)
  }
  const init = {
    status: response.statusCode ?? event.res.status,
    statusText: response.statusMessage ?? event.res.statusText,
    headers,
  }
  if (response.chunks) {
    return options.createDocumentResponse ? options.createDocumentResponse(response.chunks, init) : options.createResponse(response.chunks.join(''), init)
  }
  return options.createResponse(response.body as BodyInit | null ?? null, init)
}

export function setSSRError (ssrContext: NuxtSSRContext, error: NuxtPayload['error'] & { url: string }): void {
  ssrContext.error = true
  ssrContext.payload.error = error
  ssrContext.url = error.url
}
