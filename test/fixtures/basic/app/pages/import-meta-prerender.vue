<script setup lang="ts">
const prerender = String(import.meta.prerender)
</script>

<template>
  <div>
    prerender flag: {{ prerender }}
  </div>
</template>
