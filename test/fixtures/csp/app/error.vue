<script setup lang="ts">
const props = defineProps<{ error: { status?: number } }>()
</script>

<template>
  <h1 id="error-page">
    {{ props.error.status }}
  </h1>
</template>
