---
title: "$cookie"
description: "Read and write cookies imperatively on the server and client without creating a reactive ref."
minimalVersion: "5.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/cookie.ts
    size: xs
---

## Usage

Use `$cookie` to read, write, remove, or listen to cookies without the overhead of a reactive `useCookie` ref.

::note
On the server, `$cookie` requires the [Nuxt context](/docs/guide/going-further/nuxt-app#the-nuxt-context). Writes (`$cookie.set()` / `$cookie.remove()`) must happen before response headers are sent (for example, before the shell flushes under [`ssrStreaming`](/docs/guide/going-further/experimental-features#ssrstreaming)). On the client, you can call it anywhere.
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
| `get(name, opts?)` | Read and decode a cookie. Returns `undefined` if it is absent. With a `default` option, returns that value if the cookie is absent or decodes to `null` or `undefined`. Return a new object or array from `default` on each call. The value is not cloned, so on the server a shared object carries one request's changes into the next. |
| `getAll(opts?)` | Read and decode all cookies visible to the current request (server) or document (client). The returned object has no prototype, so methods like `hasOwnProperty` or `toString` are not available on it. |
| `has(name)` | Return `true` if a cookie named `name` is present in the cookie jar. |
| `set(name, value, opts?)` | Encode and write a cookie immediately. Passing `null` or `undefined` removes it. |
| `remove(name, opts?)` | Remove a cookie. Pass the same `path` and `domain` the cookie was set with. |
| `onChange(name, callback, opts?)` | Call `callback` with the decoded value (or `undefined` on deletion) whenever the cookie changes, including in other tabs. Returns a stop function and cleans up automatically on effect scope disposal or `opts.signal` abort. The `default` option is not applied. Does nothing on the server. |
| `create(defaults?)` | Create a new `$cookie` instance. `defaults` are merged with the options of the instance it is called on. |

`$cookie.options` contains the default options of the instance. Do not change it: use [`$cookie.create()`](#cookie-factory) to create an instance with other options.

::note
`onChange` uses the [CookieStore API](/docs/guide/going-further/experimental-features#cookiestore). In browsers without it, or with `experimental.cookieStore` disabled, notifications fall back to `BroadcastChannel`: only changes made with `$cookie` or `useCookie`, or reported with [`refreshCookie`](/docs/api/utils/refresh-cookie), call the callback. If `BroadcastChannel` is unavailable or the channel cannot be created (for example in an iframe), no listener is registered and those writes cannot notify the callback.
::

## `$cookie` Factory

Create an instance with shared options, for example a `serializer` (`'string'` or `'json'`) or custom `encode` and `decode` functions:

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

Pass an instance to [`useCookie()`](/docs/api/composables/use-cookie) with the `$cookie` option to read and write the ref through it. Its options are the defaults of the ref:

```ts twoslash [app/composables/useTheme.ts]
import { $cookie, useCookie } from '#app'

// ---cut---
export const $preferences = $cookie.create({
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
})

export const useTheme = () => useCookie('theme', { $cookie: $preferences, default: () => 'light' })
```
