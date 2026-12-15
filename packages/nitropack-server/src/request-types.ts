import type { EventHandlerRequest, H3Event } from 'h3'

/**
 * The request shapes a handler validates, extracted from the handler's own type so that Nuxt can
 * require them at the call site without the shapes being declared twice.
 *
 * h3 v1 describes a validated request with `body` and `query` only, so no headers are contributed
 * and a request's headers stay as permissive as ofetch declares them.
 */

/**
 * The request description a handler receives. The tuple guard catches the TypeScript error type
 * of an untyped `.mjs` import before it propagates through the distributive handler check.
 */
type RequestOf<Handler> = [0] extends [1 & Handler]
  ? never
  : Handler extends (event: H3Event<infer Request>) => any ? Request : never

/** Whether two types are identical, used to tell a validated shape from h3's default. */
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false

/**
 * The tuple guard catches unresolved field types that propagate through `unknown extends T`.
 * Comparing the full field with h3's `Default` distinguishes a plain event from a validated request.
 */
type Shape<T, Default = never> = [0] extends [1 & T]
  ? never
  : Equals<T, Default> extends true
    ? never
    : unknown extends T
      ? never
      : T extends Iterable<any>
        ? never
        : T extends Record<string, any>
          ? T
          : never

/** The body a handler validates, or `never` when it validates none. */
export type RequestBodyOf<Handler> = 'body' extends keyof RequestOf<Handler>
  ? Shape<RequestOf<Handler>['body'], EventHandlerRequest['body']>
  : never

/** The query a handler validates, or `never` when it validates none. */
export type RequestQueryOf<Handler> = 'query' extends keyof RequestOf<Handler>
  ? Shape<RequestOf<Handler>['query'], EventHandlerRequest['query']>
  : never
