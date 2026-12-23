---
title: 'useCookie'
description: useCookie is an SSR-friendly composable to read and write cookies.
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/cookie.ts
    size: xs
---

## Usage

Within your pages, components, and plugins, you can use `useCookie` to read and write cookies in an SSR-friendly way.

```ts [Usage]
const cookie = useCookie(name, options)
```

::note
`useCookie` only works in the [Nuxt context](/docs/guide/going-further/nuxt-app#the-nuxt-context).
::

::tip
:badge[v5.0]{color="info" size="xs" class="align-middle"} If you only need to read or write a cookie once and don't need a reactive ref, for example in route middleware, plugins or event handlers, use the `$cookie` utility instead (`$cookie.get()`, `$cookie.has()`, `$cookie.set()`, `$cookie.remove()`).
::

::important
:badge[v5.0]{color="info" size="xs" class="align-middle"} Cookie values are stored as URI-encoded strings and read back as strings. To store objects, arrays, numbers or booleans, pass `serializer: 'json'`, a custom `serializer` (or `encode` / `decode`), or a [`$cookie` instance](#json-values) that defines one.
::

## Type

```ts [Signature]
import type { Ref } from 'vue'
import type { CookieSerializeOptions } from 'cookie-es'

export interface CookieSerializer<T = any> {
  decode: (value: string | null | undefined) => T
  encode: (value: T) => string
}

export interface CookieOptions<T = any> extends Omit<CookieSerializeOptions, 'encode'> {
  /**
   * @since 5.0.0
   */
  serializer?: 'string' | 'json' | CookieSerializer<T>
  decode?: (value: string | null | undefined) => T
  encode?: (value: T) => string
  default?: () => T | Ref<T>
}

export interface UseCookieOptions<T = any> extends Omit<CookieOptions<T>, 'expires'> {
  expires?: Date | (() => Date | undefined)
  watch?: boolean | 'shallow'
  readonly?: boolean
  refresh?: boolean
  filter?(key: string): boolean
  /**
   * @since 5.0.0
   */
  $cookie?: $Cookie<any>
}

export interface CookieRef<T> extends Ref<T> {}

export function useCookie<T = string | null | undefined> (
  name: string,
  options?: UseCookieOptions<T>,
): CookieRef<T>

export interface UseCookie<D = string | null | undefined> {
  <T = D> (name: string, options?: UseCookieOptions<T>): CookieRef<T>
}

/**
 * @since 5.0.0
 */
export function createUseCookie<D = string | null | undefined> (
  defaults?: UseCookieOptions<D>,
): UseCookie<D>
```

## Parameters

`name`: The name of the cookie.

`options`: Options to control cookie behavior. The object can have the following properties:

Most of the options will be directly passed to the [cookie](https://github.com/jshttp/cookie) package.

| Property      | Type                   | Default                                                        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
|---------------|------------------------|----------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `serializer` :badge[v5.0]{color="info" size="xs" class="align-middle"} | `'string' \| 'json' \| CookieSerializer<T>` | `'string'`                                                     | Built-in or custom serializer for encoding and decoding cookie values. `'string'` stores URI-encoded strings; `'json'` stores URI-encoded JSON; a `CookieSerializer` provides custom `encode` and `decode` functions. Inline `encode` / `decode` options override the serializer when both are passed. For non-primitive values, a custom `encode` must return the same string for the same value so unchanged cookies are not rewritten. |
| `decode`      | `(value: string \| null \| undefined) => T` | the serializer's `decode` (`decodeURIComponentSafe` for `'string'`)                                           | Custom function to decode the cookie value. Since the value of a cookie has a limited character set (and must be a simple string), this function can be used to decode a previously encoded cookie value into a JavaScript string or other object. <br/> **Note:** Errors thrown from a custom `decode` are not caught; the built-in serializers fall back to the raw value (`'string'`) or `undefined` (`'json'`).                                                                                                                                                                                                                                                                                                                                |
| `encode`      | `(value: T) => string` | `encodeURIComponent`                                           | Custom function to encode the cookie value. Since the value of a cookie has a limited character set (and must be a simple string), this function can be used to encode a value into a string suited for a cookie's value. For non-primitive values, return the same string for the same value: `useCookie` compares encoded output to detect changes, so varying output (for example encryption with a random IV) causes unchanged cookies to be rewritten and send a `Set-Cookie` header on every SSR response that uses the cookie.                                                                                                               |
| `default`     | `() => T \| Ref<T>`    | `undefined`                                                    | Function returning the default value if the cookie does not exist. The function can also return a `Ref`. Return a new object on each call, as the value is not cloned.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `watch`       | `boolean \| 'shallow'` | `true`                                                         | Whether to watch for changes and update the cookie. `true` for deep watch, `'shallow'` for shallow watch, i.e. data changes for only top level properties, `false` to disable. <br/> **Note:** Refresh `useCookie` values manually when a cookie has changed with [`refreshCookie`](/docs/api/utils/refresh-cookie).                                                                                                                                                                                                                                                                                                                           |
| `refresh` :badge[v4.4]{color="info" size="xs" class="align-middle"} | `boolean`              | `false`                                                        | If `true`, the cookie expiration will be refreshed on every explicit write (e.g. `cookie.value = cookie.value`), even if the value itself hasn’t changed. Note: the expiration is not refreshed automatically; you must assign to `.value` to trigger it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `readonly`    | `boolean`              | `false`                                                        | If `true`, disables writing to the cookie, on both server and client. A `default` value is still returned by the composable but is never persisted to the browser.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `filter`      | `(key: string) => boolean` | `key => key === name`                                          | Called with the cookie name to decide whether the existing cookie value is read. If it returns `false`, the cookie is treated as missing when reading it. Writes are not affected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `maxAge`      | `number`               | `undefined`                                                    | Max age in seconds for the cookie, i.e. the value for the [`Max-Age` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.2). The given number will be converted to an integer by rounding down. By default, no maximum age is set.                                                                                                                                                                                                                                                                                                                                                                                   |
| `expires`     | `Date \| (() => Date \| undefined)` | `undefined`                                                    | Expiration date for the cookie, or a getter that returns one. When a function is provided, it is evaluated on every cookie write, so the expiration can be refreshed when the value is re-set. Returning `undefined` creates a session cookie. The getter should be pure (no side effects). By default, no expiration is set. Most clients will consider this a "non-persistent cookie" and will delete it on a condition like exiting a web browser application. <br/> **Note:** The [cookie storage model specification](https://datatracker.ietf.org/doc/html/rfc6265#section-5.3) states that if both `expires` and `maxAge` is set, then `maxAge` takes precedence, but not all clients may obey this, so if both are set, they should point to the same date and time! <br/>If neither of `expires` and `maxAge` is set, the cookie will be session-only and removed when the user closes their browser. |
| `httpOnly`    | `boolean`              | `false`                                                        | Sets the HttpOnly attribute. <br/> **Note:** Be careful when setting this to `true`, as compliant clients will not allow client-side JavaScript to see the cookie in `document.cookie`.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `secure`      | `boolean`              | `false`                                                        | Sets the [`Secure` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.5). <br/>**Note:** Be careful when setting this to `true`, as compliant clients will not send the cookie back to the server in the future if the browser does not have an HTTPS connection. This can lead to hydration errors.                                                                                                                                                                                                                                                                                                                |
| `partitioned` | `boolean`              | `false`                                                        | Sets the [`Partitioned` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/draft-cutler-httpbis-partitioned-cookies#section-2.1). <br/>**Note:** This is an attribute that has not yet been fully standardized, and may change in the future. <br/>This also means many clients may ignore this attribute until they understand it.<br/>More information can be found in the [proposal](https://github.com/privacycg/CHIPS).                                                                                                                                                                                                            |
| `domain`      | `string`               | `undefined`                                                    | Sets the [`Domain` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.3). By default, no domain is set, and most clients will consider applying the cookie only to the current domain.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `path`        | `string`               | `'/'`                                                          | Sets the [`Path` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.4). By default, the path is considered the ["default path"](https://datatracker.ietf.org/doc/html/rfc6265#section-5.1.4).                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sameSite`    | `boolean \| string`    | `undefined`                                                    | Sets the [`SameSite` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis-03#section-4.1.2.7). <br/>- `true` will set the `SameSite` attribute to `Strict` for strict same-site enforcement.<br/>- `false` will not set the `SameSite` attribute.<br/>- `'lax'` will set the `SameSite` attribute to `Lax` for lax same-site enforcement.<br/>- `'none'` will set the `SameSite` attribute to `None` for an explicit cross-site cookie.<br/>- `'strict'` will set the `SameSite` attribute to `Strict` for strict same-site enforcement.                                                                    |
| `$cookie` :badge[v5.0]{color="info" size="xs" class="align-middle"} | `$Cookie<any>`         | `$cookie`                                                      | Sets the [`$cookie` instance](/docs/api/utils/$cookie) that's used under the hood. Its options are used as defaults for this cookie.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

::warning
`useCookie` uses the value returned by `default` directly without cloning it. When storing an object or array, return a new instance on each call, including any nested objects, instead of a shared constant: on the server, mutating a shared object carries one request's changes into the next.

```ts
const defaults = { theme: 'light' }

// Shared across requests on the server
useCookie('settings', { serializer: 'json', default: () => defaults })

// A new object on each call
useCookie('preferences', { serializer: 'json', default: () => ({ theme: 'light' }) })
```
::

## Return Values

Returns a Vue `Ref<T>` representing the cookie value. Updating the ref will update the cookie (unless `readonly` is set). The ref is SSR-friendly and will work on both client and server.

## Example

### Basic Usage

The example below creates a cookie called `counter`. If the cookie doesn't exist, it is initially set to a random value. Whenever we update the `counter` variable, the cookie will be updated accordingly. The `encode` and `decode` options store the value as a number.

```vue [app/app.vue]
<script setup lang="ts">
const counter = useCookie<number | null>('counter', {
  encode: value => String(value),
  decode: (value) => {
    const number = Number(value)
    return value && Number.isFinite(number) ? number : null
  },
})

counter.value ||= Math.round(Math.random() * 1000)
</script>

<template>
  <div>
    <h1>Counter: {{ counter || '-' }}</h1>
    <button @click="counter = null">
      reset
    </button>
    <button @click="counter--">
      -
    </button>
    <button @click="counter++">
      +
    </button>
  </div>
</template>
```

### JSON Values

Pass `serializer: 'json'` directly to `useCookie`, create a reusable composable with `createUseCookie({ serializer: 'json' })` and call it directly, or create a `$cookie` instance with `$cookie.create({ serializer: 'json' })` and pass it via the `$cookie` option.

```ts [app/utils/json-cookie.ts]
export const $jsonCookie = $cookie.create({ serializer: 'json' })
```

### Readonly Cookies

```vue [app/app.vue]
<script setup lang="ts">
const user = useCookie(
  'userInfo',
  {
    $cookie: $jsonCookie,
    default: () => ({ score: -1 }),
    watch: false,
  },
)

if (user.value) {
  // the actual `userInfo` cookie will not be updated
  user.value.score++
}
</script>

<template>
  <div>User score: {{ user?.score }}</div>
</template>
```

### Writable Cookies

```vue [app/app.vue]
<script setup lang="ts">
const list = useCookie<number[]>(
  'list',
  {
    $cookie: $jsonCookie,
    default: () => [],
    watch: 'shallow',
  },
)

function add () {
  list.value?.push(Math.round(Math.random() * 1000))
  // list cookie won't be updated with this change
}

function save () {
  // the actual `list` cookie will be updated
  list.value &&= [...list.value]
}
</script>

<template>
  <div>
    <h1>List</h1>
    <pre>{{ list }}</pre>
    <button @click="add">
      Add
    </button>
    <button @click="save">
      Save
    </button>
  </div>
</template>
```

### Refreshing Cookies

```vue [app/app.vue]
<script setup lang="ts">
const session = useCookie(
  'session', {
    maxAge: 60 * 60, // 1 hour
    refresh: true,
    default: () => 'active',
  })

// Even if the value does not change,
// the cookie expiration will be refreshed
// every time the setter is called
session.value = 'active'
</script>

<template>
  <div>Session: {{ session }}</div>
</template>
```

### Dynamic Expiration with a Getter

Use a function for `expires` when you want a fresh expiration date every time the cookie is written (for example, sliding sessions or tokens):

```vue [app/app.vue]
<script setup lang="ts">
const token = useCookie('token', {
  // Re-evaluated on every write: keep this getter pure
  expires: () => new Date(Date.now() + 60 * 60 * 1000), // 1 hour from now
})

// Assigning a new value also refreshes the cookie expiration
token.value = 'new-token'
</script>
```

### Shared Defaults with `createUseCookie`

:badge[v5.0]{color="info" size="xs" class="align-middle"} Use `createUseCookie` to create your own `useCookie` composable with default options. Options passed when calling it override the defaults. If you pass a `default` option for an object or array, return a new instance on each call because the value is not cloned.

::code-group

```ts [app/composables/use-preference-cookie.ts]
export const usePreferenceCookie = createUseCookie({
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax',
})
```

```vue [app/app.vue]
<script setup lang="ts">
const theme = usePreferenceCookie('theme', { default: () => 'light' })
</script>
```

::

The defaults only apply to refs created with this composable. To share options with [`$cookie`](/docs/api/utils/$cookie) calls as well, create a `$cookie` instance with `$cookie.create()` and pass it with the `$cookie` option.

### Cookies in API Routes

You can use `getCookie` and `setCookie` from [`nuxt/server`](/docs/guide/going-further/server-imports) to read and set cookies in server API routes.

```ts [server/api/counter.ts]
import { defineEventHandler, getCookie, setCookie } from 'nuxt/server'

export default defineEventHandler((event) => {
  // Read counter cookie
  let counter = Number(getCookie(event, 'counter') || 0)

  // Increase counter cookie by 1
  setCookie(event, 'counter', String(++counter))

  // Send JSON response
  return { counter }
})
```

:link-example{to="/docs/examples/advanced/use-cookie"}
