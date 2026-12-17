<script setup lang="ts">
const route = useRoute()
</script>

<template>
  <p>catch-all:{{ route.params.slug }}</p>
</template>
