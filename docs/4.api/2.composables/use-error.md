---
title: "useError"
description: Returns the global Nuxt error that is being handled.
minimalVersion: "3.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/error.ts
    size: xs
---

## Usage

`useError` returns the global Nuxt error that is being handled. You can call it on the client and on the server. It keeps a reactive, SSR-friendly error state across your app.

```ts
const error = useError()
```

Call `useError` in components, pages, plugins, and route middleware to access or react to the current Nuxt error.

## Type

```ts [Signature]
interface NuxtError<DataT = unknown> {
  status: number
  statusText: string | undefined
  message: string
  data: DataT | undefined
  cause: unknown
  fatal: boolean
  headers: Headers | undefined
  body: Record<string, unknown> | undefined
  unhandled: boolean | undefined
}

export const useError: () => Ref<NuxtError | undefined>
```

On the SSR error page, the payload stores a plain object that includes `url` with the request URL. The `NuxtError` interface above does not declare `url`.

## Parameters

`useError` takes no parameters.

## Return Values

Returns a `Ref` containing the current Nuxt error, or `undefined` if there is no error. The ref updates when the error state changes.

## Example

```vue
<script setup lang="ts">
const error = useError()

if (error.value) {
  console.error('Nuxt error:', error.value)
}
</script>
```

:read-more{to="/docs/getting-started/error-handling"}

:read-more{to="/docs/api/utils/show-error"}

:read-more{to="/docs/api/utils/clear-error"}

:read-more{to="/docs/api/utils/create-error"}
