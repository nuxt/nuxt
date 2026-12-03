<template>
  <div>
    <p>nested parent</p>
    <NuxtPage />
  </div>
</template>

<script setup lang="ts">
await new Promise(resolve => setTimeout(resolve, 30))
</script>
