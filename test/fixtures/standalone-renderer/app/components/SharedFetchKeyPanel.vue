<script setup lang="ts">
const props = defineProps<{ dedupe: 'cancel' | 'defer' }>()

const first = useFetch('/api/standalone', { key: 'shared-fetch-key', dedupe: props.dedupe })
const second = useFetch('/api/standalone', { key: 'shared-fetch-key', dedupe: props.dedupe })
if (import.meta.server) { await first }
</script>

<template>
  <div>
    <p class="shared-fetch-first">
      {{ first.status.value }}:{{ first.data.value?.length }}:{{ first.error.value?.statusCode }}
    </p>
    <p class="shared-fetch-second">
      {{ second.status.value }}:{{ second.data.value?.length }}:{{ second.error.value?.statusCode }}
    </p>
    <SharedFetchKeyChild :dedupe="dedupe" />
  </div>
</template>
