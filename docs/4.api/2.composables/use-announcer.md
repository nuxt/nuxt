---
title: 'useAnnouncer'
description: A composable for announcing messages to screen readers.
minimalVersion: "4.4.2"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/announcer.ts
    size: xs
---

::important
This composable is available in Nuxt v4.4.2+.
::

## Usage

`useAnnouncer` announces in-page updates to screen readers. You choose the message and when to send it.

```ts
const { polite, assertive } = useAnnouncer()
```

Repeated calls share one announcer instance. Announcements reach the DOM when a live region reads `message` and `politeness`. The usual way is to add [`<NuxtAnnouncer>`](/docs/api/components/nuxt-announcer) to your app. Nuxt registers the component with `mode: 'client'`.

For automatic announcements of route changes, use [`useRouteAnnouncer`](/docs/api/composables/use-route-announcer) with [`<NuxtRouteAnnouncer>`](/docs/api/components/nuxt-route-announcer).

## Type

```ts [Signature]
import type { Ref } from 'vue'

export type AnnouncerPoliteness = 'assertive' | 'polite' | 'off'

export type NuxtAnnouncerOpts = {
  /** @default 'polite' */
  politeness?: AnnouncerPoliteness
}

export type NuxtAnnouncer = {
  message: Ref<string>
  politeness: Ref<AnnouncerPoliteness>
  set: (message: string, politeness?: AnnouncerPoliteness) => void
  polite: (message: string) => void
  assertive: (message: string) => void
  _cleanup: () => void
}

export function useAnnouncer (opts?: NuxtAnnouncerOpts): Omit<NuxtAnnouncer, '_cleanup'>
```

`NuxtAnnouncer` includes `_cleanup`. `useAnnouncer` does not return that method.

## Parameters

| Parameter | Type | Default | Description |
|---|---|---|---|
| `politeness` | `'assertive' \| 'polite' \| 'off'` | `'polite'` | Sets the shared `politeness` ref. A later call that passes `politeness` updates that ref. `off` disables the announcement. |

## Return Values

| Name | Type | Description |
|---|---|---|
| `message` | `Ref<string>` | Current message for the live region. |
| `politeness` | `Ref<'polite' \| 'assertive' \| 'off'>` | Current urgency. |
| `set` | `(message: string, politeness?: AnnouncerPoliteness) => void` | Sets the message. If you omit `politeness`, Nuxt sets it to `'polite'`. |
| `polite` | `(message: string) => void` | Sets the message with `politeness` `'polite'`. |
| `assertive` | `(message: string) => void` | Sets the message with `politeness` `'assertive'`. |

On the client, pass the same non-empty text to `set`, `polite`, or `assertive`. The call clears the live region and writes the text again after 100 ms. A live region announces only when its content changes.

## Example

```vue [app/pages/contact.vue]
<script setup lang="ts">
const { polite, assertive } = useAnnouncer()
const formData = { message: 'Hello' }

async function submitForm () {
  try {
    await $fetch('/api/contact', { method: 'POST', body: formData })
    polite('Message sent successfully')
  } catch {
    assertive('Error: Failed to send message')
  }
}
</script>
```

### Form Validation

```vue [app/components/LoginForm.vue]
<script setup lang="ts">
const { assertive } = useAnnouncer()
const email = ref('')
const password = ref('')

function validateForm () {
  const errors = []
  if (!email.value) { errors.push('Email is required') }
  if (!password.value) { errors.push('Password is required') }

  if (errors.length) {
    assertive(`Form has ${errors.length} errors: ${errors.join(', ')}`)
    return false
  }
  return true
}
</script>
```

### Loading States

```vue [app/pages/dashboard.vue]
<script setup lang="ts">
const { polite } = useAnnouncer()
const { data, status } = useFetch('/api/data')

watch(status, (newStatus) => {
  if (newStatus === 'pending') {
    polite('Loading data...')
  } else if (newStatus === 'success') {
    polite('Data loaded successfully')
  }
}, { immediate: true })
</script>
```

### Search Results

```vue [app/components/Search.vue]
<script setup lang="ts">
const { polite } = useAnnouncer()
const query = ref('')
const results = ref<string[]>([])

async function search () {
  results.value = await $fetch<string[]>('/api/search', { query: { q: query.value } })
}

watch(results, (newResults) => {
  polite(`Found ${newResults.length} results`)
})
</script>
```
