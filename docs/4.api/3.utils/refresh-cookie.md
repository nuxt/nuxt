---
title: "refreshCookie"
description: "Refresh useCookie values manually when a cookie has changed"
minimalVersion: "3.10"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/cookie.ts
    size: xs
---

::important
This utility is available since [Nuxt v3.10](/blog/v3-10).
::

## Purpose

The `refreshCookie` function is designed to refresh cookie value returned by `useCookie`.

This is useful for updating the `useCookie` ref when we know the new cookie value has been set in the browser.

::tip
:badge[v5.0]{color="info" size="xs" class="align-middle"} Cookies visible to the current document written with `$cookie.set()` or `$cookie.remove()` already update open `useCookie` refs, so `refreshCookie` is only needed when the cookie is changed outside of Nuxt, for example by a `Set-Cookie` response header. `$cookie.get()` reads the current cookie value without needing a refresh.
::

## Usage

```vue [app/app.vue]
<script setup lang="ts">
const tokenCookie = useCookie('token')

const login = async (username, password) => {
  const token = await $fetch('/api/token', { /** ... */ }) // Sets `token` cookie on response
  refreshCookie('token')
}

const loggedIn = computed(() => !!tokenCookie.value)
</script>
```

::note{to="/docs/guide/going-further/experimental-features#cookiestore"}
Since [Nuxt v3.12.0](https://github.com/nuxt/nuxt/releases/tag/v3.12.0), the experimental `cookieStore` option is enabled by default. It automatically refreshes the `useCookie` value when cookies change in the browser.
::

## Type

```ts [Signature]
export function refreshCookie (name: string): void
```
