<template>
  <p>never rendered</p>
</template>

<script setup lang="ts">
await new Promise(resolve => setTimeout(resolve, 20))
throw createError({ status: 404, statusText: 'Item not found', fatal: true })
</script>
