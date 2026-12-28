<script setup lang="ts">
const { data: manifest } = await useAsyncData('server-app-manifest', async () => {
  const { id, prerendered } = await getAppManifest()
  return { id, prerendered }
})
</script>

<template>
  <pre>{{ manifest }}</pre>
</template>
