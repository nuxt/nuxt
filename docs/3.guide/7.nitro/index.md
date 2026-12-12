---
title: 'Nitro'
description: 'Use the features that only Nitro provides, and learn how Nuxt configures Nitro for you.'
navigation.title: 'Overview'
---

:badge[Nitro]{color="neutral" size="xs" class="align-middle"} The pages in this section cover features that exist only when Nuxt runs on [Nitro](https://nitro.build), the server engine behind the default server builder. They don't apply to `@nuxt/vite-server`, which doesn't serve the `server/` directory.

## Nitro-Only Features

The utilities in [`nuxt/server`](/docs/guide/going-further/server-imports) are not tied to Nitro, and server routes and server middleware run on both Nitro server builders. Some features exist only on Nitro:

- [KV storage](/docs/guide/nitro/storage)
- [Cached handlers and functions](/docs/guide/nitro/cache), and the caching route rules they share a cache with
- [WebSockets](/docs/guide/nitro/websocket)
- [SQL databases](/docs/guide/nitro/database)
- [Custom error handlers](/docs/guide/nitro/error-handler) and the `error` runtime hook
- [Route metadata and OpenAPI generation](/docs/guide/nitro/route-meta)
- [Tasks](/docs/directory-structure/server/tasks)
- [Server assets](/docs/directory-structure/server/assets)
- [Server plugins](/docs/directory-structure/server/plugins) and Nitro runtime hooks
- [Deployment presets](/docs/getting-started/deployment)
- The [Nitro-only prerender options](#prerendering) in `nitro.prerender`, such as `ignoreStatusCodes`

Prefer `nuxt/server` when it covers what you need. Imports from `nitro` and `nitro/*`, and most options under the `nitro` key, tie your code to Nitro, and in some cases to one Nitro major:

| Server builder | Nitro | Nitro-only features |
| --- | --- | --- |
| `@nuxt/nitro-server` (default) | Nitro v3 | Imported from `nitro` and `nitro/*`, as shown in these pages |
| `@nuxt/nitropack-server` | Nitro v2 | Imported from `nitropack/runtime`, with the Nitro v2 names noted in each page |
| `@nuxt/vite-server` (experimental) | None | Not available, as `server/` isn't served |

::tip
If you author a module, see [Server Compatibility](/docs/guide/modules/server-compatibility) for writing server code that runs on every server builder.
::

## The `nitro` Key

You can use the `nitro` key in `nuxt.config` to set Nitro options directly. Its type comes from the server builder in use: Nitro v3 options with `@nuxt/nitro-server`, and Nitro v2 options with `@nuxt/nitropack-server`. `@nuxt/vite-server` only reads `nitro.output.dir`, `nitro.static` and `nitro.prerender`.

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

Nuxt sets a number of Nitro options itself, described in [How Nuxt Configures Nitro](#how-nuxt-configures-nitro). For every other option, see the [Nitro configuration reference](https://nitro.build/config).

A module can change the Nitro configuration in the [`nitro:config`](/docs/api/advanced/hooks#nuxt-hooks-build-time) hook, and reach the Nitro instance in the `nitro:init` hook or with [`useNitro()`](/docs/api/kit/server).

## Choosing the Nitro Major

Nuxt builds with Nitro v3 by default. The runtime your project installs selects the server builder:

| Installed runtime | Server builder | Nitro major |
| --- | --- | --- |
| `nitro` | `@nuxt/nitro-server`, which ships with `nuxt` | Nitro v3 |
| `nitropack` | `@nuxt/nitropack-server`, which you install | Nitro v2 |
| neither | `@nuxt/nitro-server` | Nitro v3 |

A runtime counts as installed when your project, the package that holds it or the workspace root declares it in `package.json`. A copy that is only a dependency of another package doesn't count. When both are installed, `nitro` wins. Set [`server.builder`](/docs/api/nuxt-config#builder-1) to choose explicitly.

:read-more{to="/docs/getting-started/upgrade#choosing-the-nitro-major" title="Choosing the Nitro Major"}

## Nitro Builder

The Nitro builder bundles your server. This section applies to Nitro v3. On `@nuxt/nitropack-server`, Nitro v2 always bundles the server with Rollup, in a build separate from your app, and has no `nitro.builder` option.

With the Vite app builder, Nitro v3 is built as a Vite environment, in the same Vite build as your app, and `nitro.builder` is ignored with a warning.

With another app builder, Nitro bundles the server with [Rolldown](https://rolldown.rs) by default. Select another Nitro builder with `nitro.builder` (or the `NITRO_BUILDER` environment variable): `rolldown`, `rollup`, `rspack` or `bun`. For example, to build your app with [Rsbuild](https://rsbuild.rs) (with `@nuxt/rsbuild-builder` installed) and your server with [Rspack](https://rspack.rs):

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  builder: 'rsbuild',
  nitro: {
    builder: 'rspack',
  },
})
```

When `@rspack/core` resolves from your app builder, the Nitro `rspack` builder uses that copy.

::warning
The Nitro `rspack` and `bun` builders are experimental. The `bun` builder requires running Nitro with Bun.
::

## How Nuxt Configures Nitro

Nuxt creates the Nitro instance from your Nuxt configuration. The options below are set by Nuxt, so set them through the Nuxt option rather than under `nitro`.

### Runtime Config

Nitro reads the top-level [`runtimeConfig`](/docs/guide/going-further/runtime-config), so `useRuntimeConfig()` in server routes returns the same config as in the Vue app during server rendering. In the browser, the Vue app only receives `public` and `app`. `nitro.runtimeConfig` is deprecated: Nuxt merges it into `runtimeConfig`, and its values win.

At runtime, environment variables prefixed with `NUXT_` override runtime config values. Variables prefixed with `NITRO_` are applied too, and win when both are set.

### Route Rules

Nitro reads the top-level [`routeRules`](/docs/guide/concepts/rendering#route-rules). `nitro.routeRules` is deprecated: a route set there replaces the same route in `routeRules`.

Nuxt prepares the route rules before Nitro reads them, including any that modules add in the `nitro:config` hook:

- On Nitro v3, `redirect.statusCode` is applied as `redirect.status`, with a warning. Nitro v2 reads `redirect.statusCode` and ignores `redirect.status`.
- On Nitro v3, a route pattern can contain only one catch-all (`*`, `**`, or a named parameter with `*` or `+`, such as `:path+`), and the build fails otherwise.
- With [`router.options.sensitive: false`](/docs/guide/recipes/custom-routing#route-rules-with-case-insensitive-routing), route rules also match a request whose path differs only in casing.
- With payload extraction enabled (the default), routes with caching, redirect, proxy, headers or CORS rules get a matching rule for their `_payload.json` URL. See [Payloads of Cached Pages](/docs/guide/nitro/cache#payloads-of-cached-pages).

### Prerendering

The top-level [`prerender`](/docs/getting-started/prerendering) option holds the options every server builder reads: `routes`, `ignore` and `crawlLinks`. Options that control how the prerenderer runs go in `nitro.prerender`. `@nuxt/vite-server` reads `concurrency`, `interval`, `failOnError` and `autoSubfolderIndex` from there too, while options such as `ignoreUnprefixedPublicAssets` only apply on Nitro, and `ignoreStatusCodes` only on Nitro v3.

`nitro.prerender.routes`, `nitro.prerender.ignore` and `nitro.prerender.crawlLinks` are deprecated. If you set `routes` or `ignore` in both places, Nuxt combines the two lists and warns.

Nuxt changes some Nitro defaults: `failOnError` is `true`, so a route that fails to prerender fails the build (on Nitro v3, unless its status is listed in `nitro.prerender.ignoreStatusCodes`), and `concurrency` is four times the number of CPU cores.

### Server Auto-Imports

In Nuxt 5, the utilities Nitro and h3 provide are not auto-imported in server code. Import them from `nuxt/server`, or for Nitro-only features from `nitro/*` on Nitro v3 and `nitropack/runtime` on Nitro v2. To auto-import them while you migrate, enable `experimental.nitroAutoImports`.

Your own exports from files directly in `server/utils/` and `shared/utils/`, and types in `server/types/` and `shared/types/`, are still auto-imported in server code. Set `nitro.imports` to `false` to turn this off.

:read-more{to="/docs/getting-started/upgrade#server-auto-imports-are-now-opt-in" title="Server Auto-Imports Are Now Opt-In"}

### Server Directory and Layers

Nitro scans the directory set by the Nuxt [`serverDir`](/docs/api/nuxt-config#serverdir) option (`server/` by default) for API routes, routes, middleware, plugins and tasks. Nuxt adds the server directory of every [layer](/docs/getting-started/layers) to Nitro's `scanDirs`, so layers can provide server code too.

### What Nuxt Registers

Nuxt also registers:

- **The page renderer** as Nitro's renderer, so a request that no server route handles is rendered by the Vue app.
- **An error handler** that returns JSON error responses for server routes, or picks the format from the request headers with `experimental.inlineErrorRendering` disabled. Setting `nitro.errorHandler` replaces it. See [Error Handler](/docs/guide/nitro/error-handler).
- **Server plugins** that apply environment variables to the runtime config and validate it when the server starts, and that set `cache-control` on error responses. In development, further plugins forward server logs and errors to the browser.
- **Public assets**: the `public/` directory of every layer, and the client build under `app.buildAssetsDir`, which is served with a one-year `max-age` in production.
- **KV mounts**: `root` and `src`, read-only mounts of your project root and server directory, in development and while prerendering. While prerendering, Nuxt also mounts `internal:nuxt:prerender` to cache data between prerendered pages. See [KV Storage](/docs/guide/nitro/storage#mounts-nuxt-uses).
