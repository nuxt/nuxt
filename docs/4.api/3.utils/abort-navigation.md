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
export function abortNavigation (err?: string | Partial<NuxtError>)
```

## Parameters

### `err`

- **Type**: `string` | `Partial<NuxtError>`

  Optional error. An empty string is treated as omitted. Any other value is passed to [`createError`](/docs/api/utils/create-error) and thrown. A string becomes the error message. An object can set fields such as `status`, `statusText`, and `fatal`.

## Return Values

Without `err`, `abortNavigation` returns `false`. An empty string has the same result. Return that value from the middleware to cancel the navigation.

With any other `err`, `abortNavigation` throws and does not return.

On the server, returning `false` from middleware makes Nuxt show the error page with status `404`. During hydration of a client-only render, the pages router also shows that page for the same `false`. When pages are disabled, the lightweight router returns `false` during that hydration and does not call `showError`. On a later client navigation, returning `false` cancels the navigation.

If the error object has `fatal: true`, Nuxt calls `showError` before throwing, which opens the error page.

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
    abortNavigation('Insufficient permissions.')
  }
})
```

### `err` as an Object

```ts [app/middleware/auth.ts]
export default defineNuxtRouteMiddleware(() => {
  const user = useState('user', () => ({ isAuthorized: false }))

  if (!user.value.isAuthorized) {
    abortNavigation({
      status: 403,
      statusText: 'Forbidden',
      fatal: true,
    })
  }
})
```

A caught [`Error`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Error) also works when the app runs, because `abortNavigation` passes the value to `createError`:

```ts [app/middleware/auth.ts]
export default defineNuxtRouteMiddleware(() => {
  try {
    // code that might throw an error
  } catch (err) {
    abortNavigation(err instanceof Error ? err : 'Request failed.')
  }
})
```
