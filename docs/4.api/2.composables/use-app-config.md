---
title: 'useAppConfig'
description: 'Access the app config defined in the project.'
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/config.ts
    size: xs
---

## Usage

Use `useAppConfig` in the Vue app to read the current app config.

```ts
const appConfig = useAppConfig()

console.log(appConfig)
```

In a server route, import the server `useAppConfig` from `nuxt/server`. That function takes an optional event and returns `SharedAppConfig`. See [`useAppConfig` in server code](/docs/api/server/config).

To change values at runtime, use [`updateAppConfig`](/docs/api/utils/update-app-config).

## Type

```ts [Signature]
import type { AppConfig } from 'nuxt/schema'

export function useAppConfig (): AppConfig
```

## Parameters

In the Vue app, `useAppConfig` takes no parameters.

## Return Values

Returns the current `AppConfig` object.

On the server, `useAppConfig()` returns a clone of the app config. On the client, it returns a `reactive` object.

## Example

```vue [app/app.vue]
<script setup lang="ts">
const appConfig = useAppConfig()
</script>

<template>
  <p>{{ appConfig.foo }}</p>
</template>
```

:read-more{to="/docs/directory-structure/app/app-config"}
