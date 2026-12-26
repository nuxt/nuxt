---
title: "useCspNonce"
description: "Read the Content Security Policy nonce for the current request."
minimalVersion: "5.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/ssr.ts
    size: xs
---

## Usage

`useCspNonce` returns the Content Security Policy nonce for the current SSR request, or reads it from `<meta property="csp-nonce">` on the client.

```ts
const nonce = useCspNonce()
```

On the server, it returns `undefined` when:

- `csp` or its `nonce` option is off
- the page is prerendered
- the route is cached (`cache`, `isr`, `swr`, or a route rule with a header such as `Cache-Control: s-maxage=600`)

On the client, it returns the nonce of the page first loaded. Navigation does not change it.

If a page uses the nonce, set the header in a route rule rather than in the page. Otherwise `useCspNonce` returns a nonce on the server that is not in the policy, and `undefined` on the client. If the page is streamed, its nonce stays in the policy, where a CDN could store it.

If a CDN caches the HTML with its own setting and Nuxt sees no cache header or route rule, do not use the nonce. Set `csp.nonce: false`.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: true,
})
```

Set a cache header in a route rule, not in the page:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: true,
  routeRules: {
    '/blog': {
      headers: { 'Cache-Control': 's-maxage=600' },
    },
  },
})
```

::warning
Use shared caching only on public routes. `s-maxage` lets a shared cache store the response. A route that returns user-specific data can then be served to another user.
::

When a CDN caches HTML and Nuxt cannot see that cache, turn nonces off:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: { nonce: false },
})
```

::note
Tags registered with [`useHead`](/docs/api/composables/use-head) do not need a manual `nonce` attribute. Nuxt stamps eligible `<script>`, `<style>`, and `<link>` elements automatically.
::

## Type

```ts [Signature]
function useCspNonce (nuxtApp?: NuxtApp): string | undefined
```

## Parameters

| Parameter | Type | Default | Description |
|---|---|---|---|
| `nuxtApp` | `NuxtApp` | current Nuxt app | Optional Nuxt app instance. On the server, Nuxt reads the nonce from that instance. On the client, Nuxt reads `<meta property="csp-nonce">` and ignores this argument. |

## Return Values

Returns the nonce string, or `undefined` when CSP nonces are off, on a prerendered page, or on a cached route.

## Example

Attach the request nonce when creating a DOM `<style>` element manually:

```vue [app/components/DynamicWidget.vue]
<script setup lang="ts">
const nonce = useCspNonce()

onMounted(() => {
  const style = document.createElement('style')
  if (nonce) {
    style.setAttribute('nonce', nonce)
  }
  style.textContent = '.widget { color: green; }'
  document.head.appendChild(style)
})
</script>
```

:read-more{to="/docs/guide/best-practices/security"}
