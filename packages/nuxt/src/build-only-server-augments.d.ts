/**
 * The declarations of the default server builder, pulled in when this package's own
 * declarations are emitted: the request event and the route rules it contributes to
 * `@nuxt/schema` are declared there, and Nuxt's sources are compiled against them.
 *
 * This is a build-time resolution crutch only: nothing in `src/app` depends on the shapes it
 * declares, and a project configured with another `server.builder` resolves that builder's
 * declarations instead.
 */
/// <reference path="../../nitropack-server/src/augments.ts" />

export {}
