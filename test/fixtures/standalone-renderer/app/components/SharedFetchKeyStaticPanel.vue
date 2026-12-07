<script setup lang="ts">
const nuxtApp = useNuxtApp()
nuxtApp.static.data['shared-fetch-key-static'] = { hits: 0, data: 99 }

const first = useFetch('/api/standalone', { key: 'shared-fetch-key-static' })
delete nuxtApp.static.data['shared-fetch-key-static']
const second = useFetch('/api/standalone', { key: 'shared-fetch-key-static' })
if (import.meta.server) { await second }
</script>

<template>
  <div>
    <p class="shared-static-first">
      {{ first.status.value }}:{{ first.data.value?.hits }}:{{ first.data.value?.data }}
    </p>
    <p class="shared-static-second">
      {{ second.status.value }}:{{ second.data.value?.hits }}:{{ second.data.value?.data }}
    </p>
  </div>
</template>
