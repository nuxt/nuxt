---
title: "onPrehydrate"
description: "Use onPrehydrate to run a callback on the client immediately before Nuxt hydrates the page."
minimalVersion: "3.12"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/ssr.ts
    size: xs
---

`onPrehydrate` runs a callback on the client immediately before Nuxt hydrates the page.

::note
This is an advanced utility. Use it with care. For example, [`nuxt-time`](https://github.com/danielroe/nuxt-time/pull/251) and [`@nuxtjs/color-mode`](https://github.com/nuxt-modules/color-mode/blob/main/src/script.js) manipulate the DOM to avoid hydration mismatches.
::

## Usage

Call `onPrehydrate` in a Vue component setup function (for example, in `<script setup>`) or in a plugin. The call runs on the server and is removed from the client build. Nuxt serializes the callback and inlines it into the HTML, so it runs in the **browser** immediately before hydration. The callback can access browser globals like `window` and the DOM.

## Type

```ts [Signature]
export function onPrehydrate (callback: (el: HTMLElement) => void): string | undefined
```

## Parameters

| Parameter | Type | Required | Description |
| ---- | --- | --- | --- |
| `callback` | `(el: HTMLElement) => void` | Yes | A function that runs before Nuxt hydrates. Nuxt stringifies it and inlines it in the HTML. It must not have external dependencies or reference variables outside the callback. It runs before the Nuxt runtime initializes, so it must not rely on Nuxt or Vue context. |

## Return Values

- Returns a string (the `data-prehydrate-id` attribute value) on the server when called in a component setup function and the callback accepts an `el` parameter. Use this ID to set or access the `data-prehydrate-id` attribute for advanced use cases.
- Returns `undefined` in all other cases (on the client, when the callback takes no arguments, or when called outside a component setup function such as in a plugin).

## Example

```vue twoslash [app/app.vue]
<script setup lang="ts">
declare const window: Window
// ---cut---
onPrehydrate(() => {
  // Runs in the browser, right before Nuxt hydrates
  console.log(window)
})

// Access the root element
onPrehydrate((el) => {
  console.log(el.outerHTML)
  // <div data-v-inspector="app.vue:15:3" data-prehydrate-id=":b3qlvSiBeH:"> Hi there </div>
})

// Advanced: access/set `data-prehydrate-id` yourself
const prehydrateId = onPrehydrate((el) => {})
</script>

<template>
  <div>
    Hi there
  </div>
</template>
```

At build time, Nuxt stringifies and minifies the callback, then inlines it as a `<script>` tag in the server-rendered HTML, just before the closing `</body>` tag. For the example above, the rendered HTML includes something like:

```html
<div data-prehydrate-id=":b3qlvSiBeH:"> Hi there </div>
<script>(()=>{console.log(window)})()</script>
<script>document.querySelectorAll('[data-prehydrate-id*=":b3qlvSiBeH:"]').forEach(el=>{console.log(el.outerHTML)})</script>
```

When the callback accepts an `el` parameter, the component's root element is tagged with a `data-prehydrate-id` attribute so the inlined script can find it.

You can also call `onPrehydrate` in a plugin (without an `el` parameter, since there is no component root element):

```ts [app/plugins/prehydrate.ts]
export default defineNuxtPlugin(() => {
  onPrehydrate(() => {
    console.log(window)
  })
})
```

::read-more{to="/docs/api/composables/use-hydration"}
Read more about passing state through the hydration cycle with `useHydration`.
::

::read-more{to="/docs/guide/best-practices/hydration"}
Read more about the causes of hydration mismatches and how to fix them.
::

::read-more{to="/docs/guide/concepts/nuxt-lifecycle"}
Read more about the Nuxt server and client lifecycle.
::
