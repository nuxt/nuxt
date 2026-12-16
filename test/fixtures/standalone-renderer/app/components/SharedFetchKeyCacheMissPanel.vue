<script setup lang="ts">
const cache: Record<string, { hits: number, data: number } | undefined> = { 'shared-fetch-key-cache': { hits: 0, data: 99 } }
const getCachedData = (key: string) => cache[key]

const first = useFetch('/api/standalone', { key: 'shared-fetch-key-cache', getCachedData })
cache['shared-fetch-key-cache'] = undefined
const second = useFetch('/api/standalone', { key: 'shared-fetch-key-cache', getCachedData })
if (import.meta.server) { await second }
</script>

<template>
  <div>
    <p class="shared-cache-first">
      {{ first.status.value }}:{{ first.data.value?.hits }}:{{ first.data.value?.data }}
    </p>
    <p class="shared-cache-second">
      {{ second.status.value }}:{{ second.data.value?.hits }}:{{ second.data.value?.data }}
    </p>
  </div>
</template>
