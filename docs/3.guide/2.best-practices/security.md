---
navigation.title: 'Security'
title: Security and Content Security Policy
description: Send a strict Content Security Policy (CSP) with your Nuxt app, using nonces and hashes.
---

A [Content Security Policy](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/CSP) tells browsers which scripts, styles and other resources a page may load. Nuxt can send one that only allows the inline scripts and styles it renders itself, so that markup injected into a page cannot run code.

## Enabling CSP

CSP is off by default. Turn it on in `nuxt.config.ts`:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: true,
})
```

Nuxt then sends a policy with these directives:

- `default-src 'self'`
- `base-uri 'none'`
- `object-src 'none'`
- `frame-ancestors 'none'`
- `script-src 'strict-dynamic'`
- `style-src 'self'`
- `style-src-attr 'unsafe-inline'`
- `img-src 'self' data:`
- `font-src 'self' data:`

If you set [`app.cdnURL`](/docs/api/nuxt-config#cdnurl) when building, its origin is allowed too. An origin that is only set at runtime with `NUXT_APP_CDN_URL` has to be added to `directives`.

## Nonces and Hashes

How inline scripts and styles are allowed depends on how the page is served:

| Page | Allowed by | Sent as |
| --- | --- | --- |
| Rendered for each request, including with streaming | A new nonce for each request | Header |
| Cached (`cache`, `swr` or `isr` route rules, or a header such as `Cache-Control: s-maxage=600`) | Hashes | Header |
| Prerendered, or a static SPA built with `@nuxt/vite-server` | Hashes | `<meta>` tag |

Tags you add with [`useHead`](/docs/api/composables/use-head) are included automatically. Scripts in the rendered `<body>` are not, so an injected `<script>` is blocked.

On pages that use hashes:

- `'strict-dynamic'` is replaced with `'self'`, as browsers do not extend its trust to the static imports of a module. Add the origins of third-party scripts to `script-src`. Fallbacks for older browsers that allow any script, such as `https:`, are left out.
- Inline scripts added after navigating in the browser are blocked. Load them with `src` instead.
- Inline scripts and styles added in a `render:html` hook are blocked on server-rendered pages, as the hook runs after the hashes are computed. Add them with `useHead` instead, or from a module with [`setGlobalHead`](/docs/api/kit/head#setglobalhead). In a static SPA built with `@nuxt/vite-server`, they are included in the hashes.
- Inline styles added after navigating are applied as constructed stylesheets, which do not support `@import`. They always apply after stylesheets loaded with a `<link>`, even one that follows them in the head. This does not happen if `style-src-elem`, or `style-src` when that is not set, is `'none'` or allows `'unsafe-inline'`. It does not happen with `reportOnly` either, which reports these styles instead. Styles applied this way include those of remote islands, which you can deny by setting that directive to `'none'` in `csp.directives`, but not with a header alone.
- `frame-ancestors`, `report-uri` and `sandbox` are left out of a `<meta>` tag, which does not support them. Set those as a header on your host.

::warning
Nuxt cannot detect a CDN that caches HTML because of its own configuration, or a caching header that is set after the page has rendered or by a streamed page. Set `csp.nonce` to `false` in those cases, so that a nonce is never reused.
::

## Changing Directives

Each key in `csp.directives` replaces the default for that directive. Pass a list of sources, `true` for a directive without a value, or `false` to remove it:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: {
    directives: {
      'img-src': ['\'self\'', 'data:', 'https://images.example.com'],
      'connect-src': ['\'self\'', 'https://api.example.com'],
      'upgrade-insecure-requests': true,
    },
  },
})
```

`upgrade-insecure-requests` is left out in development unless the dev server uses HTTPS.

## Changing the Policy of a Route

To replace the policy of a route, set the header with a route rule:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: true,
  routeRules: {
    '/embed/**': {
      headers: { 'content-security-policy': 'frame-ancestors https://partner.example.com' },
    },
  },
})
```

To change part of the policy and keep its nonce or hashes, edit the header in a `render:html` hook. Register the hook from a module with [`addRendererPlugin`](/docs/api/kit/server#addrendererplugin):

```ts [modules/embed/runtime/renderer.ts]
import type { RendererPlugin } from 'nuxt/server'

export default (({ hooks }) => {
  hooks.hook('render:html', (_html, { event }) => {
    const policy = event.res.headers.get('content-security-policy')
    if (policy && event.url.pathname.startsWith('/embed/')) {
      event.res.headers.set('content-security-policy', policy.replace('frame-ancestors \'none\'', 'frame-ancestors https://partner.example.com'))
    }
  })
}) satisfies RendererPlugin
```

::note
Neither changes the `<meta>` tag of a prerendered page. Browsers enforce it together with any header, so a header can only make the policy of that page stricter.
::

## Testing a Policy

Set `reportOnly` to report violations without blocking anything:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: {
    reportOnly: true,
    directives: {
      'report-uri': ['/api/csp-report'],
    },
  },
})
```

Browsers do not support this mode in a `<meta>` tag, so prerendered pages have no policy while it is on.

To use `report-to`, name an endpoint in the directive and define it with a `reporting-endpoints` header:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: {
    directives: {
      'report-to': ['csp'],
    },
  },
  routeRules: {
    '/**': { headers: { 'reporting-endpoints': 'csp="https://reports.example.com/csp"' } },
  },
})
```

## Reading the Nonce

Use [`useCspNonce`](/docs/api/composables/use-csp-nonce) to give the nonce to a third-party library that creates its own tags:

```vue [app/pages/index.vue]
<script setup lang="ts">
const nonce = useCspNonce()
</script>
```

It is `undefined` on pages that use hashes.

## Adding Sources From a Module

A module can add the origins it needs to the resolved options:

```ts [modules/images.ts]
import { defineNuxtModule } from '@nuxt/kit'

export default defineNuxtModule({
  setup (_options, nuxt) {
    const sources = nuxt.options.csp && nuxt.options.csp.directives['img-src']
    if (Array.isArray(sources) && !sources.includes('\'none\'')) {
      sources.push('https://images.example.com')
    }
  },
})
```
