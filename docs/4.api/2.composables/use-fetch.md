---
title: 'useFetch'
description: 'Fetch data from an API endpoint with an SSR-friendly composable.'
minimalVersion: "3.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/fetch.ts
    size: xs
---

`useFetch` wraps [`useAsyncData`](/docs/api/composables/use-async-data) and [`$fetch`](/docs/api/utils/$fetch).
It automatically generates a key for the request, provides type hints for the request URL based on server routes, and infers the API response type.

::note
Call `useFetch` directly in a setup function, plugin, or route middleware. It returns reactive refs and stores responses in the Nuxt payload. The client can reuse those responses without re-fetching the data when the page hydrates.
::

## Usage

```vue [app/pages/modules.vue]
<script setup lang="ts">
const { data, status, error, refresh, clear } = await useFetch('/api/modules', {
  pick: ['title'],
})
</script>
```

On the server, `useFetch` sends the request with [`useRequestFetch`](/docs/api/composables/use-request-fetch). For a URL that starts with `/`, Nuxt forwards incoming request headers and cookies, except headers that must not be forwarded.

::tip{to="/docs/guide/recipes/custom-usefetch#recipe-api-client-with-auth"}
Need a custom `useFetch` with pre-defined defaults (like `baseURL` or auth headers)? Use `createUseFetch` to create a fully typed custom composable.
::

