---
title: 'abortNavigation'
description: 'abortNavigation stops navigation and throws an error if you pass one.'
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/router.ts
    size: xs
---

::warning
`abortNavigation` is only usable inside a [route middleware handler](/docs/directory-structure/app/middleware). In development, calling it when no navigation is pending throws [`NUXT_E2003`](/docs/errors/e2003).
::

## Type

```ts [Signature]
export function abortNavigation (err?: string | Partial<NuxtError>): false
```

## Parameters

### `err`

- **Type**: `string` | `Partial<NuxtError>`

  Optional error. An empty string is treated as omitted. Any other value is passed to [`createError`](/docs/api/utils/create-error) and thrown. A string becomes the error message, and an object can set fields such as `status`, `statusText`, and `fatal`.

## Return Values

Without `err` (or with an empty string `''`), `abortNavigation` returns `false`. Return that value from the middleware to cancel the navigation.

With any other `err`, `abortNavigation` throws the error created by `createError` and does not return.

- **Returning `false`**: On the server, and during initial hydration of a client-only render with pages enabled, returning `false` from middleware makes Nuxt show the error page with status `404`. When pages are disabled, the lightweight router cancels that initial client-only hydration without calling `showError`. On a subsequent client navigation, returning `false` cancels the navigation.
- **Throwing an error**: On the server and during initial load (with pages enabled), any error thrown by `abortNavigation` opens the error page. On subsequent client navigations, passing `fatal: true` causes Nuxt to call `showError` before throwing, which opens the error page instead of only aborting the navigation.

## Example

```ts [app/middleware/auth.ts]
export default defineNuxtRouteMiddleware((to, from) => {
  const user = useState('user', () => ({ isAuthorized: false }))

  if (!user.value.isAuthorized) {
    return abortNavigation()
  }

  if (to.path !== '/edit-post') {
    return navigateTo('/edit-post')
  }
})
```

### `err` as a String

```ts [app/middleware/auth.ts]
export default defineNuxtRouteMiddleware((to, from) => {
  const user = useState('user', () => ({ isAuthorized: false }))

  if (!user.value.isAuthorized) {
    return abortNavigation('Insufficient permissions.')
  }
})
```

### `err` as an Object

```ts [app/middleware/auth.ts]
export default defineNuxtRouteMiddleware(() => {
  const user = useState('user', () => ({ isAuthorized: false }))

  if (!user.value.isAuthorized) {
    return abortNavigation({
      status: 403,
      statusText: 'Forbidden',
      fatal: true,
    })
  }
})
```

You can also pass a caught [`Error`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error) instance (`Error` is assignable to `Partial<NuxtError>` and passed through to `createError`):

```ts [app/middleware/auth.ts]
export default defineNuxtRouteMiddleware(() => {
  try {
    // code that might throw an error
  } catch (err) {
    return abortNavigation(err instanceof Error ? err : 'Request failed.')
  }
})
```
