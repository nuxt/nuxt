---
title: "callOnce"
description: "Run a function or block of code once during SSR or CSR."
minimalVersion: "3.9"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/once.ts
    size: xs
---

::important
This utility is available since [Nuxt v3.9](/blog/v3-9).
::

## Purpose

`callOnce` runs a given function or block of code only once during:

- server-side rendering, but not hydration
- client-side navigation

Use it for code that should run only once, such as logging an event or setting up global state.

## Usage

By default, `callOnce` runs the code only once. If the code runs on the server, it does not run again on the client. It also does not run again if you call `callOnce` more than once on the client, for example by navigating back to this page.

```vue [app/app.vue]
<script setup lang="ts">
const websiteConfig = useState('config')

await callOnce(async () => {
  console.log('This will only be logged once')
  websiteConfig.value = await $fetch('https://my-cms.com/api/website-config')
})
</script>
```

To run again after a later client navigation and still skip the initial server/client double execution, use `navigation` mode :badge[v3.15]{color="info" size="xs" class="align-middle"}. Call `callOnce` from a place that runs again on that navigation, such as page setup. Setup in `app.vue` does not run again on client navigation, so that file cannot use this mode to rerun the function.

```vue [app/pages/index.vue]
<script setup lang="ts">
const websiteConfig = useState('config')

await callOnce(async () => {
  console.log('This will only be logged once and then on later visits to this page')
  websiteConfig.value = await $fetch('https://my-cms.com/api/website-config')
}, { mode: 'navigation' })
</script>
```

::important
`navigation` mode is available since [Nuxt v3.15](/blog/v3-15).
::

::tip{to="/docs/getting-started/state-management#usage-with-pinia"}
`callOnce` is useful in combination with the [Pinia module](/modules/pinia) to call store actions.
::

:read-more{to="/docs/getting-started/state-management"}

::warning
`callOnce` returns `Promise<void>` and does not return the value from `fn`. You should use [`useAsyncData`](/docs/api/composables/use-async-data) or [`useFetch`](/docs/api/composables/use-fetch) if you want to do data fetching during SSR.
::

::note
`callOnce` is a composable meant to be called directly in a setup function, plugin, or route middleware, because it needs to add data to the Nuxt payload to avoid re-calling the function on the client when the page hydrates.
::

If `fn` throws, Nuxt does not store the key. The next `callOnce` call with that key can run `fn` again.

Passing a non-function `fn` throws [`NUXT_E7008`](/docs/errors/e7008). If you omit `key` in source code, Nuxt injects one at build time. Passing an empty `key` (or calling `callOnce` without a resolved string key at runtime) throws [`NUXT_E7010`](/docs/errors/e7010).

## Type

```ts [Signature]
export function callOnce (key?: string, fn?: (() => any | Promise<any>), options?: CallOnceOptions): Promise<void>
export function callOnce (fn?: (() => any | Promise<any>), options?: CallOnceOptions): Promise<void>

type CallOnceOptions = {
  /**
   * Execution mode for the callOnce function
   * @default 'render'
   */
  mode?: 'navigation' | 'render'
}
```

## Parameters

| Name | Description |
| --- | --- |
| `key` | Unique key that ensures the code runs once. If you omit it, Nuxt generates a key from the file path and the order of keyed composable calls (such as `useState`, `useAsyncData`, and `callOnce`) in that file. Pass an explicit key if it needs to remain stable across edits. |
| `fn` | Function to run once. It can be asynchronous. |
| `options` | Sets the mode: `navigation` to re-execute on navigation, or `render` to run once for the lifetime of the app. Defaults to `render`. |

- `render`: Runs once during the initial render (SSR or CSR). Default mode.
- `navigation`: Runs once during the initial render and again on subsequent client-side navigations whenever the call site re-executes (for example, when entering a page component).

## Return Values

`callOnce` returns `Promise<void>`. Await it if `fn` is asynchronous. The resolved value of `fn` is discarded.
