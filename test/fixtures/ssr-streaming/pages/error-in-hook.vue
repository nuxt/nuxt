<template>
  <p data-testid="shell-text">
    hook error shell content
  </p>
</template>

<script setup lang="ts">
await new Promise(resolve => setTimeout(resolve, 50))
</script>
