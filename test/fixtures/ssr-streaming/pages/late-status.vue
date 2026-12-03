<template>
  <div data-testid="title">
    Late Status
  </div>
</template>

<script setup lang="ts">
await new Promise(resolve => setTimeout(resolve, 50))
setResponseStatus(useRequestEvent()!, 418)
useHead({ title: 'Late Status' })
</script>
