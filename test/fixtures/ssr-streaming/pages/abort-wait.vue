<template>
  <div>released</div>
</template>

<script setup lang="ts">
import { waitForRelease } from '#shared/release-gate'

if (import.meta.server) {
  await waitForRelease(String(useRoute().query.id))
}
</script>
