---
title: "$cookie"
description: ""
minimalVersion: "5.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/cookie.ts
    size: xs
---

## Usage

```ts twoslash
import {$cookie} from '#app'
import type {UseCookieOptions} from '#app'

const opts: UseCookieOptions = {}
// ---cut---
$cookie.get('session', opts)
$cookie.getAll(opts)
$cookie.has('session', opts)
$cookie.set('session', 'value', opts)
$cookie.remove('session')
const stop = $cookie.onChange('session', (newValue) => {
  console.log(newValue)
}, opts)
```

## `$cookie` factory

```ts twoslash
import {$cookie} from '#app'
import type {CookieOptions} from '#app'

const opts: CookieOptions = {}
// ---cut---
const $myCookie = $cookie.create(opts)
```

## Examples

It is better to use `$cookie.has()` than `useCookie().value`:

```ts twoslash [app/middleware/auth.global.ts]
import {$cookie, defineNuxtRouteMiddleware, navigateTo} from '#app'

// ---cut---
export default defineNuxtRouteMiddleware((to) => {
  if (to.path.startsWith('/dashboard') && !$cookie.has('session')) {
    return navigateTo('/login')
  }
})
```

You can create your own `$cookie` instance and pass it to `useCookie()`.

::code-group

  ```ts twoslash [app/utils/preferences.ts]
import {$cookie} from '#app'

// ---cut---
export const $preferences = $cookie.create({
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
})

export function setLocale(locale: string) {
  $preferences.set('locale', locale)
}
  ```

  ```vue twoslash [app/components/ThemeSwitch.vue]
<script setup lang="ts">
  // ---cut-start---
  import {$cookie} from '#app'

  const $preferences = $cookie.create()
  // ---cut-end---
  const theme = useCookie('theme', {$cookie: $preferences, default: () => 'light'})
</script>

<template>
  <button @click="theme = theme === 'light' ? 'dark' : 'light'">
    {{ theme }}
  </button>
</template>
  ```

::
