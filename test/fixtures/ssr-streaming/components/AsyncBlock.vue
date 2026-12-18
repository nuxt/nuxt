<template>
  <div class="block">
    {{ name }} (resolved after {{ delay }}ms)
  </div>
</template>

<script setup lang="ts">
import { waitForRelease } from '#shared/release-gate'

const { name, delay, progress, gate } = defineProps<{ name: string, delay: number, progress: number, gate?: string }>()

if (import.meta.server && gate) {
  await waitForRelease(gate)
}

await new Promise(resolve => setTimeout(resolve, import.meta.server ? delay : 0))

useHead({
  style: [{ key: 'progress', innerHTML: `.stream-progress::after{width:${progress}%}` }],
})
</script>
