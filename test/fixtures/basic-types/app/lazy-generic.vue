<script setup lang="ts">
import type { IsEqual } from './utils/type-utils'

const gridRef = useTemplateRef('grid')
const _first = gridRef.value?.getFirst()
const _firstCheck = true satisfies IsEqual<typeof _first, { id: number } | undefined>
void _firstCheck

function onHydrated () {}
function onHydratedInvalid (_value: string) {}
function onSelect (_item: { id: number }) {}
function onSelectInvalid (_item: string) {}
</script>

<template>
  <!-- @vue-expect-error -->
  <LazyGenericGrid
    hydrate-after="invalid"
    :items="[1]"
  />
  <!-- @vue-expect-error -->
  <LazyGenericGrid
    :items="[{ id: 1 }]"
    @hydrated="onHydratedInvalid"
  />
  <!-- @vue-expect-error -->
  <LazyGenericGrid
    :items="[{ id: 1 }]"
    @select="onSelectInvalid"
  />
  <LazyGenericGrid
    ref="grid"
    hydrate-on-idle
    :hydrate-after="200"
    :items="[{ id: 1 }]"
    @hydrated="onHydrated"
    @select="onSelect"
  >
    <template #item="{ item }">
      {{ (true satisfies IsEqual<typeof item, { id: number }>) }}
      <!-- @vue-expect-error -->
      {{ item.missing }}
    </template>
  </LazyGenericGrid>
  <LazyOptionsLazyConsumer :count="1" />
</template>
