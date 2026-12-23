---
title: "useCspNonce"
description: "Use useCspNonce to read the Content Security Policy nonce for the current request."
minimalVersion: "5.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/ssr.ts
    size: xs
---

`useCspNonce` returns the cryptographic Content Security Policy nonce generated for the current SSR request, or reads it from `<meta property="csp-nonce">` on the client.

```ts
const nonce = useCspNonce()
```

On the server, it returns `undefined` when [`csp`](/docs/api/nuxt-config#csp) or its `nonce` option is off, on prerendered pages, and on cached routes (`cache`, `isr`, `swr`, or a route rule with a header such as `Cache-Control: s-maxage=600`). On the client, it returns the nonce of the page that was first loaded, which does not change when navigating.

If a page uses the nonce, set such a header in a route rule rather than in the page. Otherwise `useCspNonce` returns a nonce on the server that is not in the policy, and `undefined` on the client. If the page is streamed, its nonce stays in the policy, where a CDN could store it.

::note
Tags registered with [`useHead`](/docs/api/composables/use-head) do not need a manual `nonce` attribute. Nuxt stamps eligible `<script>`, `<style>`, and `<link>` elements automatically.
::

## Type

```ts
function useCspNonce (nuxtApp?: NuxtApp): string | undefined
```

## Example

Attach the request nonce when creating a DOM `<script>` or `<style>` element manually:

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
