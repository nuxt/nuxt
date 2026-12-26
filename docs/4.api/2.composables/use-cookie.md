---
title: 'useCookie'
description: useCookie is an SSR-friendly composable to read and write cookies.
minimalVersion: "3.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/cookie.ts
    size: xs
---

## Usage

Use `useCookie` to read and write cookies in an SSR-friendly way in pages, components, plugins, and route middleware.

```ts [Usage]
const cookie = useCookie(name, options)
```

::note
On the server, `useCookie` needs the [Nuxt context](/docs/guide/going-further/nuxt-app#the-nuxt-context). On the client, it can read and write `document.cookie` without that context.
::

::tip
:badge[v5.0]{color="info" size="xs" class="align-middle"} If you only need to read or write a cookie once and don't need a reactive ref, for example in route middleware, plugins or event handlers, use the `$cookie` utility instead (`$cookie.get()`, `$cookie.has()`, `$cookie.set()`, `$cookie.remove()`).
::

::important
:badge[v5.0]{color="info" size="xs" class="align-middle"} Cookie values are stored as URI-encoded strings and read back as strings. To store objects, arrays, numbers or booleans, pass `serializer: 'json'`, custom `encode` and `decode` functions, or a [`$cookie` instance](#json-values) with those options.
::

## Type

```ts [Signature]
import type { Ref } from 'vue'

export interface CookieSerializeOptions {
  maxAge?: number
  expires?: Date
  domain?: string
  path?: string
  httpOnly?: boolean
  secure?: boolean
  partitioned?: boolean
  priority?: 'low' | 'medium' | 'high'
  sameSite?: boolean | 'lax' | 'strict' | 'none'
}

export interface CookieOptions<T = any> extends Omit<CookieSerializeOptions, 'encode'> {
  serializer?: 'string' | 'json'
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
  $cookie?: $Cookie<any>
}

export interface CookieRef<T> extends Ref<T> {}

export function useCookie<T = string | null | undefined> (
  name: string,
  options: UseCookieOptions<T> & { default: () => T | Ref<T>, readonly: true },
): Readonly<CookieRef<T>>
export function useCookie<T = string | null | undefined> (
  name: string,
  options: UseCookieOptions<T> & { default: () => T | Ref<T> },
): CookieRef<T>
export function useCookie<T = string | null | undefined> (
  name: string,
  options: UseCookieOptions<T> & { readonly: true },
): Readonly<CookieRef<T | undefined>>
export function useCookie<T = string | null | undefined> (
  name: string,
  options?: UseCookieOptions<T>,
): CookieRef<T | undefined>

type CookieReadValue<T, HasDefault extends boolean> = HasDefault extends true ? T : T | undefined
type CookieRefResult<T, IsReadonly extends boolean> = IsReadonly extends true ? Readonly<CookieRef<T>> : CookieRef<T>

export interface UseCookie<
  D = string | null | undefined,
  DefaultReadonly extends boolean = false,
  HasDefault extends boolean = false,
> {
  <T = D> (name: string, options: UseCookieOptions<T> & { default: () => T | Ref<T>, readonly: true }): Readonly<CookieRef<T>>
  <T = D> (name: string, options: UseCookieOptions<T> & { default: () => T | Ref<T>, readonly: false }): CookieRef<T>
  <T = D> (name: string, options: UseCookieOptions<T> & { default: () => T | Ref<T> }): CookieRefResult<T, DefaultReadonly>
  <T = D> (name: string, options: UseCookieOptions<T> & { readonly: true }): Readonly<CookieRef<CookieReadValue<T, HasDefault>>>
  <T = D> (name: string, options: UseCookieOptions<T> & { readonly: false }): CookieRef<CookieReadValue<T, HasDefault>>
  <T = D> (name: string, options?: UseCookieOptions<T>): CookieRefResult<CookieReadValue<T, HasDefault>, DefaultReadonly>
}

export function createUseCookie<D = string | null | undefined> (
  defaults: UseCookieOptions<D> & { default: () => D | Ref<D>, readonly: true },
): UseCookie<D, true, true>
export function createUseCookie<D = string | null | undefined> (
  defaults: UseCookieOptions<D> & { readonly: true },
): UseCookie<D, true, false>
export function createUseCookie<D = string | null | undefined> (
  defaults: UseCookieOptions<D> & { default: () => D | Ref<D> },
): UseCookie<D, false, true>
export function createUseCookie<D = string | null | undefined> (
  defaults?: UseCookieOptions<D>,
): UseCookie<D>

export const $cookie: $Cookie

export function refreshCookie (name: string): void

type CookieMethodOptions<T = any> = Omit<CookieOptions<T>, 'expires'> & {
  expires?: Date | (() => Date | undefined)
}

export interface $Cookie<D = string | null | undefined> {
  readonly options: CookieMethodOptions<D>
  get<T = any> (name: string, opts?: CookieMethodOptions<T>): T | undefined
  set<T = any> (name: string, value: T | null | undefined, opts?: CookieMethodOptions<T>): void
  has (name: string): boolean
  remove (name: string, opts?: CookieMethodOptions): void
  onChange<T = any> (name: string, callback: (value: T | undefined) => void, opts?: CookieMethodOptions<T> & { signal?: AbortSignal }): () => void
  create<T = any> (defaults?: CookieMethodOptions<T>): $Cookie<T>
  getAll<T = any> (opts?: CookieMethodOptions<T>): Record<string, T | undefined>
}
```

`UseCookie` is exported from `nuxt/app`. `createUseCookie({ readonly: true })` returns `UseCookie<D, true, false>`, so a call without options is readonly. A factory `default` sets `HasDefault` to `true`. The exported `UseCookie` type also limits `T` to values the decoder returns. The default decoder returns strings, so `createUseCookie()('test', { default: () => 500 })` is a type error. Pass `serializer: 'json'` or a numeric `decode` to store a number. `CookieMethodOptions` is the options type used by `$cookie` methods. Nuxt does not export that name.

## Parameters

`name`: The name of the cookie.

`options`: Options to control cookie behavior.

Nuxt serializes `Set-Cookie` attributes with [`cookie-es`](https://github.com/unjs/cookie-es). Nuxt itself handles `encode`, `decode`, and `serializer`.

| Property      | Type                   | Default                                                        | Description                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
|---------------|------------------------|----------------------------------------------------------------|----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| `serializer` :badge[v5.0]{color="info" size="xs" class="align-middle"} | `'string' \| 'json'`   | `'string'`                                                     | How cookie values are encoded and decoded. `'string'` stores URI-encoded strings, and `'json'` stores URI-encoded JSON. If you also pass `encode` or `decode`, each replaces only its own half of the serializer. A `serializer` passed in a call replaces any `encode` and `decode` set in the defaults of `createUseCookie()` or `$cookie.create()`. |
| `decode`      | `(value: string \| null \| undefined) => T` | the `serializer`'s `decode`                                    | Custom function to decode the cookie value. A cookie value has a limited character set and must be a simple string. This function can decode a previously encoded cookie value into a JavaScript string or other object. <br/> **Note:** Errors thrown from a custom `decode` are not caught. The built-in serializers fall back to the raw value (`'string'`) or `undefined` (`'json'`).                                                                                                                                                                                                                                                                                                                                |
| `encode`      | `(value: T) => string` | the `serializer`'s `encode`                                    | Custom function to encode the cookie value. A cookie value has a limited character set and must be a simple string. This function can encode a value into a string suited for a cookie's value. For non-primitive values, return the same string for the same value. `useCookie` compares encoded output to detect changes. Varying output, for example encryption with a random IV, causes unchanged cookies to be rewritten. That rewrite sends a `Set-Cookie` header on every SSR response that uses the cookie.                                                                                                               |
| `default`     | `() => T \| Ref<T>`    | `undefined`                                                    | Function returning the default value if the cookie does not exist, or if decoding the cookie returns `null` or `undefined`. If the cookie has already expired, Nuxt does not use `default` and the ref is `undefined`. The function can also return a `Ref`. Return a new object on each call, because the value is not cloned.                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `watch`       | `boolean \| 'shallow'` | `true`                                                         | Controls the client watcher that writes the cookie when the ref changes. `true` for deep watch, `'shallow'` for shallow watch, `false` to disable that watcher. On the server, Nuxt writes the final ref value when rendering finishes. `false` does not skip that final write, and it does not skip the client write when the effect scope is disposed. <br/> By default `experimental.cookieStore` is `true`. When the browser exposes `cookieStore`, Nuxt updates the ref from CookieStore events and [`refreshCookie`](/docs/api/utils/refresh-cookie) does nothing. Call `refreshCookie` on the client when CookieStore is missing or `experimental.cookieStore` is `false`.                                                                                                                                                                                                                                                                                                                           |
| `refresh` :badge[v4.4]{color="info" size="xs" class="align-middle"} | `boolean`              | `false`                                                        | If `true`, Nuxt refreshes the cookie expiration on every explicit write (for example `cookie.value = cookie.value`), even if the value itself has not changed. Nuxt does not refresh the expiration automatically. You must assign to `.value` to trigger it. Ignored when `readonly` is `true`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `readonly`    | `boolean`              | `false`                                                        | If `true`, disables writing to the cookie on both server and client. The composable still returns a `default` value, but it is never persisted to the browser.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `filter`      | `(key: string) => boolean` | `key => key === name`                                          | Called with the cookie name to decide whether Nuxt reads the existing cookie value. If it returns `false`, Nuxt treats the cookie as missing when reading it. Writes are not affected.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `maxAge`      | `number`               | `undefined`                                                    | Max age in seconds for the cookie: the value for the [`Max-Age` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.2). Pass an integer. A non-integer value throws [`NUXT_E7011`](/docs/errors/e7011). By default, no maximum age is set.                                                                                                                                                                                                                                                                                                                                                                                   |
| `expires`     | `Date \| (() => Date \| undefined)` | `undefined`                                                    | Expiration date for the cookie, or a getter that returns one :badge[v4.6]{color="info" size="xs" class="align-middle"}. When you pass a function, it is evaluated on every cookie write. The expiration can then refresh when the value is set again. Returning `undefined` creates a session cookie. The getter should be pure, with no side effects. By default, no expiration is set. Most clients consider this a non-persistent cookie. They delete it on a condition such as exiting a web browser application. <br/> **Note:** The [cookie storage model specification](https://datatracker.ietf.org/doc/html/rfc6265#section-5.3) states that if both `expires` and `maxAge` are set, then `maxAge` takes precedence. Not all clients may obey this. If both are set, they should point to the same date and time. If neither `expires` nor `maxAge` is set, the cookie is session-only. It is removed when the user closes their browser. |
| `httpOnly`    | `boolean`              | `false`                                                        | Sets the HttpOnly attribute. <br/> **Note:** Set this to `true` with care. Compliant clients do not allow client-side JavaScript to see the cookie in `document.cookie`.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `secure`      | `boolean`              | `false`                                                        | Sets the [`Secure` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.5). <br/>**Note:** Set this to `true` with care. Compliant clients do not send the cookie back to the server in the future if the browser does not have an HTTPS connection. This can lead to hydration errors.                                                                                                                                                                                                                                                                                                                |
| `partitioned` | `boolean`              | `false`                                                        | Sets the [`Partitioned` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/draft-cutler-httpbis-partitioned-cookies#section-2.1). <br/>**Note:** This attribute is not yet fully standardized and may change in the future. Many clients may ignore this attribute until they understand it. See the [proposal](https://github.com/privacycg/CHIPS).                                                                                                                                                                                                            |
| `priority`    | `'low' \| 'medium' \| 'high'` | `undefined`                                             | Sets the `Priority` `Set-Cookie` attribute.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `domain`      | `string`               | `undefined`                                                    | Sets the [`Domain` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.3). By default, no domain is set. Most clients consider applying the cookie only to the current domain.                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `path`        | `string`               | `'/'`                                                          | Sets the [`Path` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/rfc6265#section-5.2.4). Nuxt writes `Path=/` unless you pass another `path`.                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `sameSite`    | `boolean \| 'lax' \| 'strict' \| 'none'` | `undefined`                                       | Sets the [`SameSite` `Set-Cookie` attribute](https://datatracker.ietf.org/doc/html/draft-ietf-httpbis-rfc6265bis-03#section-4.1.2.7). <br/>- `true` sets the `SameSite` attribute to `Strict` for strict same-site enforcement.<br/>- `false` does not set the `SameSite` attribute.<br/>- `'lax'` sets the `SameSite` attribute to `Lax` for lax same-site enforcement.<br/>- `'none'` sets the `SameSite` attribute to `None` for an explicit cross-site cookie.<br/>- `'strict'` sets the `SameSite` attribute to `Strict` for strict same-site enforcement.                                                                    |
| `$cookie` :badge[v5.0]{color="info" size="xs" class="align-middle"} | `$Cookie<any>`         | `$cookie`                                                      | Sets the [`$cookie` instance](/docs/api/utils/$cookie) that this ref uses. Its options are used as defaults for this cookie.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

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

Returns a Vue ref for the cookie value. Without `default`, the value can be `undefined`. With `readonly: true`, the ref is readonly.

| When | What Nuxt does |
|---|---|
| Client watcher runs | Writes `document.cookie`. |
| Client effect scope is disposed | Writes `document.cookie`. |
| SSR finishes | Sends `Set-Cookie`. |
| Streaming shell is about to be sent | Sends `Set-Cookie`. |
| Response headers are already sent | Drops a later write. |
| Client `expires` or a positive `maxAge` is reached | Sets the ref to `undefined` after the expiration timer has started. |

On the client, reading the ref does not start that timer. The timer starts when you assign to the ref. An external cookie update that writes the ref also starts it. If nothing assigns the ref, it can keep its value after the stated expiry time.

## Example

### Basic Usage

The example creates a cookie called `counter`, seeded with a random number when missing. The `encode` and `decode` options store the value as a number.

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
  <p>Counter: {{ counter || '-' }}</p>
  <button @click="counter = null">
    reset
  </button>
  <button @click="counter--">
    -
  </button>
  <button @click="counter++">
    +
  </button>
</template>
```

### JSON Values

Pass `serializer: 'json'` directly to `useCookie`, or:

- create a reusable composable with `createUseCookie({ serializer: 'json' })`
- create a `$cookie` instance with `$cookie.create({ serializer: 'json' })` and pass it via the `$cookie` option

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
    readonly: true,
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
  // On the client, a shallow watcher does not write this nested change immediately.
  // On the server, the nested change is written when rendering finishes.
}

function save () {
  // the actual `list` cookie will be updated
  list.value &&= [...list.value]
}
</script>

<template>
  <pre>{{ list }}</pre>
  <button @click="add">
    Add
  </button>
  <button @click="save">
    Save
  </button>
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

:badge[v5.0]{color="info" size="xs" class="align-middle"} `createUseCookie` creates your own `useCookie` composable with default options. Options passed when calling it override the defaults. If you pass a `default` option for an object or array, return a new instance on each call. The value is not cloned.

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

Use `getCookie` and `setCookie` from [`nuxt/server`](/docs/guide/going-further/server-imports) to read and set cookies in server API routes. See also [server cookies](/docs/api/server/cookies).

```ts [server/api/counter.ts]
import { defineEventHandler, getCookie, setCookie } from 'nuxt/server'

export default defineEventHandler((event) => {
  let counter = Number(getCookie(event, 'counter') || 0)
  setCookie(event, 'counter', String(++counter))
  return { counter }
})
```

:link-example{to="/docs/examples/advanced/use-cookie"}
