import type { H3Event } from 'nitro/h3'
import type { RenderBody } from './renderer/render-body'

type CreateResponse = (body: BodyInit | null, init?: ResponseInit) => Response

/**
 * What `#nuxt-compat/runtime` provides while the Nitro v2 compatibility layer is not
 * installed: no branch gated on `legacyCompat` survives the build.
 */
export const legacyCompat: boolean = false
export const legacyResponseHeaders: boolean = false

export function decorateLegacyEvent (event: H3Event, _nitroApp?: unknown): H3Event {
  return event
}

export function toLegacyError (error: unknown): unknown {
  return error
}

export function hasLegacyHookListener (_hooks: unknown, _name: string): boolean {
  return false
}

export function applyLegacyRenderBefore (event: H3Event, _hooks: unknown, renderPage: (event: H3Event) => Promise<Response>, _createResponse: CreateResponse): Promise<Response> {
  return renderPage(event)
}

export function applyLegacyRenderResponseTo (_event: H3Event, _hooks: unknown, response: Response, _createResponse: CreateResponse): Promise<Response> {
  return Promise.resolve(response)
}

export function markStreamedResponse (_response: Response): void {}

export function rememberRenderBody (_response: Response, _body: RenderBody): void {}
