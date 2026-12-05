<script setup lang="ts">
const props = defineProps<{ dedupe: 'cancel' | 'defer' }>()

const third = useFetch('/api/standalone', { key: 'shared-fetch-key', dedupe: props.dedupe })
if (import.meta.server) { await third }
</script>

<template>
  <p class="shared-fetch-third">
    {{ third.status.value }}:{{ third.data.value?.length }}:{{ third.error.value?.statusCode }}
  </p>
</template>
