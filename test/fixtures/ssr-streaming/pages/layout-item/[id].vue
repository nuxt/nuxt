<template>
  <h1>Layout item {{ data }}</h1>
</template>

<script setup lang="ts">
definePageMeta({ layout: 'slow' })

const route = useRoute()
const { data, error } = await useFetch(() => `/api/item/${route.params.id}`, { key: `layout-item-${route.params.id}` })
if (error.value?.status === 404) {
  throw createError({ status: 404, statusText: 'Layout item not found', fatal: true })
}
</script>
