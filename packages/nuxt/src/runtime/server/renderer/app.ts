import { createHead } from '@unhead/vue/server'
import { prepareHeadInput } from 'unhead/server'
import type { CreateServerHeadOptions } from 'unhead/types'
import { createStreamableHead } from '@unhead/vue/stream/server'
import type { NuxtPayload, NuxtSSRContext } from '#app/types'
import { NUXT_NO_SSR, NUXT_PRERENDER_NO_SSR_ROUTES, NUXT_SOURCE_DATE_EPOCH, NUXT_SSR_STREAMING, appHead, unheadOptions } from 'nuxt/internal/renderer-config'
import { appEvent, getRequestState } from './runtime'
import type { NuxtRendererOptions, NuxtRequestState, RendererEvent } from './runtime'
import { urlHash } from './url'
import { mergeHeaders } from './headers'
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
    return createHead(options)
  }
  const { head } = createStreamableHead({ ...options, writesBodyTags: true })
  return head
}

function reduceRegExp (data: unknown): [source: string, flags: string] | false {
  return typeof data === 'object' && Object.prototype.toString.call(data) === '[object RegExp]' && [(data as RegExp).source, (data as RegExp).flags]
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
    ['~payloadReducers']: Object.assign(Object.create(null), { RegExp: reduceRegExp }),
    ['~captureError']: (error) => { void captureError(options, event, error, ['async-data']) },
    modules: new Set(),
  }

  if (import.meta.prerender) {
    const sharedDataCache = options.prerender?.sharedDataCache
    if (sharedDataCache) {
      ssrContext['~sharedPrerenderCache'] = sharedDataCache
    }
    ssrContext.payload.prerenderedAt = NUXT_SOURCE_DATE_EPOCH ?? Date.now()
  }

  return ssrContext
}

export function setSSRError (ssrContext: NuxtSSRContext, error: NuxtPayload['error'] & { url: string }): void {
  ssrContext.error = true
  ssrContext.payload.error = error
  const url = new URL(error.url)
  ssrContext.url = url.pathname + url.search + url.hash
}

export function returnRenderResponse (options: NuxtRendererOptions, event: RendererEvent, response: Response): Response {
  const headers = mergeHeaders(new Headers(event.res.headers), response.headers)
  return options.createResponse(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  })
}

// TODO: rethink this before nuxt v5
export function rethrowWithResponseHeaders (event: RendererEvent, error: any): never {
  const state = (event.context as { nuxt?: NuxtRequestState }).nuxt ||= {}
  state['~response-headers'] = event.res.headers
  throw error
}
