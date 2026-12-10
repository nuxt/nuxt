/**
 * h3 compatibility layer for Nuxt runtime code.
 *
 * `h3` is re-exported here directly. Through an `export *` of another module that re-exports `h3`,
 * bundlers lose the names `h3` contributes to it and keep all of `h3` for a consumer importing one
 * helper.
 */

// export named re-exports to help rolldown statically link consumers
export {
  H3Error,
  H3Event,
  createError,
  deleteCookie,
  getCookie,
  getRequestURL,
  sanitizeStatusCode,
  setCookie,
} from 'h3'
export type { EventHandlerRequest } from 'h3'

export * from 'h3'
