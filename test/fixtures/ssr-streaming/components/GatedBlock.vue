<template>
  <div class="block">
    gated sibling
  </div>
</template>

<script setup lang="ts">
import { waitForRelease } from '#shared/release-gate'

const gate = useRoute().query.gate?.[0]
if (import.meta.server && typeof gate === 'string') {
  await waitForRelease(gate)
}
</script>
