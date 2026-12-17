<script setup lang="ts">
const route = useRoute()
</script>

<template>
  <p>catch-all:{{ (route.params as { slug?: string }).slug }}</p>
</template>
