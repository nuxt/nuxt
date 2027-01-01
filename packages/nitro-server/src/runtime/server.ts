/**
 * The `nuxt/server` implementations for a Nitro-backed build, registered as
 * `serverBuild.runtime.server`. Request helpers come from h3; route rules, runtime config,
 * hooks and `serverFetch` from Nitro; the rest from `nuxt/internal/server-default`.
 *
 * The types come from `nuxt/server`, so every name it exports must be exported here too.
 */
import { defineHandler as defineH3Handler } from 'nitro/h3'
import { serverFetch as nitroServerFetch } from 'nitro'
import type { EventHandler, RequestEvent, ServerFetchInit } from 'nuxt/server'

import {
  clearSession as clearNuxtSession,
  createError,
  getSession as getNuxtSession,
  resolveServerFetchInit,
  updateSession as updateNuxtSession,
  useSession as useNuxtSession,
} from 'nuxt/internal/server-default'
import { preferResponseCacheControl } from 'nuxt/internal/renderer/headers'

import { withBaseURL } from './utils/base'
import { bufferRequestBody } from './utils/body'
import { serverDiagnostics } from './diagnostics'

export {
  deleteCookie,
  getCookie,
  getQuery,
  getRequestHost,
  getRequestIP,
  getRequestProtocol,
  getRequestURL,
  getRouterParam,
  getRouterParams,
  getValidatedQuery,
  handleCors,
  readBody,
  readValidatedBody,
  setCookie,
} from 'nitro/h3'

export { getRouteRules, matchRouteRules } from './utils/route-rules'
export { useRuntimeConfig } from 'nitro/runtime-config'
export { useNitroHooks as useServerHooks } from 'nitro/app'

// the names defined in this module take precedence over the ones re-exported here
export * from 'nuxt/internal/server-default'

export const clearSession = /* #__PURE__ */ requireRequestEvent('clearSession', clearNuxtSession)
export const getSession = /* #__PURE__ */ requireRequestEvent('getSession', getNuxtSession)
export const updateSession = /* #__PURE__ */ requireRequestEvent('updateSession', updateNuxtSession)
export const useSession = /* #__PURE__ */ requireRequestEvent('useSession', useNuxtSession)

function requireRequestEvent<F extends (event: any, ...args: any[]) => any> (helper: string, fn: F): F {
  return function (this: unknown, event: Record<string, unknown>, ...args: unknown[]) {
    if (event && !event.req && 'node' in event) {
      const diagnostic = serverDiagnostics.NUXT_E8012({ helper })
      throw createError({ status: 500, statusText: 'Server Error', message: `[${diagnostic.code}] ${diagnostic.message} ${diagnostic.fix}` })
    }
    return fn.call(this, event, ...args)
  } as F
}

/** A handler h3's router can serve directly, whose body can be read more than once. */
export function defineHandler<Result> (handler: EventHandler<Result>): EventHandler<Result> {
  if (typeof handler !== 'function') {
    throw serverDiagnostics.NUXT_E8016({ received: handler === null ? '`null`' : `\`${typeof handler}\`` })
  }
  return defineH3Handler(async (event) => {
    bufferRequestBody(event)
    const result = await handler(event)
    if (result instanceof Response) {
      preferResponseCacheControl(result, event.res.headers)
      preferResponseCacheControl(result, event.res.errHeaders)
    }
    return result
  }) as unknown as EventHandler<Result>
}

export const defineEventHandler: typeof defineHandler = defineHandler

export function serverFetch (event: Pick<RequestEvent, 'req' | 'context'>, path: string, init?: ServerFetchInit): Promise<Response> {
  return nitroServerFetch(withBaseURL(path), resolveServerFetchInit(event, init), { req: event.req, context: { nuxt: { '~internal': true } } })
}
