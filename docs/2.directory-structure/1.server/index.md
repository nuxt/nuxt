---
title: server
head.title: 'server/'
description: The server/ directory is used to register API routes, server routes, middleware and other server code for your application.
navigation.title: Overview
navigation.icon: i-vscode-icons-folder-type-server
---

Nuxt scans the `server/` directory to register the server routes, middleware and other server code of your application, and reloads them when they change in development.

```bash [Directory Structure]
-| server/
---| api/
-----| hello.ts      # /api/hello
---| routes/
-----| bonjour.ts    # /bonjour
---| middleware/
-----| log.ts        # log all requests
---| plugins/
-----| setup.ts      # runs when the server starts
---| utils/
-----| format.ts     # auto-imported in server code
---| types/
-----| todo.ts       # auto-imported types for server code
---| tasks/
-----| db/
-------| seed.ts     # the `db:seed` task
---| assets/
-----| data.json     # bundled with the server, read at runtime
```

```ts twoslash [server/api/hello.ts]
import { defineHandler } from 'nuxt/server'

export default defineHandler((event) => {
  return {
    hello: 'world',
  }
})
```

You can now call this API from your pages and components, on the server and in the browser:

```vue [app/pages/index.vue]
<script setup lang="ts">
const { data } = await useFetch('/api/hello')
</script>

<template>
  <pre>{{ data }}</pre>
</template>
```

::read-more{to="/docs/guide/going-further/server-imports"}
`nuxt/server` is the import surface for server utilities. It is not tied to a particular h3 or Nitro version.
::

## Server Builders

The `server/` directory is served by the Nitro-based server builders: `@nuxt/nitro-server` (the default, running Nitro v3) and `@nuxt/nitropack-server` (Nitro v2). Some features of the directory, such as [server plugins](/docs/directory-structure/server/plugins), [tasks](/docs/directory-structure/server/tasks) and [server assets](/docs/directory-structure/server/assets), exist only on Nitro and are marked as such.

The experimental `@nuxt/vite-server` builder does not serve the `server/` directory, and warns when a project has one.

:read-more{to="/docs/guide/going-further/builders#serving-server-handlers"}

## Vue App and Server Code

::important
Do not import Vue app code (components, composables, or other app-only utilities) in your server routes or utilities, and do not import server-only code in your Vue app.
::

The Vue app and the server are bundled separately and run in different contexts. Code that both need belongs in the [`shared/`](/docs/directory-structure/shared) directory.

:read-more{to="/docs/directory-structure/shared#vue-app-and-server-code" title="Vue App and Server Code"}

## Server Alias :badge[v4.3]{color="info" size="xs" class="align-middle"}

You can use the `#server` alias to import files from anywhere within the `server/` directory, regardless of the importing file's location.

```ts [server/api/users/[id\\]/profile.ts]
import { defineHandler, getRouterParam } from 'nuxt/server'
import { formatUser } from '#server/utils/formatUser'

export default defineHandler((event) => {
  return formatUser(getRouterParam(event, 'id'))
})
```

::note
The `#server` alias can only be used within the `server/` directory. Importing from `#server` in the Vue app fails the build.
::

## TypeScript

Server code runs in a different context from the Vue app, with its own auto-imports and types. Nuxt generates a `.nuxt/tsconfig.server.json` that covers the `server/` directory, and the [`tsconfig.json`](/docs/directory-structure/tsconfig) at the root of your project references it. To change its options, use `typescript.serverTsConfig` in your `nuxt.config`.

:read-more{to="/docs/guide/concepts/typescript#project-references"}

## Server Routes

Files in `server/api/` are registered as routes prefixed with `/api`, and files in `server/routes/` as routes without a prefix.

::card-group
  ::card{icon="i-vscode-icons-folder-type-api" title="server/api/" to="/docs/directory-structure/server/api"}
  API routes, route parameters, HTTP methods, and common request and response recipes.
  ::
  ::card{icon="i-vscode-icons-folder-type-route" title="server/routes/" to="/docs/directory-structure/server/routes"}
  Server routes without the `/api` prefix, such as a generated `/sitemap.xml`.
  ::
::

## Server Middleware

Files in `server/middleware/` run on every request, before the matching server route or page.

:read-more{to="/docs/directory-structure/server/middleware"}

## Server Plugins

Files in `server/plugins/` are registered as Nitro plugins, which run once when the server starts.

:read-more{to="/docs/directory-structure/server/plugins"}

## Server Utilities

Exports of the files in `server/utils/` are auto-imported in your server code.

:read-more{to="/docs/directory-structure/server/utils"}

## Server Types

Types exported from the files in `server/types/` are auto-imported in your server code.

:read-more{to="/docs/directory-structure/server/types"}

## Server Tasks

Files in `server/tasks/` define Nitro tasks, which run on demand or on a schedule.

:read-more{to="/docs/directory-structure/server/tasks"}

## Server Assets

Files in `server/assets/` are bundled with the server, which can read them at runtime.

:read-more{to="/docs/directory-structure/server/assets"}

## Nitro Configuration

With a Nitro server builder, the `nitro` key in your `nuxt.config` configures Nitro directly, including its KV storage.

::read-more{to="/docs/guide/nitro"}
Read more about Nitro configuration, Nitro builders and storage in the Nitro guide.
::
