---
title: 'defineUseAsyncDataAddon'
description: Define a reusable addon that extends composables created with createUseAsyncData.
minimalVersion: "4.6"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/addons.ts
    size: xs
---

`defineUseAsyncDataAddon` defines a reusable extension for `useAsyncData` composables created with [`createUseAsyncData`](/docs/api/composables/create-use-async-data).

An addon can declare custom call-site options, wrap the handler with middleware, attach custom reactive logic or extend the returned object.

:read-more{to="/docs/api/utils/define-use-fetch-addon" title="defineUseFetchAddon: Addons for useAsyncData work the same way as useFetch addons"}

## Usage

For example, an addon adding a `pollEvery` option that refreshes the data on an interval:

```ts [app/composables/usePolledAsyncData.ts]
const polling = defineUseAsyncDataAddon({
  setup: (options: UseAsyncDataAddonOptions<{ pollEvery?: number }>) => {
    if (import.meta.server || !options.pollEvery) { return }
    return (asyncData) => {
      const interval = setInterval(() => asyncData.refresh(), options.pollEvery)
      onScopeDispose(() => clearInterval(interval))
    }
  },
})

export const usePolledAsyncData = createUseAsyncData({ addons: [polling] })
```

```vue [app/pages/index.vue]
<script setup lang="ts">
// refreshes the data every 30 seconds
const { data } = await usePolledAsyncData(
  'mountains',
  () => $fetch('https://api.nuxtjs.dev/mountains'),
  { pollEvery: 30_000 },
)
</script>
```

::note
Addons run in the order of the `addons` array, with middleware from the first addon as the outermost wrapper. Listing the same addon object more than once runs it only once.
::

## Extending the Return Value

If `setup` returns a function, that function is called with the async data instance. Any object it returns is merged into the composable's return value.

The keys `then`, `catch` and `finally` are not merged. A function under one of these keys wraps the corresponding promise method. A non-function value, such as a string under `then`, is ignored and is not exposed on the composable. See [Wrapping `then`, `catch` and `finally`](/docs/api/utils/define-use-fetch-addon#wrapping-then-catch-and-finally).

For example, an addon that refreshes the data whenever the window regains focus, gated behind a custom `refreshOnFocus` option, and exposes the focus state to the caller:

```ts [app/composables/useCustomAsyncData.ts]
import { useWindowFocus } from '@vueuse/core'

const refreshOnFocus = defineUseAsyncDataAddon({
  // augment the call-site options for the custom useAsyncData instance 👇
  setup: (options: UseAsyncDataAddonOptions<{ refreshOnFocus?: boolean }>) => {
    // 👈 run code *before* creating the `useAsyncData` instance
    return (asyncData) => {
      // 👈 run code *after* creating the `useAsyncData` instance
      const focused = import.meta.client && options.refreshOnFocus
        ? useWindowFocus()
        : shallowRef(false)

      if (import.meta.client && options.refreshOnFocus) {
        watch(focused, (isFocused) => {
          if (isFocused) { asyncData.refresh() }
        })
      }

      return { focused } // 👈 extend the returned object with a new property
    }
  },
})

export const useCustomAsyncData = createUseAsyncData({ addons: [refreshOnFocus] })
```

```vue [app/pages/index.vue]
<script setup lang="ts">
// `refreshOnFocus` is typed on the created composable
const { data, focused } = await useCustomAsyncData(
  'mountains',
  () => $fetch('https://api.nuxtjs.dev/mountains'),
  { refreshOnFocus: true },
)
</script>
```

::note
If `setup` returns early (returns `undefined`), any extension properties are omitted at runtime even though TypeScript infers them from the returned object. Always return the extension object if callers expect those properties to exist on every call, including during SSR.
::

## Type

```ts [Signature]
function defineUseAsyncDataAddon<Opts extends Record<string, any> = {}, Ext = {}> (addon: {
  setup: (options: UseAsyncDataAddonOptions<Opts>) => ((asyncData: AsyncDataAddonInstance) => Ext | void) | void
}): UseAsyncDataAddon<Opts, Ext>
```
