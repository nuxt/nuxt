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
| `get(name, opts?)` | Read and decode a cookie. Returns `undefined` if absent. |
| `getAll(opts?)` | Read and decode all cookies visible to the current request (server) or document (client). |
| `has(name)` | Return `true` if a cookie with `name` is present in the jar. |
| `set(name, value, opts?)` | Encode and write a cookie immediately. Passing `null` or `undefined` removes it. |
| `remove(name, opts?)` | Remove a cookie. Pass the same `path` and `domain` the cookie was set with. |
| `onChange(name, callback, opts?)` | Call `callback` with the decoded value (or `undefined` on deletion) whenever the cookie changes, including in other tabs. Returns a stop function, which is also called when the current effect scope is disposed. Does nothing on the server. |
| `create(defaults?)` | Create a new `$cookie` instance with merged default `CookieOptions`. |

## `$cookie` factory

Create an instance with shared options. Values are stored as strings by default. Pass `serializer: 'json'` to store them as JSON, or `encode` and `decode` functions for any other format:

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

Pass the same options to `$cookie.create()` and [`createUseCookie()`](/docs/api/composables/use-cookie#shared-defaults-with-createusecookie) to share them between both:

```ts twoslash [app/utils/preferences.ts]
import { $cookie, createUseCookie } from '#app'

// ---cut---
const options = {
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
} as const

export const $preferences = $cookie.create(options)
export const usePreferenceCookie = createUseCookie(options)

export function setLocale (locale: string) {
  $preferences.set('locale', locale)
}
```
