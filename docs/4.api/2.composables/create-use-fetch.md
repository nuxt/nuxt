---
title: 'createUseFetch'
description: A factory function to create a custom useFetch composable with pre-defined default options.
minimalVersion: "4.4"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/fetch.ts
    size: xs
---

`createUseFetch` creates a custom [`useFetch`](/docs/api/composables/use-fetch) composable with pre-defined options. The resulting composable is fully typed and works exactly like `useFetch`. It applies your factory options as defaults or overrides on each call (see [Default vs Override Mode](#default-vs-override-mode)).

::note
`createUseFetch` is a compiler macro. It must be used as an **exported** declaration in a `composables/` directory of your app or a layer. Nuxt automatically injects de-duplication keys at build time.
::

## Usage

```ts [app/composables/useAPI.ts]
export const useAPI = createUseFetch({
  baseURL: 'https://api.nuxt.com',
})
```

```vue [app/pages/modules.vue]
<script setup lang="ts">
const { data: modules } = await useAPI('/modules')
</script>
```

## Default vs Override Mode

### Default Mode (plain object)

When you pass a plain object, the factory options act as **defaults**. Callers can override any option:

```ts [app/composables/useAPI.ts]
export const useAPI = createUseFetch({
  baseURL: 'https://api.nuxt.com',
  lazy: true,
})
```

```ts
// Uses the default baseURL
const { data } = await useAPI('/modules')

// Caller overrides the baseURL
const { data } = await useAPI('/modules', { baseURL: 'https://other-api.com' })
```

### Override Mode (function)

When you pass a function, the factory options **override** the caller's options. The function receives the caller's options as its argument, so you can read them to compute your overrides:

```ts [app/composables/useAPI.ts]
// baseURL is always enforced, regardless of what the caller passes
export const useAPI = createUseFetch(callerOptions => ({
  baseURL: 'https://api.nuxt.com',
}))
```

This is useful for enforcing settings the caller should not change, such as authentication headers or a specific base URL.

## Type

```ts [Signature]
function createUseFetch (
  options?: Partial<UseFetchOptions> & { addons?: UseFetchAddon[] },
): typeof useFetch

function createUseFetch (
  options: (callerOptions: UseFetchOptions) => Partial<UseFetchOptions>,
): typeof useFetch

// where the client declares the routes it serves
function createUseFetch<Routes> (
  options: Partial<UseFetchOptions> & { routes: Routes, addons?: UseFetchAddon[] },
): DeclaredUseFetch<Routes>
```

The returned composable's signature includes custom options and return-value extensions from the [addons](#addons).

## Parameters

`createUseFetch` accepts a plain options object or a function `(callerOptions) => options` that overrides caller options on each call. The object form takes the same options as [`useFetch`](/docs/api/composables/use-fetch#parameters), plus [`addons`](#addons). Pass [`routes`](#typing-a-third-party-api) with the object form to type a client for another API. See [Default vs Override Mode](#default-vs-override-mode). `addons` is only supported when passing a plain options object.

| Argument form | What you pass | `addons` | `routes` | Precedence |
|---|---|---|---|---|
| Plain object | `Partial<UseFetchOptions>` | supported | supported | Factory options are defaults; caller options win. |
| Function | `(callerOptions) => Partial<UseFetchOptions>` | not supported | not supported | Factory options override caller options. |

## Return Values

`createUseFetch` returns a custom composable with the same signature and awaitable return value as [`useFetch`](/docs/api/composables/use-fetch#return-values): `data`, `pending`, `error`, `status`, `refresh`, `execute`, and `clear`. It also includes any custom options and return-value extensions contributed by its [`addons`](#addons).

## Typing a Third-Party API

By default, a composable created with `createUseFetch` is typed from the routes your own server
serves. A request to another API therefore resolves to `unknown`. Pass `routes` to say what that API
serves; every request the composable makes is then resolved against it instead:

```ts [app/composables/usePetStore.ts]
import type { DynamicParam, Endpoint } from 'nuxt/app'

interface Pet { id: number, name: string }

interface PetStoreRoutes {
  '/pets': {
    [Endpoint]: {
      GET: { response: Pet[], query: { limit?: number } }
      POST: { response: Pet, body: { name: string } }
    }
    // a path parameter, matched positionally
    [DynamicParam]: {
      [Endpoint]: { GET: { response: Pet } }
    }
  }
}

export const usePetStore = createUseFetch({
  baseURL: 'https://api.example.com',
  routes: {} as PetStoreRoutes,
})
```

```ts
const { data: pets } = await usePetStore('/pets')
//      ^? Pet[]
const { data: pet } = await usePetStore('/pets/42')
//      ^? Pet
await usePetStore('/pets', { method: 'post', body: { name: 'Rex' } })
await usePetStore('/pets', { method: 'post' })
//                          ^ body is required
```

```ts
// With experimental.strictRouteTypes enabled:
await usePetStore('/pats')
//                ^ no GET route matches '/pats'
await usePetStore('/pets', { method: 'put' })
//                          ^ no PUT route matches '/pets'
```

Only the type of `routes` is read, so pass `{} as Routes`; the value is dropped before the request is
made. The declared paths are matched **as written**, since they are the paths the API documents. Do
not prefix them with the `baseURL`. A path built at runtime resolves to `unknown`.

By default, `experimental.strictRouteTypes` is disabled. A path or method the declared routes do not
serve still compiles and resolves to `unknown`, as it does for your own server routes. Enable
[`experimental.strictRouteTypes`](/docs/guide/going-further/experimental-features#strictroutetypes)
to reject declared-route paths and methods that the route set does not serve. Absolute URLs are
exempt from this check, and unmatched absolute URLs resolve to `unknown`.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  experimental: {
    strictRouteTypes: true,
  },
})
```

::note
The routes a client declares are its own. They are not added to your app's route set, so plain
`$fetch` and `useFetch` are unaffected. This client resolves its requests against the declared
routes, not your own server's.
::

::tip
The interface above is the shape [`fetchdts`](https://github.com/unjs/fetchdts) uses, which is what
Nuxt generates for your own server routes. A module can therefore generate one from an API
description, such as an OpenAPI document, with `compileRoutes` from `fetchdts/compiler`. Then hand
the emitted interface to `routes`.
::

## Combining with a Custom `$fetch`

You can pass a custom `$fetch` instance to `createUseFetch`:

```ts [app/composables/useAPI.ts]
export const useAPI = createUseFetch(callerOptions => ({
  $fetch: useNuxtApp().$api as typeof $fetch,
  ...callerOptions,
}))
```

::important
The **function signature** (override mode) is required here. It ensures [`useNuxtApp()`](/docs/api/composables/use-nuxt-app) is called in the setup context, at the composable call site, rather than in the module scope. In module scope, no Nuxt instance is available.
::

## Addons

In addition to `useFetch` options, `createUseFetch` accepts an `addons` array :badge[v4.6]{color="info" size="xs" class="align-middle"}. Addons are reusable units of behavior defined with [`defineUseFetchAddon`](/docs/api/utils/define-use-fetch-addon). They can declare custom call-site options, run middleware around the handler, extend the returned object, and attach custom logic to the composable.

:read-more{to="/docs/api/utils/define-use-fetch-addon"}

:read-more{to="/docs/guide/recipes/custom-usefetch"}
