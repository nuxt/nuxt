---
title: "$cookie"
description: "Read and write cookies imperatively without creating a reactive ref, on both server and client."
minimalVersion: "5.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/cookie.ts
    size: xs
---

## Usage

Use `$cookie` when you want to read, write, remove or listen to cookies without the overhead of a reactive `useCookie` ref.

::note
On the server, `$cookie` requires the [Nuxt context](/docs/guide/going-further/nuxt-app#the-nuxt-context), and writes (`$cookie.set()` / `$cookie.remove()`) must happen before response headers are sent (for example before the shell flushes under [`ssrStreaming`](/docs/guide/going-further/experimental-features#ssrstreaming)). On the client, it can be called anywhere.
::

```ts twoslash
import { $cookie } from '#app'
import type { CookieOptions } from '#app'

const opts: CookieOptions = {}
// ---cut---
$cookie.get('session', opts)
$cookie.getAll(opts)
$cookie.has('session')
$cookie.set('session', 'value', opts)
$cookie.remove('session', opts)
const stop = $cookie.onChange('session', (newValue) => {
  console.log(newValue)
}, opts)
```

## Methods

| Method | Description |
|--------|-------------|
| `get(name, opts?)` | Read and decode a cookie. Returns `undefined` (or `opts.default()`) if absent. Return a new object or array from `default` on each call: the value is not cloned, so on the server a shared object carries one request's changes into the next. |
| `getAll(opts?)` | Read and decode all cookies visible to the current request (server) or document (client). |
| `has(name)` | Return `true` if a cookie with `name` is present in the jar. |
| `set(name, value, opts?)` | Encode and write a cookie immediately. Passing `null` or `undefined` removes it. |
| `remove(name, opts?)` | Remove a cookie. Pass the same `path` and `domain` the cookie was set with. |
| `onChange(name, callback, opts?)` | Call `callback` with the decoded value (or `undefined` on deletion) whenever the cookie changes, including in other tabs. Returns a stop function and auto-cleans up on effect scope disposal or `opts.signal` abort. Does nothing on the server. |
| `create(defaults?)` | Create a new `$cookie` instance with merged default `CookieOptions`. |
| `options` | Readonly object containing the default options the instance was created with. |

## `$cookie` factory

Create an instance with shared options or a `serializer` (`'string'`, `'json'`, or a custom `CookieSerializer`):

```ts twoslash
import { $cookie } from '#app'
import type { CookieOptions } from '#app'

const opts: CookieOptions = {}
// ---cut---
const $myCookie = $cookie.create(opts)
const $jsonCookie = $cookie.create({ serializer: 'json' })
```

## Examples

Use `$cookie.has()` in route middleware instead of creating a reactive ref with `useCookie()`:

```ts twoslash [app/middleware/auth.global.ts]
import { $cookie, defineNuxtRouteMiddleware, navigateTo } from '#app'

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
import { $cookie } from '#app'

// ---cut---
export const $preferences = $cookie.create({
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
})

export function setLocale (locale: string) {
  $preferences.set('locale', locale)
}
```

```vue twoslash [app/components/ThemeSwitch.vue]
<script setup lang="ts">
// ---cut-start---
import { $cookie, useCookie } from '#app'

const $preferences = $cookie.create()
// ---cut-end---
const theme = useCookie('theme', { $cookie: $preferences, default: () => 'light' })
</script>

<template>
  <button @click="theme = theme === 'light' ? 'dark' : 'light'">
    {{ theme }}
  </button>
</template>
```

::