::note
You do not need to `await` `useFetch`. On the server, Nuxt waits for the promise to resolve before rendering in either case, so the returned HTML always contains the data. With `await`, execution pauses until `data` is populated, and client-side navigation is blocked until the data is ready. Without `await`, execution continues immediately, and `data` starts as its default value until the request resolves. On client-side navigation you then handle the loading and error states yourself using the returned `status` and `error` refs. This has a similar effect to the [`lazy`](#parameters) option. `lazy` is the explicit way to opt into non-blocking navigation.
::

::note
`data`, `status`, and `error` are Vue refs. Access their values with `.value` in `<script setup>`. `refresh`/`execute` and `clear` are plain functions.
::

::note
The request URL, the response, and any `body`, `query` or `headers` the matching handler validates are typed from the routes your server serves. A path built at runtime resolves to `unknown`. Naming the response type (`useFetch<Todo[]>(url)`) overrides whatever Nuxt resolved. Read more about [typed routes](/docs/getting-started/data-fetching#typed-routes).
::

Pass search parameters with the `query` option. It works as the [`query` option of `$fetch`](/docs/api/utils/$fetch#options).

```ts [app/pages/index.vue]
const param1 = ref('value1')
const { data, status, error, refresh } = await useFetch('/api/modules', {
  query: { param1, param2: 'value2' },
})
```

You can also use [interceptors](/docs/api/utils/$fetch#interceptors):

```ts [app/pages/index.vue]
const { data, status, error, refresh, clear } = await useFetch('/api/auth/login', {
  onRequest ({ options }) {
    options.headers.set('Authorization', 'token')
  },
  onResponse ({ response }) {
    console.log(response._data)
  },
})
```

### Reactive Keys and Shared State

You can use a computed ref or a plain ref as the URL. The fetch updates when the URL changes:

```vue [app/pages/[id\\].vue]
<script setup lang="ts">
const route = useRoute()
const id = computed(() => route.params.id)

const { data: post } = await useFetch(() => `/api/posts/${id.value}`)
</script>
```

The auto-generated key is unique to each call site. Calling `useFetch` with the same URL and options in different components will **not** share state. Each call performs its own request. Multiple instances of the same component do share state, since they use the same call site. To share the same `data`, `error` and `status` refs across different components, provide the same explicit `key` to each call. Calls that share a key must use the same values for:

- `handler`
- `transform`
- `pick`
- `getCachedData`
- `serialize`
- `middleware`
- `default`
- `deep`

::code-group

```vue [app/components/ComponentA.vue]
<script setup lang="ts">
const { data } = await useFetch('/api/random', { key: 'random' })
</script>
```

```vue [app/components/ComponentB.vue]
<script setup lang="ts">
const { data } = await useFetch('/api/random', { key: 'random' })
</script>
```

::

::tip
Keyed state created using `useFetch` can be retrieved across your Nuxt application using [`useNuxtData`](/docs/api/composables/use-nuxt-data).
::

::warning
`useFetch` is a reserved function name transformed by the compiler, so you should not name your own function `useFetch`. To create a custom variant with pre-defined options, use [`createUseFetch`](/docs/api/composables/create-use-fetch) instead.
::

::warning
If `data` destructured from `useFetch` is a string and not a JSON-parsed object, check your component imports. The component should not include an import statement like `import { useFetch } from '@vueuse/core'`.
::

:video-accordion{title="Watch the video from Alexander Lichter to avoid using useFetch the wrong way" videoId="njsGVmcWviY"}

:read-more{to="/docs/getting-started/data-fetching"}

### Reactive Fetch Options

You can pass fetch options as reactive values: `computed`, `ref`, and [computed getters](https://vuejs.org/guide/essentials/computed). When a reactive fetch option updates, the request refetches with the resolved value.

```ts [app/pages/index.vue]
const searchQuery = ref('initial')
const { data } = await useFetch('/api/search', {
  query: { q: searchQuery },
})
// triggers a refetch: /api/search?q=new%20search
searchQuery.value = 'new search'
```

You can opt out of this behavior with `watch: false`:

```ts [app/pages/index.vue]
const searchQuery = ref('initial')
const { data } = await useFetch('/api/search', {
  query: { q: searchQuery },
  watch: false,
})
// does not trigger a refetch
searchQuery.value = 'new search'
```

## Type

```ts [Signature]
export function useFetch<ResT, ErrorT = NuxtError<unknown>, DataT = ResT> (
  url: string | Request | Ref<string | Request> | (() => string | Request),
  options: UseFetchOptions<ResT, DataT> & { transform: (input: ResT) => DataT | Promise<DataT> },
): AsyncData<DataT, ErrorT> & Promise<AsyncData<DataT, ErrorT>>
export function useFetch<ResT, ErrorT = NuxtError<unknown>> (
  url: string | Request | Ref<string | Request> | (() => string | Request),
  options?: UseFetchOptions<ResT>,
): AsyncData<ResT, ErrorT> & Promise<AsyncData<ResT, ErrorT>>

type UseFetchOptions<ResT, DataT = ResT> = {
  key?: MaybeRefOrGetter<string>
  method?: MaybeRefOrGetter<string>
  query?: MaybeRefOrGetter<Record<string, any>>
  body?: MaybeRefOrGetter<RequestInit['body'] | Record<string, any>>
  headers?: MaybeRefOrGetter<Record<string, string> | [key: string, value: string][] | Headers>
  baseURL?: MaybeRefOrGetter<string>
  cache?: 'default' | 'force-cache' | 'no-cache' | 'no-store' | 'only-if-cached' | 'reload' | false
  server?: boolean
  lazy?: boolean
  immediate?: boolean
  getCachedData?: (key: string, nuxtApp: NuxtApp, ctx: { cause: 'initial' | 'refresh:manual' | 'refresh:hook' | 'watch' }) => DataT | undefined
  deep?: boolean
  dedupe?: 'cancel' | 'defer'
  timeout?: number
  enabled?: MaybeRefOrGetter<boolean>
  serialize?: boolean
  middleware?: AsyncDataMiddleware<ResT>[]
  default?: () => DataT | Ref<DataT>
  transform?: (input: ResT) => DataT | Promise<DataT>
  pick?: string[]
  $fetch?: typeof globalThis.$fetch
  watch?: MultiWatchSources | false
}

type AsyncData<DataT, ErrorT> = {
  data: Ref<DataT | undefined>
  pending: Ref<boolean>
  refresh: (opts?: AsyncDataExecuteOptions) => Promise<void>
  execute: (opts?: AsyncDataExecuteOptions) => Promise<void>
  clear: () => void
  error: Ref<ErrorT | undefined>
  status: Ref<AsyncDataRequestStatus>
}

interface AsyncDataExecuteOptions {
  dedupe?: 'cancel' | 'defer'
  timeout?: number
  signal?: AbortSignal
}

type AsyncDataRequestStatus = 'idle' | 'pending' | 'success' | 'error'
```

Omit `ResT` to infer the response from the route. `ErrorT` types `error`. Without `transform`, `data` uses that response type. With `transform`, Nuxt infers `DataT` from the transform return value when you omit `ResT`. If you pass `ResT`, TypeScript keeps the result type as `ResT`. Omit `ResT` and annotate the `transform` parameter to change the result type:

```ts
const { data } = await useFetch('/api/foo', {
  transform: (foo: { name: string }) => foo.name,
})
```

Shared async-data options and return values are documented on [`useAsyncData`](/docs/api/composables/use-async-data#parameters).

## Parameters

- `URL` (`string | Request | Ref<string | Request> | () => string | Request`): The URL or request to fetch. Supports reactivity for dynamic endpoints.

- `options` (object): Configuration for the fetch request. Accepts every [`$fetch` option](/docs/api/utils/$fetch#options), such as `retry`, `responseType` or the interceptors, as well as [`AsyncDataOptions`](/docs/api/composables/use-async-data#parameters). `method`, `baseURL`, `query`, `body`, `headers`, `key`, and `enabled` can be a static value, a `ref`, or a getter. `server`, `lazy`, `immediate`, and the other async-data flags are plain values.

| Option                                                                    | Type                                                                    | Default    | Description                                                                                                                                                                                                                                                                        |
|---------------------------------------------------------------------------|-------------------------------------------------------------------------|------------|------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `key`                                                                     | `MaybeRefOrGetter<string>`                                              | auto-gen   | Unique key for de-duplication. If not provided, generated from the URL, options, and a hash of the file path and call order. If the request is a `Request` object, the URL is not part of the auto key.                                                                                                                                                         |
| `method`                                                                  | `MaybeRefOrGetter<string>`                                              | `'GET'`    | HTTP request method.                                                                                                                                                                                                                                                               |
| `query`                                                                   | `MaybeRefOrGetter<Record<string, any>>`                                 | -          | Query/search params to append to the URL. Use `query`, not `params`. Nuxt drops `params` and, in development, reports `NUXT_E3010`.                                                                                                                                                                                                                         |
| `body`                                                                    | `MaybeRefOrGetter<RequestInit['body'] \| Record<string, any>>`          | -          | Request body. Objects are automatically stringified.                                                                                                                                                                                                                               |
| `headers`                                                                 | `MaybeRefOrGetter<Record<string, string> \| [key, value][] \| Headers>` | -          | Request headers.                                                                                                                                                                                                                                                                   |
| `baseURL`                                                                 | `MaybeRefOrGetter<string>`                                              | -          | Base URL for the request. Without `baseURL`, Nuxt prefixes a relative path with `app.baseURL`. A protocol-relative URL such as `//example.com` without `baseURL` throws [`NUXT_E3001`](/docs/errors/e3001).                                                                                                                                                                                                                                                          |
| `cache`                                                                   | `'default' \| 'force-cache' \| 'no-cache' \| 'no-store' \| 'only-if-cached' \| 'reload' \| false` | -          | Cache control. Nuxt drops a boolean `cache` value and does not pass it to `$fetch`. To disable the Fetch cache, use a string such as `'no-store'`.                                                                                                                                                                                        |
| `server`                                                                  | `boolean`                                                               | `true`     | Whether to fetch on the server.                                                                                                                                                                                                                                                    |
| `lazy`                                                                    | `boolean`                                                               | `false`    | If `true`, resolves after the route loads and does not block navigation. `lazy: true` matches [`useLazyFetch`](/docs/api/composables/use-lazy-fetch).                                                                                                                                                                                                                   |
| `immediate`                                                               | `boolean`                                                               | `true`     | If `false`, prevents the request from firing immediately. With `immediate: false`, changing the URL or `query` does not start a request until there is already data or a request in flight.                                                                                                                                                                                                                                |
| `default`                                                                 | `() => DataT \| Ref<DataT>`                                             | -          | Factory for the default value of `data` before the async call resolves.                                                                                                                                                                                                                         |
| `timeout` :badge[v4.2]{color="info" size="xs" class="align-middle"}       | `number`                                                                | `undefined` | Milliseconds to wait before timing out the request. `undefined` means no timeout. You can also set `timeout`, `retry`, `retryDelay`, and `retryStatusCodes` in `experimental.defaults.useFetch`.                                                                                                                                                                   |
| `transform`                                                               | `(input: ResT) => DataT \| Promise<DataT>`                              | -          | Transforms the result after it resolves.                                                                                                                                                                                                                                  |
| `getCachedData` :badge[v3.8]{color="info" size="xs" class="align-middle"} | `(key, nuxtApp, ctx) => DataT \| undefined`                             | -          | Returns cached data. See below for the default.                                                                                                                                                                                                                             |
| `pick`                                                                    | `string[]`                                                              | -          | Picks only the specified keys from the result.                                                                                                                                                                                                                                          |
| `watch`                                                                   | `MultiWatchSources \| false`                                            | watches fetch options | Array of reactive sources to watch and auto-refresh. By default Nuxt also watches reactive fetch options. `false` disables that watch and the refetch when the key changes.                                                                                                                                                                                                    |
| `deep` :badge[v3.8]{color="info" size="xs" class="align-middle"}          | `boolean`                                                               | `false`    | Returns data in a deep ref object. Defaults to `false` for improved performance (shallow ref object).                                                                                                                                                                               |
| `dedupe` :badge[v3.9]{color="info" size="xs" class="align-middle"}        | `'cancel' \| 'defer'`                                                   | `'cancel'` | Avoids fetching the same key more than once at a time.                                                                                                                                                                                                                                  |
| `enabled` :badge[v4.5]{color="info" size="xs" class="align-middle"}       | `MaybeRefOrGetter<boolean>`                                             | `true`     | Gates whether the request may run. While `false`, every execution is blocked: the initial fetch, `execute`/`refresh`, and watch triggers. Switching a reactive `enabled` from `true` to `false` cancels any in-flight request without clearing `data`. Re-enabling does not refetch on its own. |
| `serialize` :badge[v4.6]{color="info" size="xs" class="align-middle"}     | `boolean`                                                               | `true`     | Whether to store resolved data in the Nuxt payload (`__NUXT_DATA__`). When `false`, server-fetched data stays out of the payload. With the default `immediate: true` and `lazy: false`, the client starts the request during component setup while hydration is in progress. Pair with [lazy hydration](/docs/guide/best-practices/performance#lazy-hydration) to avoid hydration mismatches and unnecessary client fetches. |
| `middleware` :badge[v4.6]{color="info" size="xs" class="align-middle"}    | `AsyncDataMiddleware[]`                                                 | -          | Functions that wrap execution of the request. Each receives `next`, which runs the rest of the chain and resolves to the data, and the handler context (`{ signal }`). The first entry is the outermost wrapper. Call `next()` to continue or throw to abort. |
| `$fetch` :badge[v3.2]{color="info" size="xs" class="align-middle"}        | `typeof globalThis.$fetch`                                              | -          | Custom `$fetch` implementation. See [Custom useFetch in Nuxt](/docs/guide/recipes/custom-usefetch).                                                                                                                                                                               |

::note
Fetch options can be given a `computed` or `ref` value. Nuxt watches these values and makes new requests automatically when they update, unless `watch` is set to `false`.
::

**getCachedData default:**

```ts [Default getCachedData Implementation]
const getDefaultCachedData = (key, nuxtApp, ctx) => {
  if (nuxtApp.isHydrating) {
    return Object.hasOwn(nuxtApp.payload.data, key) ? nuxtApp.payload.data[key] : undefined
  }

  if (ctx.cause === 'initial') {
    return Object.hasOwn(nuxtApp.static.data, key) ? nuxtApp.static.data[key] : undefined
  }
}
```

Nuxt fills `nuxtApp.static.data` when payload extraction runs. See [`useAsyncData`](/docs/api/composables/use-async-data#parameters) for when that happens.

## Return Values

The call returns a `Promise` that you can await.

| Name      | Type                                                | Description                                                                                                                                                       |
|-----------|-----------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `data`    | `Ref<DataT \| undefined>`                           | The result of the asynchronous fetch.                                                                                                                             |
| `refresh` | `(opts?: AsyncDataExecuteOptions) => Promise<void>` | Refreshes the data. By default (`dedupe: 'cancel'`), a new `refresh` aborts the request that is already running. With `dedupe: 'defer'`, Nuxt waits for the current request.                                      |
| `execute` | `(opts?: AsyncDataExecuteOptions) => Promise<void>` | Alias for `refresh`.                                                                                                                                              |
| `error`   | `Ref<ErrorT \| undefined>`                          | Error object if the data fetching failed. In production, a non-HTTP error thrown on the server can reach the client as a generic `500`.                                                                                                                         |
| `status`  | `Ref<'idle' \| 'pending' \| 'success' \| 'error'>`  | Status of the data request.                                                                                                                                      |
| `pending` | `Ref<boolean>`                                      | `true` while a request is in flight. |
| `clear`   | `() => void`                                        | Resets `data` to `undefined` (or the value of `options.default()` if provided), `error` to `undefined`, sets `status` to `idle`, and cancels any pending requests. |

Awaiting the returned `Promise` makes `data` available directly in `<script setup>`. Without awaiting, `data` starts as its default value until the fetch completes. That default is `undefined` unless you pass `default`.

::tip
Even if you do not await the return value, Nuxt still waits during SSR. It waits for the request to finish and sends the resolved data to the client.
::

::note
If you have not fetched data on the server (for example, with `server: false`), a component setup call starts the request in `onBeforeMount`. After `await` in `<script setup>`, `data` is still the default value. In a plugin, the client request starts immediately.
::

::tip
You can safely destructure `then`, `catch`, and `finally` from the `Promise` if you did not await the return value.
::

### Status Values

| Status    | Meaning |
|-----------|---------|
| `idle`    | The request has not started (for example `{ immediate: false }` or `{ server: false }` on server render). |
| `pending` | The request is in progress. |
| `success` | The request completed successfully. |
| `error`   | The request failed. |

## Example

More complete examples:

:link-example{to="/docs/examples/advanced/use-custom-fetch-composable"}

:link-example{to="/docs/examples/features/data-fetching"}
