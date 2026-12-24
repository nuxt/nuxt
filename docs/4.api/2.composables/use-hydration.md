---
title: 'useHydration'
description: 'Allows full control of the hydration cycle to set and receive data from the server.'
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/hydrate.ts
    size: xs
---

`useHydration` sets data on the server for each HTTP request and restores it on the client. Use it when you need full control over the hydration cycle.

::note
This is an advanced composable, designed for plugins and Nuxt modules.
::

::note
`useHydration` is designed to **ensure state synchronization and restoration during SSR**. If you need to create a globally reactive state that is SSR-friendly in Nuxt, [`useState`](/docs/api/composables/use-state) is the recommended choice.
::

## Usage

On the server, `useHydration` stores the result of `get` in `nuxtApp.payload` under the key you provide. During hydration, the client reads that value and passes it to `set`. This avoids redundant computations or API calls.

::code-group

```ts [With useHydration]
export default defineNuxtPlugin((nuxtApp) => {
  const myStore = new MyStore()

  useHydration(
    'myStoreState',
    () => myStore.getState(),
    data => myStore.setState(data),
  )
})
```

```ts [Without useHydration]
export default defineNuxtPlugin((nuxtApp) => {
  const myStore = new MyStore()

  if (import.meta.server) {
    nuxtApp.hooks.hook('app:rendered', () => {
      nuxtApp.payload.myStoreState = myStore.getState()
    })
  }

  if (import.meta.client) {
    nuxtApp.hooks.hook('app:created', () => {
      myStore.setState(nuxtApp.payload.myStoreState)
    })
  }
})
```
::

## Type

```ts [Signature]
export function useHydration<K extends keyof NuxtPayload, T = NuxtPayload[K]> (key: K, get: () => T, set: (value: T) => void): void
```

## Parameters

| Parameter | Type | Description |
| --- | --- | --- |
| `key` | `string` | A unique key that identifies the data in your Nuxt application. |
| `get` | `() => T` | A function that runs **only on the server** (after SSR rendering finishes) to set the initial value. |
| `set` | `(value: T) => void` | A function that runs **only on the client** (when the app is created, or immediately when registered later during hydration) to receive the data. |

## Return Values

This composable does not return any value.

::read-more{to="/docs/api/composables/on-prehydrate"}
Read more about running a callback in the browser immediately before hydration with `onPrehydrate`.
::
