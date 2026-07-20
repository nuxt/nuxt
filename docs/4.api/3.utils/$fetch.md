---
title: "$fetch"
description: $fetch is the HTTP request helper of the Vue app, with JSON handling, retries, interceptors and typed server routes.
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/core/templates.ts
    size: xs
---

`$fetch` makes HTTP requests from your Vue app. It is auto-imported in app code and is built on [ofetch](https://github.com/unjs/ofetch).

Compared to the native `fetch`, `$fetch` serializes JSON request bodies, parses the response body, throws on `4xx` and `5xx` responses, and retries failed requests.

::tip{icon="i-lucide-rocket"}
During server-side rendering, calling `$fetch` to fetch your internal [API routes](/docs/directory-structure/server/api) will directly call the relevant function (emulating the request), **saving an additional API call**.
::

::note{color="blue" icon="i-lucide-info"}
Using `$fetch` in components without wrapping it with [`useAsyncData`](/docs/api/composables/use-async-data) causes fetching the data twice: initially on the server, then again on the client-side during hydration, because `$fetch` does not transfer state from the server to the client. Thus, the fetch will be executed on both sides because the client has to get the data again.
::

::note
`$fetch` is not part of `nuxt/server`. In server routes, call another route of your app with [`serverFetch`](/docs/api/server/fetch), and other URLs with the native `fetch`.
::

## Usage

We recommend using [`useFetch`](/docs/api/composables/use-fetch) or [`useAsyncData`](/docs/api/composables/use-async-data) + `$fetch` to prevent double data fetching when fetching the component data.

```vue [app/app.vue]
<script setup lang="ts">
// During SSR data is fetched twice, once on the server and once on the client.
const dataTwice = await $fetch('/api/item')

// During SSR data is fetched only on the server side and transferred to the client.
const { data } = await useAsyncData('item', () => $fetch('/api/item'))

// You can also useFetch as shortcut of useAsyncData + $fetch
const { data } = await useFetch('/api/item')
</script>
```

:read-more{to="/docs/getting-started/data-fetching"}

You can use `$fetch` in any methods that are executed only on client-side.

```vue [app/pages/contact.vue]
<script setup lang="ts">
async function contactForm () {
  await $fetch('/api/contact', {
    method: 'POST',
    body: { hello: 'world' },
  })
}
</script>

<template>
  <button @click="contactForm">
    Contact
  </button>
</template>
```

::tip
`$fetch` is the preferred way to make HTTP calls in Nuxt instead of [@nuxt/http](https://github.com/nuxt/http) and [@nuxtjs/axios](https://github.com/nuxt-community/axios-module) that are made for Nuxt 2.
::

::note
If you use `$fetch` to call an (external) HTTPS URL with a self-signed certificate in development, you will need to set `NODE_TLS_REJECT_UNAUTHORIZED=0` in your environment.
::

## Type

```ts
function $fetch<T> (request: string | Request, options?: FetchOptions): Promise<T>
```

## Options

`$fetch` accepts every option of the native [`fetch`](https://developer.mozilla.org/en-US/docs/Web/API/RequestInit), such as `signal`, `cache` or `credentials`, plus the following:

| Option              | Type                                                         | Default                                          | Description                                                                                                                                                                              |
| ------------------- | ------------------------------------------------------------ | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `method`            | `string`                                                     | `'GET'`                                          | HTTP method. Uppercased before the request is sent. For a route of your app, it is checked against the methods the route handles.                                                         |
| `query`             | `Record<string, any>`                                        | -                                                | Query parameters added to the URL. A single value replaces the same key already in the URL, an array adds one entry per item and keeps the entries already there, and `undefined` removes the key. Objects are JSON-encoded. |
| `body`              | `BodyInit \| Record<string, any> \| any[]`                   | -                                                | Request body. See [Request Body](#request-body).                                                                                                                                         |
| `headers`           | `Record<string, string> \| [string, string][] \| Headers`    | -                                                | Request headers.                                                                                                                                                                         |
| `baseURL`           | `string`                                                     | -                                                | Prefix for a request path. Without it, Nuxt prefixes relative paths with `app.baseURL`. See [Base URL](#base-url).                                                                                                                                   |
| `retry`             | `number \| false`                                            | `1`, or `0` for `POST`, `PUT`, `PATCH`, `DELETE` | How many times to retry a failed request. See [Retries](#retries).                                                                                                                       |
| `retryDelay`        | `number \| (context) => number`                              | `0`                                              | Delay in milliseconds before each retry.                                                                                                                                                 |
| `retryStatusCodes`  | `number[]`                                                   | `[408, 409, 425, 429, 500, 502, 503, 504]`       | Response statuses that trigger a retry.                                                                                                                                                  |
| `timeout`           | `number`                                                     | -                                                | Milliseconds before the request is aborted. Combined with `signal` if you pass both.                                                                                                    |
| `responseType`      | `'json' \| 'text' \| 'blob' \| 'arrayBuffer' \| 'stream'`    | detected                                         | How to read the response body. See [Response Body](#response-body).                                                                                                                      |
| `parseResponse`     | `(text: string) => any`                                      | `JSON.parse`                                     | Parses the response text instead of `JSON.parse`. When set, the body is always read as text and passed to this function, unless it is empty.                                                                 |
| `ignoreResponseError` | `boolean`                                                  | `false`                                          | Resolve with the parsed body instead of throwing on a `4xx` or `5xx` response.                                                                                                           |
| `onRequest`         | `(context) => void \| Promise<void>`                         | -                                                | Called before the request is sent. See [Interceptors](#interceptors).                                                                                                                    |
| `onRequestError`    | `(context) => void \| Promise<void>`                         | -                                                | Called when the request fails without a response.                                                                                                                                       |
| `onResponse`        | `(context) => void \| Promise<void>`                         | -                                                | Called after every response, once its body has been parsed.                                                                                                                              |
| `onResponseError`   | `(context) => void \| Promise<void>`                         | -                                                | Called after `onResponse` when the response status is `4xx` or `5xx`, unless `ignoreResponseError` is set.                                                                                                                 |

The `params` option is not part of the types. Use `query` instead.

### Request Body

For `POST`, `PUT`, `PATCH` and `DELETE` requests, a plain object, an array or an object with a `toJSON()` method is serialized with `JSON.stringify`. `$fetch` then sets the `content-type` and `accept` headers to `application/json`, unless you have set them yourself. If you set `content-type` to `application/x-www-form-urlencoded`, an object is encoded as form fields instead. The method is read from the `method` option, so when you pass a `Request` object, also pass `method` for the body to be serialized.

Anything else, such as `FormData`, `URLSearchParams`, a `Blob`, an `ArrayBuffer` or a string, is sent unchanged. A string body still gets the JSON `content-type` and `accept` headers unless you set them, so pass `headers: { 'content-type': 'text/plain' }` to send plain text.

```ts [app/utils/upload.ts]
export async function upload (file: File) {
  const form = new FormData()
  form.append('file', file)

  return await $fetch('/api/upload', {
    method: 'POST',
    body: form,
  })
}
```

### Response Body

Unless you set `responseType`, the body is read according to the `content-type` of the response:

| `content-type`                                                   | Resolves to                           |
| ---------------------------------------------------------------- | ------------------------------------- |
| `application/json`, `application/*+json`, or no `content-type`   | Parsed JSON, or `undefined` if empty  |
| `text/event-stream`                                              | A `ReadableStream`                    |
| `text/*`, or exactly `application/xml`, `application/xhtml`, `application/html` or `image/svg` | A string |
| Anything else                                                    | A `Blob`                              |

Responses to `HEAD` requests and responses with a `204`, `205` or `304` status have no body to read.

When you set `responseType` to anything other than `'json'`, name the result type yourself:

```ts [app/utils/download.ts]
export async function download (id: string) {
  return await $fetch<Blob>(`/api/files/${id}`, { responseType: 'blob' })
}
```

### Base URL

`baseURL` is prepended to a string request, unless the request already starts with it.

When you don't pass `baseURL`, `$fetch` prefixes a relative path with your app's [`app.baseURL`](/docs/api/nuxt-config#baseurl), so `$fetch('/api/hello')` reaches your server route when the app is served from a sub-path. Absolute URLs and paths that already start with `app.baseURL` are left as they are. Passing `baseURL` turns this off for that call. The `app.baseURL` prefix is added when the request is sent, so `options.baseURL` stays `undefined` in interceptors.

### Retries

A request is retried when the response status is in `retryStatusCodes`. A request that fails without a response (a network error or a `timeout`) counts as status `500`, so it is only retried while `500` is in `retryStatusCodes`. A request aborted through `signal` is not retried, as long as no `timeout` is set.

By default, `GET` and other methods without a payload are retried once. `POST`, `PUT`, `PATCH` and `DELETE` are not retried, so a request with side effects is not sent twice. The default is based on the `method` option only, so when you pass a `Request` object, also pass `method` or `retry`. Set `retry` to opt in or out. Only opt in for a request that is safe to send twice, such as a `PUT` that sets a value:

```ts [app/utils/cart.ts]
export async function setQuantity (itemId: string, quantity: number) {
  return await $fetch(`/api/cart/${itemId}`, {
    method: 'PUT',
    body: { quantity },
    retry: 3,
    retryDelay: 500,
    retryStatusCodes: [503],
  })
}
```

Each retry runs the full request again, including the interceptors, starting from the URL of the previous attempt. An array that `onRequest` adds to `query` therefore gets its entries added again on each retry, so set single values there. Retries reuse the `signal` of the first attempt, so once a request has timed out or been aborted, the remaining retries fail immediately.

### Interceptors

The `onRequest`, `onRequestError`, `onResponse` and `onResponseError` options each take a function, or an array of functions that run in order. Each one receives a context object and can be `async`, in which case `$fetch` waits for it.

| Property   | Description                                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `request`  | The request passed to `$fetch`.                                                                                                                                               |
| `options`  | The resolved options. `options.headers` is always a `Headers` object. Changes made in `onRequest` apply to the request being sent. Changes to `query` and `baseURL` only apply when the request is a string, not a `Request` object.         |
| `response` | The `Response`, with the parsed body on `response._data`. Set in `onResponse` and `onResponseError`.                                                                          |
| `error`    | The error the request failed with. Set in `onRequestError`.                                                                                                                  |

```ts [app/utils/api.ts]
export const api = $fetch.create({
  baseURL: 'https://api.example.com',
  onRequest ({ options }) {
    options.headers.set('x-request-id', crypto.randomUUID())
    options.query = { ...options.query, locale: 'en' }
  },
  onRequestError ({ request, error }) {
    console.error('Request failed', request, error)
  },
  onResponse ({ response }) {
    console.log('Received', response.status, response._data)
  },
  onResponseError ({ request, response }) {
    console.warn(`${request} responded with ${response.status}`)
  },
})
```

When an interceptor throws, the request rejects with that error.

## Handling Errors

`$fetch` rejects with a `FetchError` when the request fails without a response, or when the response status is `4xx` or `5xx` (unless `ignoreResponseError` is set). The error is thrown after any retries have run.

If the response body cannot be parsed, such as invalid JSON with a JSON `content-type`, `$fetch` rejects with the parsing error (for example a `SyntaxError`) instead. That error is not retried, and `onResponse` and `onResponseError` are not called.

| Property                      | Description                                                                         |
| ----------------------------- | ----------------------------------------------------------------------------------- |
| `message`                     | Method, URL and status, such as `[GET] "/api/todos/1": 404 Not Found`.               |
| `status` / `statusCode`       | The response status, if there was a response.                                       |
| `statusText` / `statusMessage` | The response status text, if there was a response.                                 |
| `data`                        | The parsed response body, such as the JSON body of an [error thrown by a server route](/docs/api/server/errors). |
| `request`, `options`, `response` | The request, resolved options and `Response`, as in the interceptor context.     |
| `cause`                       | The underlying error, when the request failed without a response.                   |

```vue [app/pages/todo.vue]
<script setup lang="ts">
async function remove (id: number) {
  try {
    await $fetch(`/api/todos/${id}`, { method: 'DELETE' })
  } catch (error: any) {
    if (error.status === 404) {
      return
    }
    throw error
  }
}
</script>
```

## `$fetch.raw`

`$fetch.raw` takes the same arguments as `$fetch` but resolves to the `Response` itself, with the parsed body on `response._data`. Use it to read response headers or the status.

```ts [app/utils/list-todos.ts]
export async function listTodos () {
  const response = await $fetch.raw('/api/todos')

  return {
    todos: response._data,
    total: Number(response.headers.get('x-total-count')),
  }
}
```

## `$fetch.create`

`$fetch.create(defaults)` returns a new `$fetch` with default options. Headers and query parameters from a call are merged over the defaults, key by key. Any other option set on a call, including an interceptor, replaces the default.

An instance created from `$fetch` keeps the typing of your server routes, resolved against its `baseURL`. A `baseURL` set here also turns off the [`app.baseURL` prefix](#base-url) for every call, so include your app's base path in it if the app is served from a sub-path.

```ts [app/plugins/api.ts]
export default defineNuxtPlugin(() => {
  return {
    provide: {
      api: $fetch.create({
        headers: { 'x-client': 'app' },
        timeout: 10_000,
      }),
    },
  }
})
```

Then call `useNuxtApp().$api('/api/todos')` wherever you need it.

::read-more{to="/docs/guide/recipes/custom-usefetch"}
Read more about creating a custom fetcher for an external API.
::

## Typed Requests

`$fetch` is typed from the routes your server serves, so a response is typed by the handler that
answers it, and a body, query or headers the handler validates are enforced on the call. A path
built at runtime, an absolute URL or a `Request` object resolves to `unknown`; naming the response
type (`$fetch<Todo[]>(url)`) overrides whatever Nuxt resolved.

::read-more{to="/docs/getting-started/data-fetching#typed-routes"}
Read more about typed routes, including how to declare a route Nuxt cannot see and how to reject a
path no route answers.
::

## Passing Headers and Cookies

When we call `$fetch` in the browser, user headers like `cookie` will be directly sent to the API.

During SSR, `$fetch` does not include the user's browser cookies, and it does not pass cookies from the fetch response back to the client. That limits credential leakage and authentication misuse. To reduce **Server-Side Request Forgery (SSRF)** risk, validate or allow-list request destinations instead of treating missing cookies as an SSRF control.

::code-group

```vue [app/pages/index.vue]
<script setup lang="ts">
// This will NOT forward headers or cookies during SSR
const { data } = await useAsyncData(() => $fetch('/api/cookies'))
</script>
```

```ts [server/api/cookies.ts]
import { defineHandler, getCookie } from 'nuxt/server'

export default defineHandler((event) => {
  const foo = getCookie(event, 'foo')
  // ... Do something with the cookie
})
```
::

If you need to forward headers and cookies on the server, you must manually pass them:

```vue [app/pages/index.vue]
<script setup lang="ts">
// This will forward the user's headers and cookies to `/api/cookies`
const requestFetch = useRequestFetch()
const { data } = await useAsyncData(() => requestFetch('/api/cookies'))
</script>
```

However, when calling `useFetch` with a relative URL on the server, Nuxt will use [`useRequestFetch`](/docs/api/composables/use-request-fetch) to proxy headers and cookies (with the exception of headers not meant to be forwarded, like `host`).
