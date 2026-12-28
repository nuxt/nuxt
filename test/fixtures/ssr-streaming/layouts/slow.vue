<template>
  <div>
    <p>slow layout</p>
    <slot />
  </div>
</template>

<script setup lang="ts">
const route = useRoute()
await new Promise(resolve => setTimeout(resolve, 50))
if ('fail' in route.query) {
  throw createError({ status: 403, statusText: 'Layout refused', fatal: true })
}
</script>
