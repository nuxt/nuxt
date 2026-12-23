---
title: 'createUseAsyncData'
description: A factory function to create a custom useAsyncData composable with pre-defined default options.
minimalVersion: "4.4"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/asyncData.ts
    size: xs
---

`createUseAsyncData` creates a custom [`useAsyncData`](/docs/api/composables/use-async-data) composable with pre-defined options. The resulting composable is fully typed and works exactly like `useAsyncData`, applying your factory options as defaults or overrides on each call (see [Default vs Override Mode](#default-vs-override-mode)).

::note
`createUseAsyncData` is a compiler macro. It must be used as an **exported** declaration in the `composables/` directory (or any directory scanned by the Nuxt compiler). Nuxt automatically injects de-duplication keys at build time.
::

## Usage

```ts [app/composables/useCachedData.ts]
export const useCachedData = createUseAsyncData({
  getCachedData (key, nuxtApp, ctx) {
    if (ctx.cause !== 'initial' && !nuxtApp.isHydrating) {
      return undefined
    }
    if (Object.hasOwn(nuxtApp.payload.data, key) && nuxtApp.payload.data[key] !== undefined) {
      return nuxtApp.payload.data[key]
    }
    if (Object.hasOwn(nuxtApp.static.data, key)) {
      return nuxtApp.static.data[key]
    }
  },
})
```

This wrapper reuses cached entries from `payload.data`, then `static.data`, on initial calls and during hydration. Returning a cached value for `refresh:manual`, `refresh:hook`, or `watch` would skip the handler, because [`experimental.granularCachedData`](/docs/guide/going-further/experimental-features#granularcacheddata) is enabled by default. Supplying a custom `getCachedData` also disables automatic cleanup via [`experimental.purgeCachedData`](/docs/guide/going-further/experimental-features#purgecacheddata), so cached entries stay in `payload.data` until cleared.

```vue [app/pages/index.vue]
<script setup lang="ts">
const { data: mountains } = await useCachedData(
  'mountains',
  () => $fetch('https://api.nuxtjs.dev/mountains'),
)
</script>
```

The resulting composable has the same signature and return type as [`useAsyncData`](/docs/api/composables/use-async-data).

## Type

```ts [Signature]
function createUseAsyncData<
  FResT,
  FDataT = FResT,
  FPickKeys extends KeysOf<FDataT> = KeysOf<FDataT>,
  FDefaultT = undefined,
  const FAddons extends ReadonlyArray<UseAsyncDataAddon<any, any>> = [],
> (
  options?: Partial<AsyncDataOptions<FResT, FDataT, FPickKeys, FDefaultT>> & { addons?: FAddons },
): UseAsyncData<FResT, FDataT, FPickKeys, FDefaultT, MergedAddonsOptions<FAddons>, MergedAddonsExtensions<FAddons>>

function createUseAsyncData<
  FResT,
  FDataT = FResT,
  FPickKeys extends KeysOf<FDataT> = KeysOf<FDataT>,
  FDefaultT = undefined,
> (
  options: (callerOptions: AsyncDataOptions<unknown>) => Partial<AsyncDataOptions<FResT, FDataT, FPickKeys, FDefaultT>>,
): UseAsyncData<FResT, FDataT, FPickKeys, FDefaultT>
```

The returned composable's signature includes custom options and return-value extensions from the [addons](#addons).

## Parameters

`createUseAsyncData` accepts either a plain options object (with the same options as [`useAsyncData`](/docs/api/composables/use-async-data#parameters), plus [`addons`](#addons)) or a function `(callerOptions) => options` that overrides caller options on each call. See [Default vs Override Mode](#default-vs-override-mode). `addons` is only supported when passing a plain options object.

## Return Values

`createUseAsyncData` returns a custom composable with the same signature and awaitable return value as [`useAsyncData`](/docs/api/composables/use-async-data#return-values) (`data`, `pending`, `error`, `status`, `refresh`, `execute`, and `clear`), plus any custom options and return-value extensions contributed by its [`addons`](#addons).

## Default vs Override Mode

### Default Mode (plain object)

When you pass a plain object, the factory options act as **defaults**. Callers can override any option:

```ts [app/composables/useLazyData.ts]
export const useLazyData = createUseAsyncData({
  lazy: true,
  server: false,
})
```

```ts
// Uses the defaults (lazy: true, server: false)
const { data: lazyData } = await useLazyData('lazy-mountains', () => $fetch('https://api.nuxtjs.dev/mountains'))

// Caller overrides server to true
const { data: serverData } = await useLazyData('server-mountains', () => $fetch('https://api.nuxtjs.dev/mountains'), { server: true })
```

### Override Mode (function)

When you pass a function, the factory options **override** the caller's options. The function receives the caller's options as its argument:

```ts [app/composables/useStrictData.ts]
// deep is always enforced as false
export const useStrictData = createUseAsyncData(callerOptions => ({
  deep: false,
}))
```

## Addons

In addition to `useAsyncData` options, `createUseAsyncData` accepts an `addons` array :badge[v4.6]{color="info" size="xs" class="align-middle"}. Addons are reusable units of behavior defined with [`defineUseAsyncDataAddon`](/docs/api/utils/define-use-async-data-addon). They can declare custom call-site options, run middleware around the handler, extend the returned object, and attach custom logic to the composable.

:read-more{to="/docs/api/utils/define-use-async-data-addon"}

:read-more{to="/docs/api/composables/create-use-fetch"}
