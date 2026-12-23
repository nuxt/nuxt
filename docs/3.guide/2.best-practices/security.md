---
navigation.title: 'Security'
title: Security and Content Security Policy
description: Enable built-in Content Security Policy (CSP), per-request nonces, Subresource Integrity (SRI), and SSG CSP in Nuxt.
---

Nuxt includes built-in Content Security Policy (CSP), Subresource Integrity (SRI), and static-site `<meta>` CSP support. It is opt-in (`csp: false` by default), and apps that leave it disabled ship no CSP runtime code.

## Enabling CSP

Enable the strict preset in `nuxt.config.ts`:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: true,
})
```

With `csp: true`, Nuxt applies the `'strict'` preset:

- `default-src 'self'`
- `base-uri 'none'`
- `object-src 'none'`
- `frame-ancestors 'none'`
- `script-src 'strict-dynamic'`
- `style-src 'self'`
- `style-src-attr 'unsafe-inline'`
- `img-src 'self' data:`
- `font-src 'self' data:`

For uncached SSR responses (including streaming SSR), Nuxt generates a fresh cryptographic 128-bit nonce per request, injects `'nonce-<value>'` into eligible script and style directives, and stamps the `nonce` attribute at the source through Unhead and Nuxt's renderer tags. Rendered `html.body` markup is never rewritten with regexes, so untrusted inline scripts injected into body HTML do not receive a nonce and are blocked by the browser.

In production builds (`nuxt build` and `nuxt generate`), Nuxt computes build-time Subresource Integrity (`sha384-...`) digests for emitted client JavaScript and CSS assets and attaches `integrity` and `crossorigin` attributes automatically.

## Customising Directives

Override individual directives under `csp.directives`. Each configured key replaces the corresponding preset directive, and setting a directive to `false` removes it:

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

To author every directive from scratch without preset defaults, set `preset: 'none'`:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: {
    preset: 'none',
    directives: {
      'default-src': ['\'self\''],
      'script-src': ['\'self\''],
      'style-src': ['\'self\''],
    },
  },
})
```

::note
`upgrade-insecure-requests` is omitted automatically on local HTTP `nuxt dev` servers so development over `http://localhost` continues to load assets without HTTPS errors.
::

## Reading the Nonce in Application Code

Use [`useCspNonce()`](/docs/api/composables/use-csp-nonce) to access the current request's nonce when integrating third-party scripts or styles:

```vue [app/pages/index.vue]
<script setup lang="ts">
const nonce = useCspNonce()
</script>
```

On the server, `useCspNonce()` returns the per-request nonce for uncached SSR renders (or `undefined` when nonces are disabled, on prerendered routes, or on cached routes). On the client, it reads the nonce from `<meta property="csp-nonce">`.

Tags registered with `useHead()` do not need a manual `nonce` attribute: Nuxt stamps valid `<script>`, `<style>`, and `<link>` elements automatically.

## Static Generation (SSG) and Cached Routes

Prerendered pages (`nuxt generate` or `routeRules: { '/page': { prerender: true } }`) cannot use per-request nonces. Instead, Nuxt computes hashes for executable inline `<script>` tags (including `importmap` and `speculationrules`, while skipping non-executable JSON blocks such as `__NUXT_DATA__` and `application/ld+json`), inline `<style>` tags, and external client asset SRI digests, and emits a `<meta http-equiv="Content-Security-Policy">` tag immediately after `<meta charset>`. Directives that are invalid in `<meta>` (`frame-ancestors`, `report-uri`, and `sandbox`) are stripped at build time.

Cached SSR routes (`cache`, `isr`, or `swr` route rules) never bake a static reusable nonce into cached HTML. Nuxt automatically switches cached routes to hash-based CSP headers.

## Report-Only Mode

Test a policy before enforcing it by setting `reportOnly: true`:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: {
    reportOnly: true,
    directives: {
      'report-uri': '/api/csp-report',
    },
  },
})
```

In report-only mode, SSR responses emit `Content-Security-Policy-Report-Only`. Because browsers do not support report-only policies in `<meta>` tags, Nuxt does not emit an enforcing `<meta http-equiv="Content-Security-Policy">` tag on prerendered pages when `reportOnly: true`.

You can also configure `csp.reporting` to emit the CSP3 `Reporting-Endpoints` header alongside `report-to`:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: {
    reporting: {
      'csp-endpoint': 'https://reports.example.com/csp',
    },
  },
})
```

When `csp.reporting` defines a single endpoint and `directives['report-to']` is not set, Nuxt adds `report-to` automatically.

## Module Integration

Nuxt modules can register origins they require at build time with [`addCspSources()`](/docs/api/kit/csp) from `@nuxt/kit`:

```ts
import { addCspSources, defineNuxtModule } from '@nuxt/kit'

export default defineNuxtModule({
  setup () {
    addCspSources({
      'img-src': ['https://images.example.com'],
      'font-src': ['https://fonts.gstatic.com'],
    })
  },
})
```

Sources are appended at build time only when CSP is enabled and never widen directives explicitly set to `false` or `'none'` in user config.

Modules can also register extra SRI digests (for example, static files in `public/`) through the `csp:sriHashes` build hook. Renderer plugins registered with `addRendererPlugin()` can import `getCspNonce(event)` and `getPrerenderCspHeaders(event)` from `nuxt/server` to read the request nonce or the full prerendered HTTP policy inside `render:html` (on both buffered and streamed renders).

::warning
Hashes are computed before `render:html` runs. On pages that use hashes (prerendered and cached routes, or with `nonce: false`), browsers block an inline script added in that hook. Add it with [`useHead`](/docs/api/composables/use-head) instead, for example in a Nuxt plugin.
::

## Per-Route Overrides

Override or disable CSP for specific routes with `routeRules`:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  csp: true,
  routeRules: {
    '/embed/**': {
      csp: {
        directives: {
          'frame-ancestors': ['\'self\'', 'https://partner.example.com'],
        },
      },
    },
    '/legacy/**': {
      csp: false,
    },
  },
})
```

If a route rule or server middleware already sets the target CSP header explicitly, Nuxt preserves the existing header.

::note
With `@nuxt/vite-server` and `ssr: false`, every route shares one static `index.html`, so only the global `csp` options apply, in development as well as in production. Browsers enforce the `<meta>` policy together with any CSP header, so headers set by your host can only make it stricter. To allow more on specific routes, set `csp.ssgMeta` to `false` and send the full policy for every route from your host.
::
