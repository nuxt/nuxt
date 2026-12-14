---
title: 'Nitro'
description: 'Use the features that only Nitro provides, and learn how Nuxt configures Nitro for you.'
navigation.title: 'Overview'
---

:badge[Nitro]{color="neutral" size="xs" class="align-middle"} The pages in this section cover features that exist only when Nuxt runs on [Nitro](https://v2.nitro.build), the server engine behind the default server builder. They don't apply to `@nuxt/vite-server`, which doesn't serve the `server/` directory.

## Nitro-Only Features

The utilities in [`nuxt/server`](/docs/guide/going-further/server-imports) are not tied to Nitro, and server routes and server middleware written with them run under every server builder that serves the `server/` directory. Some features exist only on Nitro:

- [Server storage](/docs/guide/nitro/storage)
- [Cached handlers and functions](/docs/guide/nitro/cache), and the caching route rules they share a cache with
- [WebSockets](/docs/guide/nitro/websocket)
- [SQL databases](/docs/guide/nitro/database)
- [Custom error handlers](/docs/guide/nitro/error-handler) and the `error` runtime hook
- [Route metadata and OpenAPI generation](/docs/guide/nitro/route-meta)
- [Tasks](/docs/directory-structure/server/tasks)
- [Server assets](/docs/directory-structure/server/assets)
- [Server plugins](/docs/directory-structure/server/plugins) and Nitro runtime hooks
- [Deployment presets](/docs/getting-started/deployment)
- The [Nitro-only prerender options](#prerendering) in `nitro.prerender`, such as `ignoreUnprefixedPublicAssets`

Prefer `nuxt/server` when it covers what you need. The Nitro-only features are imported from `nitropack/runtime` (or from `h3` for WebSockets), and are also auto-imported in server code. Code that uses them, and most options under the `nitro` key, tie your project to Nitro.

::tip
If you author a module, see [Server Compatibility](/docs/guide/modules/server-compatibility) for writing server code that runs on every server builder.
::

## The `nitro` Key

You can use the `nitro` key in `nuxt.config` to set Nitro options directly. `@nuxt/vite-server` only reads `nitro.output.dir`, `nitro.static` and `nitro.prerender`.

::warning
This is an advanced option. Custom config can affect production deployments, as the configuration interface might change over time when Nitro is upgraded in semver-minor versions of Nuxt.
::

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  nitro: {
    preset: 'node-server',
  },
})
```

Nuxt sets a number of Nitro options itself, described in [How Nuxt Configures Nitro](#how-nuxt-configures-nitro). For every other option, see the [Nitro configuration reference](https://v2.nitro.build/config).

A module can change the Nitro configuration in the [`nitro:config`](/docs/api/advanced/hooks#nuxt-hooks-build-time) hook, and reach the Nitro instance in the `nitro:init` hook or with [`useNitro()`](/docs/api/kit/server).

## Nitro Version

Nuxt 4 builds your server with Nitro v2 (`nitropack`), which bundles the server with Rollup in a build separate from your app. The pages in this section describe Nitro v2.

From Nuxt 4.7, you can build your server with Nitro v3 instead, which is the default in Nuxt 5.

:read-more{to="/docs/getting-started/upgrade#testing-nitro-v3" title="Testing Nitro v3"}

## How Nuxt Configures Nitro

Nuxt creates the Nitro instance from your Nuxt configuration. The options below are set by Nuxt, so set them through the Nuxt option rather than under `nitro`.

### Runtime Config

Nitro reads the top-level [`runtimeConfig`](/docs/guide/going-further/runtime-config), so `useRuntimeConfig()` in server routes returns the same config as in the Vue app during server rendering. In the browser, the Vue app only receives `public` and `app`. `nitro.runtimeConfig` is merged into `runtimeConfig`, and its values win.

At runtime, environment variables prefixed with `NUXT_` override runtime config values. Variables prefixed with `NITRO_` are applied too, and win when both are set.

### Route Rules

Nitro reads the top-level [`routeRules`](/docs/guide/concepts/rendering#route-rules). A route set in `nitro.routeRules` replaces the same route in `routeRules`.

Nuxt prepares the route rules before Nitro reads them, including any that modules add in the `nitro:config` hook:

- Unless [`router.options.sensitive`](/docs/guide/recipes/custom-routing#route-rules-with-case-insensitive-routing) is `true`, route rules also match a request whose path differs only in casing.
- With payload extraction enabled (the default), routes with caching, redirect, proxy, headers or CORS rules get a matching rule for their `_payload.json` URL. See [Payloads of Cached Pages](/docs/guide/nitro/cache#payloads-of-cached-pages).

Nitro reads the status of a `redirect` rule from `redirect.statusCode`.

### Prerendering

The top-level [`prerender`](/docs/getting-started/prerendering) option holds the options every server builder reads: `routes`, `ignore` and `crawlLinks`. Options that control how the prerenderer runs go in `nitro.prerender`. `@nuxt/vite-server` reads `concurrency`, `interval`, `failOnError` and `autoSubfolderIndex` from there too, while options such as `ignoreUnprefixedPublicAssets` only apply on Nitro.

A key set in `nitro.prerender` replaces the same top-level key. If you set `routes` or `ignore` in both places, Nuxt combines the two lists and warns.

Nuxt changes some Nitro defaults: `failOnError` is `true`, so a route that fails to prerender fails the build, and `concurrency` is four times the number of CPU cores.

### Server Auto-Imports

The utilities Nitro and h3 provide, such as `defineEventHandler()`, `useStorage()` and `defineCachedFunction()`, are auto-imported in server code. So are your own exports from files in `server/utils/` and directly in `shared/utils/`, and types in `server/types/` and `shared/types/`. Set `nitro.imports` to `false` to turn auto-imports off in server code.

The `nuxt/server` utilities are not auto-imported. Import them explicitly.

:read-more{to="/docs/directory-structure/server/utils#server-helpers" title="Server Helpers"}

### Server Directory and Layers

Nitro scans the directory set by the Nuxt [`serverDir`](/docs/api/nuxt-config#serverdir) option (`server/` by default) for API routes, routes, middleware, plugins and tasks, and for Nitro modules in `server/modules/`, which run when Nitro builds the server. Nuxt adds the server directory of every [layer](/docs/getting-started/layers) to Nitro's `scanDirs`, so layers can provide server code too.

### What Nuxt Registers

Nuxt also registers:

- **The page renderer** as Nitro's renderer, so a request that no server route handles is rendered by the Vue app.
- **An error handler** that picks the format of an error response from the request, or with `experimental.inlineErrorRendering` enabled, returns JSON error responses for server routes. Setting `nitro.errorHandler` replaces it. See [Error Handler](/docs/guide/nitro/error-handler).
- **Server plugins** that apply Nuxt's route rule matching to each request, and that validate the runtime config when the server starts if you [declare a schema](/docs/guide/going-further/runtime-config#validating-with-a-schema) for it. In development, further plugins forward server logs and errors to the browser.
- **Public assets**: the `public/` directory of every layer, and the client build under `app.buildAssetsDir`, which is served with a one-year `max-age` in production.
- **Storage mounts**: `root` and `src`, read-only mounts of your project root and server directory, in development and while prerendering. While prerendering, Nuxt also mounts `internal:nuxt:prerender` to cache data between prerendered pages. See [Server Storage](/docs/guide/nitro/storage#mounts-nuxt-uses).
