/**
 * What the server runtime of this builder needs from the Nuxt version it is built for.
 * Resolved as `#internal/nuxt/host`.
 */
import { SSR_ERROR_PARAM, encodeSSRError } from 'nuxt/internal/renderer/error'
import { createIslandRenderState, getIslandRenderStateResponse } from 'nuxt/internal/renderer/island-render-state'
import type { RendererEvent } from 'nuxt/internal/renderer/runtime'
import type { LogObject } from 'consola'
import type { QueryObject } from 'ufo'
import type { IslandRenderState, NuxtSSRContext } from '#app/types'

import type { PageRenderer, SSRErrorInput } from './nuxt4'

export { NUXT_ERROR_SIGNATURE } from 'nuxt/internal/renderer/error'
export { rethrowWithResponseHeaders, returnRenderResponse } from 'nuxt/internal/renderer/app'
export { patchDevClientCss } from 'nuxt/internal/renderer/dev-css'
export { checkAppConfig, createRuntimeConfig } from 'nuxt/internal/runtime-config'

export function attachIslandRenderState (ssrContext: NuxtSSRContext): IslandRenderState | undefined {
  const islands = createIslandRenderState()
  ssrContext.islands = islands
  return islands
}

/** The context of an island render. */
export function createIslandContext<T extends object> (context: T): T {
  return context
}

/** The fields of an island response that depend on how the Nuxt version renders slots and client components. */
export function getIslandResponseFields (_ssrContext: NuxtSSRContext, islands: IslandRenderState | undefined): ReturnType<typeof getIslandRenderStateResponse> {
  return getIslandRenderStateResponse(islands)
}

export const docsVersion = '5.x'

/** The query the renderer reads the error to render from, on `/__nuxt_error`. */
export function errorPageQuery (error: SSRErrorInput): QueryObject {
  return { [SSR_ERROR_PARAM]: encodeSSRError(error) }
}

/** The response the app queued on `ssrContext['~renderResponse']`. */
export function toRenderResponse (_options: unknown, response: Response): Response {
  return response
}

/** The JSON error body sent with the legacy layer enabled. */
export function toJSONErrorBody<T> (body: T): T {
  return body
}

/** The route rules the renderer is given for a request. */
export function withRouteRuleDefaults<T extends object> (rules: T): T {
  return rules
}

/** The request state of a request the base URL middleware dispatches again without the base URL. */
export function baseURLDispatchState (_event: RendererEvent): { '~internal': true } {
  return { '~internal': true }
}

export function renderPage (renderer: PageRenderer, event: RendererEvent): Promise<Response> {
  return renderer.fetch(event)
}

/** Whether the app has a payload reviver for `RegExp`, and so needs it written by a matching reducer. */
export const revivesRegExp: boolean = true

/** Whether a dev server log record belongs to the host runtime and should not be forwarded to the client. */
export function shouldIgnoreDevLog (_caller: string | undefined, _log: Pick<LogObject, 'type'>): boolean {
  return false
}
