import type { EventHandlerRequest, H3Event } from 'nitro/h3'

/**
 * The request shapes a handler validates, extracted from the handler's own type so that Nuxt can
 * require them at the call site without the shapes being declared twice.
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

/**
 * A validated body is reachable two ways depending on the h3 version: through `json()` where the
 * handler's request type is `Request`-like, and directly on `body` once it describes what was
 * validated. `json()` is tried first because in the former case `body` is the unparsed stream.
 */
type BodyOf<Request> = Request extends { json: () => Promise<infer Body> }
  ? Shape<Body>
  : Request extends { body?: infer Body }
    ? Shape<Body, EventHandlerRequest['body']>
    : never

/** The body a handler validates, or `never` when it validates none. */
export type RequestBodyOf<Handler> = BodyOf<RequestOf<Handler>>

/** The query a handler validates, or `never` when it validates none. */
export type RequestQueryOf<Handler> = 'query' extends keyof RequestOf<Handler>
  ? Shape<RequestOf<Handler>['query'], EventHandlerRequest['query']>
  : never

/**
 * The value a request to a handler resolves to before serialisation: what it returns, or for a
 * handler that resolves to a `Response`, the body its `fetch` declares for that response.
 */
export type ResponseBodyOf<Handler> = Handler extends (...args: any) => infer Result
  ? Awaited<Result> extends Response
    ? Handler extends { fetch: (...args: any) => Promise<{ json: () => Promise<infer Body> }> } ? Awaited<Body> : Awaited<Result>
    : Awaited<Result>
  : any

/** The headers a handler validates, or `never` when it validates none. */
export type RequestHeadersOf<Handler> = 'headers' extends keyof RequestOf<Handler>
  ? Shape<RequestOf<Handler>['headers'], EventHandlerRequest['headers']>
  : never
