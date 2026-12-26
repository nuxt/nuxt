---
title: 'useAsyncData'
description: useAsyncData provides access to data that resolves asynchronously in an SSR-friendly composable.
minimalVersion: "3.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/asyncData.ts
    size: xs
---

Use `useAsyncData` in pages, components, plugins, and route middleware to access data that resolves asynchronously.

::note
Call `useAsyncData` directly in the [Nuxt context](/docs/guide/going-further/nuxt-app#the-nuxt-context). It returns reactive refs and stores responses in the Nuxt payload. The client can reuse those responses without re-fetching the data when the page hydrates.
::

## Usage

```vue [app/pages/index.vue]
<script setup lang="ts">
const { data, status, pending, error, refresh, clear } = await useAsyncData(
  'mountains',
  (_nuxtApp, { signal }) => $fetch('https://api.nuxtjs.dev/mountains', { signal }),
)
</script>
```

::tip{to="/docs/api/composables/create-use-async-data"}
Need a custom `useAsyncData` with pre-defined defaults? Use `createUseAsyncData` to create a fully typed custom composable. See the [custom useFetch recipe](/docs/guide/recipes/custom-usefetch) for details.
::

::note
You do not need to `await` `useAsyncData`. On the server, Nuxt waits for the promise to resolve before rendering in either case, so the returned HTML always contains the data. With `await`, execution pauses until `data` is populated, and client-side navigation is blocked until the data is ready. Without `await`, execution continues immediately, and `data` starts as its default value until the request resolves. On client-side navigation you then handle the loading and error states yourself using the returned `status` and `error` refs. This has a similar effect to the [`lazy`](#parameters) option. `lazy` is the explicit way to opt into non-blocking navigation.
::

::note
On client-side navigation, `await` with `lazy: true` does not wait for the handler.
::

::note
`data`, `status`, `pending`, and `error` are Vue refs. Access their values with `.value` in `<script setup>`. `refresh`/`execute` and `clear` are plain functions.
::

::warning
`useAsyncData` is a reserved function name transformed by the compiler, so you should not name your own function `useAsyncData`.
::

:read-more{to="/docs/getting-started/data-fetching#useasyncdata"}

## Type

```ts [Signature]
export type AsyncDataHandler<ResT> = (nuxtApp: NuxtApp, ctx: AsyncDataHandlerContext) => Promise<ResT>

export function useAsyncData<ResT, NuxtErrorDataT = unknown, DataT = ResT> (
  handler: AsyncDataHandler<ResT>,
  options?: AsyncDataOptions<ResT, DataT>,
): AsyncData<DataT, NuxtError<NuxtErrorDataT>> & Promise<AsyncData<DataT, NuxtError<NuxtErrorDataT>>>
export function useAsyncData<ResT, NuxtErrorDataT = unknown, DataT = ResT> (
  key: MaybeRefOrGetter<string>,
  handler: AsyncDataHandler<ResT>,
  options?: AsyncDataOptions<ResT, DataT>,
): AsyncData<DataT, NuxtError<NuxtErrorDataT>> & Promise<AsyncData<DataT, NuxtError<NuxtErrorDataT>>>

type AsyncDataOptions<ResT, DataT = ResT> = {
  server?: boolean
  lazy?: boolean
  immediate?: boolean
  deep?: boolean
  dedupe?: 'cancel' | 'defer'
  default?: () => DataT | Ref<DataT>
  transform?: (input: ResT) => DataT | Promise<DataT>
  pick?: string[]
  watch?: MultiWatchSources
  getCachedData?: (key: string, nuxtApp: NuxtApp, ctx: { cause: 'initial' | 'refresh:manual' | 'refresh:hook' | 'watch' }) => DataT | undefined
  timeout?: number
  enabled?: MaybeRefOrGetter<boolean>
  serialize?: boolean
  middleware?: AsyncDataMiddleware<ResT>[]
}

type AsyncDataMiddleware<ResT> = (next: () => Promise<ResT>, ctx: AsyncDataHandlerContext) => Promise<ResT>

type AsyncData<DataT, ErrorT> = {
  data: Ref<DataT | undefined>
  refresh: (opts?: AsyncDataExecuteOptions) => Promise<void>
  execute: (opts?: AsyncDataExecuteOptions) => Promise<void>
  clear: () => void
  error: Ref<ErrorT | undefined>
  status: Ref<AsyncDataRequestStatus>
  pending: Ref<boolean>
}

interface AsyncDataExecuteOptions {
  dedupe?: 'cancel' | 'defer'
  timeout?: number
  signal?: AbortSignal
}

type AsyncDataRequestStatus = 'idle' | 'pending' | 'success' | 'error'

interface AsyncDataHandlerContext {
  signal: AbortSignal
}
```

To create a custom composable, see [`createUseAsyncData`](/docs/api/composables/create-use-async-data). To read cached data by key, see [`useNuxtData`](/docs/api/composables/use-nuxt-data).

:read-more{to="/docs/getting-started/data-fetching"}

## Parameters

- `key`: a unique key so Nuxt can deduplicate data fetching across requests. Without a key, Nuxt generates one from a hash of the file path and the call order in that file.
- `handler`: an asynchronous function that must not return `undefined`. If it returns `undefined` on the server, the client may fetch again during hydration. `null`, `0`, `false`, and `''` are valid results.
::warning
The `handler` function should be **side-effect free** to ensure predictable behavior during SSR and CSR hydration. If you need to trigger side effects, use the [`callOnce`](/docs/api/utils/call-once) utility to do so.
::
- `options` (object): Configuration for the asynchronous function call. The `key`, `watch` sources, and `enabled` can be reactive. Other options are read as plain values when `useAsyncData` is called.

| Option                                                                    | Type                                        | Default    | Description                                                                                                                                                                                                                                                                          |
|---------------------------------------------------------------------------|---------------------------------------------|------------|--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `server`                                                                  | `boolean`                                   | `true`     | Whether Nuxt calls the function on the server.                                                                                                                                                                                                                                       |
| `lazy`                                                                    | `boolean`                                   | `false`    | If `true`, resolves after the route loads and does not block navigation.                                                                                                                                                                                                             |
| `immediate`                                                               | `boolean`                                   | `true`     | If `false`, Nuxt does not call the function immediately.                                                                                                                                                                                                                              |
| `default`                                                                 | `() => DataT \| Ref<DataT>`                 | -          | Factory for the default value of `data` before the async call resolves.                                                                                                                                                                                                              |
| `timeout` :badge[v4.2]{color="info" size="xs" class="align-middle"}       | `number`                                    | `undefined` | Milliseconds to wait before timing out the call. `undefined` means no timeout.                                                                                                                                                                                    |
| `transform`                                                               | `(input: ResT) => DataT \| Promise<DataT>`  | -          | Transforms the result after it resolves. If you also set `pick`, Nuxt runs `transform` first, then `pick`.                                                                                                                                                                           |
| `getCachedData` :badge[v3.8]{color="info" size="xs" class="align-middle"} | `(key, nuxtApp, ctx) => DataT \| undefined` | -          | Returns cached data. See below for the default. With the default `experimental.granularCachedData: true`, Nuxt also calls this function on `refresh` and `watch`. A custom `getCachedData` turns off automatic cleanup of the cache entry (`experimental.purgeCachedData`). |
| `pick`                                                                    | `string[]`                                  | -          | Picks only the specified keys from the result.                                                                                                                                                                                                                                       |
| `watch`                                                                   | `MultiWatchSources`                         | -          | Reactive sources to watch and refresh automatically.                                                                                                                                                                                                                                 |
| `deep` :badge[v3.8]{color="info" size="xs" class="align-middle"}          | `boolean`                                   | `false`    | Returns data in a deep ref object. Defaults to `false` unless you set `experimental.defaults.useAsyncData.deep`.                                                                                                                                                                     |
| `dedupe` :badge[v3.9]{color="info" size="xs" class="align-middle"}        | `'cancel' \| 'defer'`                       | `'cancel'` | Policy when an execution is triggered more than once at a time.                                                                                                                                                                                                                      |
| `enabled` :badge[v4.5]{color="info" size="xs" class="align-middle"}       | `MaybeRefOrGetter<boolean>`                 | `true`     | Gates whether the `handler` may run. While `false`, every execution is blocked: the initial fetch, `execute`/`refresh`, and watch triggers. Switching a reactive `enabled` from `true` to `false` cancels any in-flight request without clearing `data`. Re-enabling does not refetch on its own. |
| `serialize` :badge[v4.6]{color="info" size="xs" class="align-middle"}     | `boolean`                                   | `true`     | Whether to store resolved data in the Nuxt payload (`__NUXT_DATA__`). When `false`, server-fetched data stays out of the payload. With the default `immediate: true` and `lazy: false`, the client starts the request during component setup while hydration is in progress. Pair with [lazy hydration](/docs/guide/best-practices/performance#lazy-hydration) to avoid hydration mismatches and unnecessary client fetches. |
| `middleware` :badge[v4.6]{color="info" size="xs" class="align-middle"}    | `AsyncDataMiddleware[]`                     | -          | Functions that wrap execution of the `handler`. Each receives `next`, which runs the rest of the chain and resolves to the data, and the handler context (`{ signal }`). The first entry is the outermost wrapper. Call `next()` to continue or throw to abort. |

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

Nuxt fills `nuxtApp.static.data` when payload extraction runs. The default `experimental.payloadExtraction` is `'client'` with SSR. Extraction also needs a static build, prerendered routes, or cached routes. In a normal SSR render without those routes, `static.data` stays empty.

::note
`lazy: false` uses `<Suspense>` to block the loading of the route before the data has been fetched. Consider using `lazy: true` and implementing a loading state instead for a snappier user experience.
::

::read-more{to="/docs/api/composables/use-lazy-async-data"}
You can use `useLazyAsyncData` to have the same behavior as `lazy: true` with `useAsyncData`.
::

:video-accordion{title="Watch a video from Alexander Lichter about client-side caching with getCachedData" videoId="aQPR0xn-MMk"}

### Shared State and Option Consistency

Calls to `useAsyncData` with the same key share `data`, `error`, `status`, and `pending` refs.

These options **must be consistent** across all calls with the same key:

| Option | Kind |
|--------|------|
| `handler` | function |
| `deep` | option |
| `transform` | function |
| `pick` | array |
| `getCachedData` | function |
| `default` | value |
| `serialize` | option |
| `middleware` | array |

In development, Nuxt warns when a later call sets `deep: true` and the current data is still a shallow ref. Changing `deep` from `true` to `false` does not trigger that warning.

These options **can differ** without triggering warnings:

| Option |
|--------|
| `server` |
| `lazy` |
| `immediate` |
| `dedupe` |
| `watch` |
| `enabled` |

```ts [app/pages/index.vue]
// This will trigger a development warning
const { data: users1 } = useAsyncData('users', (_nuxtApp, { signal }) => $fetch('/api/users', { signal }), { deep: false })
const { data: users2 } = useAsyncData('users', (_nuxtApp, { signal }) => $fetch('/api/users', { signal }), { deep: true })

// This is allowed
const { data: usersA } = useAsyncData('users', (_nuxtApp, { signal }) => $fetch('/api/users', { signal }), { immediate: true })
const { data: usersB } = useAsyncData('users', (_nuxtApp, { signal }) => $fetch('/api/users', { signal }), { immediate: false })
```

::tip
Keyed state created using `useAsyncData` can be retrieved across your Nuxt application using [`useNuxtData`](/docs/api/composables/use-nuxt-data). To refresh or clear keys from outside the component, use [`refreshNuxtData`](/docs/api/utils/refresh-nuxt-data) and [`clearNuxtData`](/docs/api/utils/clear-nuxt-data).
::

## Return Values

The call returns reactive refs and functions for the request.

| Name      | Type                                                | Description                                                                                                                                                       |
|-----------|-----------------------------------------------------|-------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `data`    | `Ref<DataT \| undefined>`                           | The result of the asynchronous function.                                                                                                                          |
| `refresh` | `(opts?: AsyncDataExecuteOptions) => Promise<void>` | Refreshes the data. By default (`dedupe: 'cancel'`), a new `refresh` aborts the request that is already running. With `dedupe: 'defer'`, Nuxt waits for the current request. |
| `execute` | `(opts?: AsyncDataExecuteOptions) => Promise<void>` | Alias for `refresh`.                                                                                                                                              |
| `error`   | `Ref<NuxtError \| undefined>`                       | The error if the asynchronous function threw.                                                                                                                     |
| `status`  | `Ref<'idle' \| 'pending' \| 'success' \| 'error'>`  | Status of the asynchronous function call.                                                                                                                         |
| `pending` | `Ref<boolean>`                                      | `true` while a request is in flight.                                                                                                                              |
| `clear`   | `() => void`                                        | Resets `data` to `undefined` (or the value of `options.default()` if provided), `error` to `undefined`, sets `status` to `idle`, and cancels any pending calls.    |

Awaiting the returned `Promise` makes `data` available directly in `<script setup>`. Without awaiting, `data` starts as its default value until the fetch completes. That default is `undefined` unless you pass `default`.

::tip
Even if you do not await the return value, Nuxt still waits during SSR. It waits for the request to finish and sends the resolved data to the client.
::

::note
If you have not fetched data on the server (for example, with `server: false`), a component setup call starts the request in `onBeforeMount`. After `await` in `<script setup>`, `data` is still the default value. In a plugin, the client request starts immediately.
::

In production, Nuxt writes a generic `500` error to `error` for a server throw of this kind. The throw is neither an HTTP error (such as one created with [`createError`](/docs/api/utils/create-error)) nor a failed `$fetch` with a response status. Nuxt does not send that error's message and data to the browser.

If you abort a request and the signal reason is a `DOMException` named `AbortError`, Nuxt does not fill `error`. `status` becomes `idle`. `controller.abort()` uses that reason. `controller.abort(new Error('cancelled'))` keeps that reason, fills `error`, and sets `status` to `error`.

::tip
You can safely destructure `then`, `catch`, and `finally` from the `Promise` if you did not await the return value.
::

### Status Values

| Status    | Meaning |
|-----------|---------|
| `idle`    | The function has not been called yet (for example `{ immediate: false }` or `{ server: false }` on server render). |
| `pending` | The function has been called and the promise is pending. |
| `success` | The function returned a value. |
| `error`   | The function threw an error. |

## Example

### Watch Parameters

The built-in `watch` option automatically reruns the handler when it detects a change.

```vue [app/pages/index.vue]
<script setup lang="ts">
const page = ref(1)
const { data: posts } = await useAsyncData(
  'posts',
  (_nuxtApp, { signal }) => $fetch('https://api.nuxtjs.dev/posts', {
    query: {
      page: page.value,
    },
    signal,
  }), {
    watch: [page],
  },
)
</script>
```

### Reactive Keys

Use a computed ref, plain ref, or getter function as the key. Data refetches automatically when the key changes.

```vue [app/pages/[id\\].vue]
<script setup lang="ts">
const route = useRoute()
const userId = computed(() => `user-${route.params.id}`)

const { data: user } = useAsyncData(
  userId,
  () => $fetch(`/api/users/${route.params.id}`),
)
</script>
```

### Make Your `handler` Abortable

Pass `signal` from the second `handler` argument to cancel requests you no longer need, such as when a user navigates away. `$fetch` natively supports abort signals.

```ts [app/pages/index.vue]
const { data, error, refresh } = await useAsyncData(
  'users',
  (_nuxtApp, { signal }) => $fetch('/api/users', { signal }),
)

refresh() // cancels the previous $fetch request when dedupe is 'cancel'
```

You can also pass an `AbortSignal` to `refresh`/`execute` to cancel individual requests manually.

```ts [app/pages/index.vue]
const { refresh } = await useAsyncData(
  'users',
  (_nuxtApp, { signal }) => $fetch('/api/users', { signal }),
)
let abortController: AbortController | undefined

function handleUserAction () {
  abortController = new AbortController()
  refresh({ signal: abortController.signal })
}

function handleCancel () {
  abortController?.abort() // aborts the ongoing refresh request
}
```

If your `handler` function does not support abort signals, implement your own abort logic with the provided `signal`.

```ts [app/pages/index.vue]
const { data, error } = await useAsyncData(
  'users',
  (_nuxtApp, { signal }) => {
    return new Promise((resolve, reject) => {
      const request = startRequest()
      signal.addEventListener('abort', () => {
        request.abort()
        reject(new Error('Request aborted'))
      })
      request.then(resolve, reject)
    })
  },
)

function startRequest () {
  const controller = new AbortController()
  return {
    abort: () => controller.abort(),
    then: (resolve: (value: unknown) => void, reject: (reason?: unknown) => void) =>
      $fetch('/api/users', { signal: controller.signal }).then(resolve, reject),
  }
}
```

Nuxt aborts the handler signal when:

- A new request is made with `dedupe: 'cancel'`
- A new execution with `dedupe: 'cancel'` is served from `getCachedData`
- The `clear` function is called
- The `options.timeout` duration is exceeded
