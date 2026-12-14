<script setup lang="ts">
import type { IsEqual } from './utils/type-utils'
</script>

<template>
  <!-- @vue-expect-error -->
  <LazyGenericGrid
    hydrate-after="invalid"
    :items="[1]"
  />
  <LazyGenericGrid
    :hydrate-after="200"
    :items="[{ id: 1 }]"
  >
    <template #item="{ item }">
      {{ (true satisfies IsEqual<typeof item, { id: number }>) }}
      <!-- @vue-expect-error -->
      {{ item.missing }}
    </template>
  </LazyGenericGrid>
</template>
