<template>
  <div data-testid="late-status-child">
    late status child
  </div>
</template>

<script setup lang="ts">
await new Promise(resolve => setTimeout(resolve, 50))
setResponseStatus(useRequestEvent()!, 418)
</script>
