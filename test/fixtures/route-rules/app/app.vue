<script setup lang="ts">
const route = useRoute()
const { data } = await useAsyncData('rendered', () => Promise.resolve({ name: route.name, params: route.params }))
</script>

<template>
  <pre id="rendered">{{ JSON.stringify(data) }}</pre>
  <NuxtPage />
</template>
