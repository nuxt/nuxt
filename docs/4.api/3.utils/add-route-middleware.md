---
title: 'addRouteMiddleware'
description: 'addRouteMiddleware() dynamically adds route middleware in your application.'
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/router.ts
    size: xs
---

::note
Route middleware are navigation guards stored in the [`app/middleware/`](/docs/directory-structure/app/middleware) directory of your Nuxt application (unless [set otherwise](/docs/api/nuxt-config#middleware)).
::

## Type

```ts [Signature]
function addRouteMiddleware (name: string, middleware: RouteMiddleware, options?: AddRouteMiddlewareOptions): () => void
function addRouteMiddleware (middleware: RouteMiddleware): () => void

interface AddRouteMiddlewareOptions {
  global?: boolean
}
```

## Parameters

### `name`

- **Type:** `string` | `RouteMiddleware`

The first argument can be a string or a `RouteMiddleware` function. The function takes the next route `to` as the first argument and the current route `from` as the second. Both are Vue route objects.

Learn more about available properties of [route objects](/docs/api/composables/use-route).

### `middleware`

- **Type:** `RouteMiddleware`

The second argument is a `RouteMiddleware` function. It receives the `to` and `from` route objects. It is optional if the first argument to `addRouteMiddleware()` is already a function.

### `options`

- **Type:** `AddRouteMiddlewareOptions`

Optional. Set `global` to `true` to indicate whether the route middleware is global. The default is `false`.

## Return Values

`addRouteMiddleware()` returns a function that removes the middleware. Use the return value when the middleware should apply for only part of the app lifetime:

```ts [app/plugins/onboarding.ts]
export default defineNuxtPlugin(() => {
  const onboarded = useCookie<boolean>('onboarded')
  if (onboarded.value) {
    return
  }

  const unregister = addRouteMiddleware((to) => {
    if (to.path !== '/onboarding') {
      return navigateTo('/onboarding')
    }
  })

  watch(onboarded, (value) => {
    if (value) {
      unregister()
    }
  })
})
```

When you register middleware from a component, call the returned function when the component unmounts, for example with `onScopeDispose(unregister)`. To guard leaving the current page, use [`onBeforeRouteLeave`](https://router.vuejs.org/api/functions/onBeforeRouteLeave.html) instead.

Removing a named middleware that overrides one in the `app/middleware/` directory restores the original. If the name has since been registered again with a different function, the returned function does nothing.

## Example

### Named Route Middleware

```ts [app/plugins/my-plugin.ts]
export default defineNuxtPlugin(() => {
  addRouteMiddleware('named-middleware', () => {
    console.log('named middleware added in Nuxt plugin')
  })
})
```

A named middleware registered this way overrides any existing middleware of the same name in the `app/middleware/` directory.

### Global Route Middleware

You can define global route middleware in two ways:

- Pass a function as the first argument without a name. Nuxt treats it as global middleware and runs it on every route change.

  ```ts [app/plugins/my-plugin.ts]
  export default defineNuxtPlugin(() => {
    addRouteMiddleware((to, from) => {
      console.log('anonymous global middleware that runs on every route change')
    })
  })
  ```

- Set the optional third argument `{ global: true }` to indicate whether the route middleware is global.

  ```ts [app/plugins/my-plugin.ts]
  export default defineNuxtPlugin(() => {
    addRouteMiddleware('global-middleware', (to, from) => {
      console.log('global middleware that runs on every route change')
    },
    { global: true },
    )
  })
  ```

Global middleware added with `addRouteMiddleware` normally runs after global middleware from the `app/middleware/` directory. If you register the same function that a global middleware file exports, Nuxt keeps one entry and runs it at that file middleware's position.
