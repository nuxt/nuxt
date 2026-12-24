---
title: "useRouter"
description: "The useRouter composable returns the router instance."
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/router.ts
    size: xs
---

```vue [app/pages/index.vue]
<script setup lang="ts">
const router = useRouter()
</script>
```

If you only need the router instance within your template, use `$router`:

```vue [app/pages/index.vue]
<template>
  <button @click="$router.back()">
    Back
  </button>
</template>
```

If you have a `app/pages/` directory, `useRouter` returns the experimental router of `vue-router` (`experimental_createRouter()` from `vue-router/experimental`). In that case `useRouter()` and `useNuxtApp().$router` have the type `EXPERIMENTAL_Router`.

::read-more{icon="i-simple-icons-vuedotjs" to="https://router.vuejs.org/experimental/router-resolver" target="_blank"}
Read `vue-router` documentation about the experimental router.
::

## Basic Manipulation

- [`getRoutes()`](https://router.vuejs.org/api/interfaces/router#getRoutes-): Get a full list of all the route records.
- [`hasRoute()`](https://router.vuejs.org/api/interfaces/router#hasRoute-): Checks if a route with a given name exists.
- [`resolve()`](https://router.vuejs.org/api/interfaces/router#resolve-): Returns the normalized version of a route location. Also includes an `href` property that includes any existing base.

```ts [Example]
const router = useRouter()

router.getRoutes()
router.hasRoute('/about')
router.resolve({ name: '/about' })
```

::note
Nuxt compiles the page routes at build time, so the router has no `addRoute()`, `removeRoute()` or `clearRoutes()` methods. Add routes with the [`pages:extend`](/docs/guide/recipes/custom-routing#pages-hook) hook instead. If you only know the routes at runtime, [add them to a dynamic resolver](/docs/guide/recipes/custom-routing#adding-routes-at-runtime).
::

`resolve()`, `push()` and `replace()` normalize a string location like a URL: characters that need it are percent-encoded, and existing percent-encoded sequences are kept. For example, `router.resolve('/a"b').fullPath` is `/a%22b`.

A location without `path` or `name`, such as `{ query: { page: '2' } }`, resolves against the current route and keeps its other query values. Set `path` to replace the full query.

## Based on History API

- [`back()`](https://router.vuejs.org/api/interfaces/router#back-): Go back in history if possible, same as `router.go(-1)`.
- [`forward()`](https://router.vuejs.org/api/interfaces/router#forward-): Go forward in history if possible, same as `router.go(1)`.
- [`go()`](https://router.vuejs.org/api/interfaces/router#go-): Move forward or backward through the history without the hierarchical restrictions enforced in `router.back()` and `router.forward()`.
- [`push()`](https://router.vuejs.org/api/interfaces/router#push-): Programmatically navigate to a new URL by pushing an entry in the history stack. **It is recommended to use [`navigateTo`](/docs/api/utils/navigate-to) instead.**
- [`replace()`](https://router.vuejs.org/api/interfaces/router#replace-): Programmatically navigate to a new URL by replacing the current entry in the routes history stack. **It is recommended to use [`navigateTo`](/docs/api/utils/navigate-to) instead.**

```ts [Example]
const router = useRouter()

router.back()
router.forward()
router.go(3)
router.push({ path: '/home' })
router.replace({ hash: '#bio' })
```

::read-more{icon="i-simple-icons-mdnwebdocs" to="https://developer.mozilla.org/en-US/docs/Web/API/History" target="_blank"}
Read more about the browser's History API.
::

## Navigation Guards

`useRouter` composable provides `afterEach`, `beforeEach` and `beforeResolve` helper methods that acts as navigation guards.

However, Nuxt has a concept of **route middleware** that simplifies the implementation of navigation guards and provides a better developer experience.

:read-more{to="/docs/directory-structure/app/middleware"}

## Promise and Error Handling

- [`isReady()`](https://router.vuejs.org/api/interfaces/router#isReady-): Returns a Promise that resolves when the router has completed the initial navigation.
- [`onError`](https://router.vuejs.org/api/interfaces/router#onError-): Adds an error handler that is called every time an uncaught error happens during navigation.

:read-more{icon="i-simple-icons-vuedotjs" to="https://router.vuejs.org/api/interfaces/router#Methods-" title="Vue Router Docs" target="_blank"}

## Universal Router Instance

If you do not have a `app/pages/` folder, then [`useRouter`](/docs/api/composables/use-router) will return a universal router instance with similar helper methods. Its type is `NuxtFallbackRouter`, and not all features may be supported or behave in exactly the same way as with `vue-router`.
