<template>
  <h1>Slotted item {{ data }}</h1>
</template>

<script setup lang="ts">
const route = useRoute()
const { data, error } = await useFetch(() => `/api/item/${route.params.id}`, { key: `slotted-item-${route.params.id}` })
if (error.value?.status === 404) {
  throw createError({ status: 404, statusText: 'Slotted item not found', fatal: true })
}
</script>
